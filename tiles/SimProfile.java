import com.onthegomap.planetiler.FeatureCollector;
import com.onthegomap.planetiler.Planetiler;
import com.onthegomap.planetiler.Profile;
import com.onthegomap.planetiler.config.Arguments;
import com.onthegomap.planetiler.reader.SourceFeature;
import com.onthegomap.planetiler.reader.osm.OsmElement;
import com.onthegomap.planetiler.reader.osm.OsmSourceFeature;
import java.io.IOException;
import java.io.StringWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.regex.Pattern;
import org.locationtech.jts.geom.Coordinate;
import org.locationtech.jts.geom.Dimension;
import org.locationtech.jts.geom.Envelope;
import org.locationtech.jts.geom.Geometry;
import org.locationtech.jts.geom.LineString;
import org.locationtech.jts.geom.Location;
import org.locationtech.jts.geom.Polygon;
import org.locationtech.jts.index.hprtree.HPRtree;
import org.locationtech.jts.io.ParseException;
import org.locationtech.jts.io.WKBReader;
import org.locationtech.jts.io.WKBWriter;
import org.locationtech.jts.operation.overlayng.OverlayNGRobust;

/**
 * M6 prototype: the sim's own OSM vector tiles (PMTiles, z14 only) with the same selection and the
 * same raw OSM tags as the Overpass filter in src/world/overpass.ts (FULL_FILTER), so the client can
 * rebuild Overpass-shaped JSON from a tile and feed it to parseOverpass unchanged.
 *
 * Layers: `areas` (polygons, buildings included), `lines`, `points`. Aerodrome outlines and runway
 * centrelines are not in the tiles: they go whole and unquantised to `<output>.aerodromes.json`,
 * because a tile's pads are built from aerodromes up to AERODROME_REACH_DEG away and keyed by their
 * exact geometry (src/world/aerodrome.ts), which clipped tile copies would break.
 *
 * The map's settlements (place=city|town|village nodes) and aerodromes and heliports (at the centre of
 * their bounding box, as Overpass `out center` puts them) with their names go to `<output>.places.json`
 * as Overpass-shaped elements, which src/world/map-features.ts reads with parseMapFeatures.
 *
 * Run (Java 21+):
 *   java -Xmx8g -cp planetiler.jar tiles/SimProfile.java --osm=austria.osm.pbf --output=out/austria.pmtiles
 * (Planetiler reads one OSM extract per run: one archive per extract, or the planet.)
 */
public class SimProfile implements Profile {

  static final int Z = 14;
  static final String STANDING_WATER_KEY = "sim:standing_water";
  static final String LANDMARK_OUTLINE_KEY = "sim:landmark_outline";
  static final Set<String> STANDING_WATER = Set.of("lake", "pond", "reservoir");
  static final Set<String> NON_FOUNDATION_BUILDINGS = Set.of("no", "stadium", "roof", "bridge", "carport");
  static final Set<String> NON_GROUND_LOCATIONS = Set.of("roof", "rooftop", "underground", "underwater", "indoor", "elevated");
  static final double MIN_FOOTING_PERIMETER_M = 300;
  static final double METRES_PER_DEGREE = 111320;
  /** buildings and points (entrances) reach this far past the tile edge (256 px a tile): a building across the border is whole in both tiles */
  static final int BUILDING_BUFFER_PX = 32;
  /**
   * lines and water reach this far past the tile edge: a bridge's lift over what it crosses runs
   * LIFT_REACH_M = 150 m along the roads (src/world/road-levels.ts), and both tiles of a border must
   * see the same roads and crossings (overpass.ts ROAD_REACH_M). 32 px of a z14 tile are 150 m or
   * more up to 60° of latitude
   */
  static final int REACH_BUFFER_PX = 32;
  /**
   * sports grounds (leisure=pitch | track | stadium, src/world/aerodrome.ts isPitchGround) reach a
   * whole tile past the edge: one smaller than a tile is then whole in every tile it touches, as
   * Overpass hands it over. Its pad, its floodlights and a stadium's stands are built from the whole
   * outline (aerodrome.ts, pitch-markings.ts, stadium-mesher.ts); a share cut at the tile edge would
   * put stands on the cut and a pad of its own in each tile
   */
  static final int GROUND_BUFFER_PX = 256;
  static final Pattern GROUND = Pattern.compile("^(pitch|track|stadium)$");

  /** overpass.ts ROAD_SELECTOR: the drawn roads and paths */
  static final Pattern HIGHWAY = Pattern.compile("^((motorway|trunk|primary|secondary|tertiary)(_link)?|residential|unclassified|road|living_street|service|track|pedestrian|busway|raceway|footway|path|cycleway|bridleway|steps)$");
  static final Pattern RAILWAY = Pattern.compile("^(rail|narrow_gauge|light_rail|subway|tram)$");
  static final Pattern RAIL_SITE = Pattern.compile("^(platform|station|halt)$");
  static final Pattern RAIL_TRACK_POINT = Pattern.compile("^(signal|switch|level_crossing|crossing)$");
  static final Pattern AEROWAY = Pattern.compile("runway|taxiway|apron|helipad");
  static final Pattern NATURAL_WAY = Pattern.compile("^(water|wood|scrub|beach|bare_rock|glacier|wetland|scree|sand|rock|stone)$");
  static final Pattern NATURAL_POINT = Pattern.compile("^(rock|stone)$");
  static final Pattern POWER_SUPPORT = Pattern.compile("^(tower|pole|portal|catenary_mast)$");
  static final Pattern BUILDING_AMENITY_POINT = Pattern.compile("^(fuel|place_of_worship)$");
  static final Pattern SURFACE_MATERIAL = Pattern.compile("^(asphalt|unpaved|concrete|paving_stones|paved|ground|gravel|dirt|grass|compacted|sand|sett|fine_gravel|wood|concrete:plates|pebblestone|earth|cobblestone|grass_paver|metal)$");
  static final Pattern PISTE_TYPE = Pattern.compile("^(downhill|nordic|sled|sleigh|snow_park|playground|connection)$");
  static final Pattern WATERWAY = Pattern.compile("^(river|riverbank|canal|stream|brook|ditch|drain)$");
  static final Pattern LEISURE = Pattern.compile("park|pitch|golf_course|swimming_pool|track|stadium");
  static final Pattern MAST = Pattern.compile("^(mast|antenna)$");
  static final Pattern ORCHARD = Pattern.compile("^(orchard|vineyard)$");
  static final Pattern PIER = Pattern.compile("^(pier|breakwater|groyne)$");
  /** overpass.ts LAND_ZONES, and the open land's natural ones (way-styles landZone) */
  static final Pattern LAND_ZONE = Pattern.compile("^(residential|commercial|retail|industrial|cemetery|quarry|landfill|construction|brownfield|grass|meadow|village_green|recreation_ground|allotments|basin)$");
  static final Pattern NATURAL_ZONE = Pattern.compile("^(grassland|heath)$");
  /** overpass.ts: the lifts aerialway-mesher draws, and their pylons and stations */
  static final Pattern LIFT = Pattern.compile("^(gondola|cable_car|chair_lift|mixed_lift)$");
  static final Pattern LIFT_NODE = Pattern.compile("^(pylon|station)$");
  static final Pattern SEA_LIGHT = Pattern.compile("^(lighthouse|beacon)$");
  /** overpass.ts: the walls wall-mesher stands */
  static final Pattern WALL = Pattern.compile("^(wall|retaining_wall|city_wall|fence|gate|hedge)$");
  static final Pattern POINT_BARRIER = Pattern.compile("^(bollard|lift_gate|swing_gate|block|cycle_barrier|cattle_grid|stile|kissing_gate|wicket_gate|chain|log|jersey_barrier)$");
  static final Pattern MAN_MADE_AREA = Pattern.compile("^(storage_tank|silo|tower|water_tower|chimney|obelisk|clearcut|bridge|spoil_heap|tailings_pond)$");
  static final Pattern MAN_MADE_POINT = Pattern.compile("^(storage_tank|silo|tower|water_tower|chimney|obelisk|utility_pole|flagpole)$");
  static final Pattern SURFACE_PIPE = Pattern.compile("^(overground|overhead|surface)$");

  /**
   * tags the client reads (grep of src/world): the rest are dropped. Wall and roof materials and
   * colours (building:material, roof:material, building:colour, roof:colour...) and the architectural
   * style (building:architecture, arch-styles archProfile) come with KEY_PREFIXES.
   */
  static final Set<String> KEYS = Set.of(
    "building", "building:part", "height", "min_height", "location", "layer", "colour", "color",
    "highway", "railway", "waterway", "aeroway", "natural", "landuse", "leisure", "man_made", "tower:type", "tower:construction",
    "entrance", "door:width", "door:height", "industrial", "width", "lanes", "lit", "surface", "oneway", "tunnel", "covered", "maxheight", "maxheight:physical", "bridge", "bridge:structure", "bridge:support", "ref", "local_ref",
    "ice_road", "winter_road",
    "diameter", "length", "bollard", "lift_gate:type", "cycle_barrier", "spacing", "open", "opening", "overlap", "stile", "step_count", "cutline",
    "water", "intermittent", "leaf_type", "leaf_cycle", "wood", "hedge", "icao", "iata", "aerodrome", "aerodrome:type", "area", "name", "name:en",
    "service", "tracktype", "amenity", "parking", "junction", "sport", "shop", "healthcare", "trees", "ele", "religion", "power", "voltage", "indoor", "historic", "ruins", "aerialway", "tomb", "barrier", "material", "wall", "genus", "species", "taxon", "fence_type",
    // pedestrian crossings: their nodes and the crossing ways (ground-cover zebras)
    "crossing", "footway", "cycleway", "traffic_signals",
    "electrified", "electrified:contact_line", "usage", "railway:preferred_direction",
    "train", "tram", "light_rail", "subway", "station", "level_crossing", "platform:height", "driving_side",
    // Directional lane counts and their turn arrows on junction approaches.
    "lanes:forward", "lanes:backward", "lanes:both_ways", "turn:lanes:both_ways",
    "turn", "turn:lanes", "turn:lanes:forward", "turn:lanes:backward", "turn:forward", "turn:backward",
    // a place of worship's denomination: an Orthodox or a Western church (temples.ts faithOf)
    "denomination",
    // a crane's kind (crane-mesher craneKind), a dock's (way-styles dockKind)
    "crane:type", "dock",
    "advertising", "size", "sides", "support", "direction", "recycling_type",
    "shelter", "shelter_type", "public_transport", "bus", "bench", "obelisk:height", "obelisk:material",
    "piste:type", "piste:difficulty", "piste:grooming", "piste:lit",
    "generator:source", "generator:type", "height:hub", "rotor:diameter",
    "telescope:type", "telescope:diameter", "telescope:construction",
    "xmas:feature", "xmas:tree:height",
    // the year a building was built (building-mesher hasPanoramicWindows, arch-styles inferArchitecture;
    // amenity=place_of_worship there too)
    "start_date");
  /** the charted lights' keys, the buoys' shapes, colours and topmarks (lighthouse-mesher.ts) */
  static final String[] SEAMARK_PREFIXES = {"seamark:light:", "seamark:beacon_cardinal:", "seamark:buoy_", "seamark:topmark:"};
  static final String[] KEY_PREFIXES = {"building:", "roof:", "railway:signal:", "crossing:", "traffic_signals:"};

  static final String[] AREA_KEYS = {"natural", "landuse", "leisure", "aeroway", "waterway", "building"};

  /** what the map draws (map-features.ts): settlements by size, aerodromes and heliports */
  static final Pattern PLACE = Pattern.compile("^(city|town|village)$");
  static final Pattern MAP_AEROWAY = Pattern.compile("^(aerodrome|heliport)$");
  /** the tags map-features.ts reads: kind, code, and the names in the UI languages (en, ru, ua) */
  static final String[] PLACE_KEYS = {"place", "aeroway", "icao", "iata", "local_ref", "ref", "aerodrome", "aerodrome:type", "amenity",
    "name", "name:en", "name:ru", "name:uk"};

  final ConcurrentLinkedQueue<Map<String, Object>> aerodromes = new ConcurrentLinkedQueue<>();
  final ConcurrentLinkedQueue<Map<String, Object>> places = new ConcurrentLinkedQueue<>();
  final ConcurrentLinkedQueue<Map<String, Object>> runways = new ConcurrentLinkedQueue<>();

  static String s(SourceFeature f, String k) {
    Object v = f.getTag(k);
    return v == null ? null : v.toString();
  }

  static boolean find(Pattern p, String v) {
    return v != null && p.matcher(v).find();
  }

  static boolean isDishAntenna(SourceFeature f) {
    if ("dish".equals(s(f, "tower:construction"))) return true;
    if (!"telescope".equals(s(f, "man_made"))) return false;
    String construction = s(f, "telescope:construction");
    if ("dish".equals(construction)) return true;
    return "radio".equals(s(f, "telescope:type")) && construction == null;
  }

  static boolean isBuilding(SourceFeature f) {
    String b = s(f, "building");
    return (b != null && !b.equals("no") && !"obelisk".equals(s(f, "man_made")) && !isDishAntenna(f)) || f.hasTag("building:part");
  }

  /** overpass.ts isAreaTags */
  static boolean isAreaTags(SourceFeature f, boolean relation) {
    if ("no".equals(s(f, "area")) || "coastline".equals(s(f, "natural")) || "cliff".equals(s(f, "natural"))) return false;
    for (String k : AREA_KEYS) if (f.hasTag(k)) return true;
    return isRailSite(f) || isCarPark(f) || isGraveYard(f) || isRefugeeSite(f) || "fuel".equals(s(f, "amenity")) ||
      isSurfaceArea(f, relation) || "block".equals(s(f, "barrier")) ||
      ("hedge".equals(s(f, "barrier")) && (relation || "yes".equals(s(f, "area")))) ||
      find(PIER, s(f, "man_made")) || find(MAN_MADE_AREA, s(f, "man_made")) || isDishAntenna(f) ||
      (find(PISTE_TYPE, s(f, "piste:type")) && (relation || "yes".equals(s(f, "area")) || "snow_park".equals(s(f, "piste:type")) || "playground".equals(s(f, "piste:type"))));
  }

  static boolean isSurfaceArea(SourceFeature f, boolean relation) {
    return find(SURFACE_MATERIAL, s(f, "surface")) && !"no".equals(s(f, "area")) &&
      (relation || "yes".equals(s(f, "area")) ||
        (!f.hasTag("highway") && !f.hasTag("railway") && !f.hasTag("barrier") && !f.hasTag("power")));
  }

  static boolean isGraveYard(SourceFeature f) {
    return "grave_yard".equals(s(f, "amenity"));
  }

  static boolean isRefugeeSite(SourceFeature f) {
    return "refugee_site".equals(s(f, "amenity"));
  }

  static boolean isLandZone(SourceFeature f) {
    return find(LAND_ZONE, s(f, "landuse")) || find(NATURAL_ZONE, s(f, "natural"));
  }

  static boolean isCarPark(SourceFeature f) {
    return "parking".equals(s(f, "amenity"));
  }

  static boolean isRailSite(SourceFeature f) {
    String transit = s(f, "public_transport");
    return find(RAIL_SITE, s(f, "railway")) || ("platform".equals(transit) || "station".equals(transit)) &&
      ("yes".equals(s(f, "train")) || "yes".equals(s(f, "tram")) || "yes".equals(s(f, "light_rail")) || "yes".equals(s(f, "subway")));
  }

  /** FULL_FILTER, way statements (relation statements: multipolygons below) */
  static boolean wayWanted(SourceFeature f) {
    return f.hasTag("building") || f.hasTag("building:part") ||
      find(HIGHWAY, s(f, "highway")) ||
      find(RAILWAY, s(f, "railway")) || isRailSite(f) ||
      find(AEROWAY, s(f, "aeroway")) || "aerodrome".equals(s(f, "aeroway")) ||
      "terminal".equals(s(f, "aeroway")) || "jet_bridge".equals(s(f, "aeroway")) ||
      find(NATURAL_WAY, s(f, "natural")) || "coastline".equals(s(f, "natural")) || "cliff".equals(s(f, "natural")) ||
      "fuel".equals(s(f, "amenity")) || (f.canBePolygon() && isSurfaceArea(f, false)) ||
      "forest".equals(s(f, "landuse")) || "farmland".equals(s(f, "landuse")) || find(ORCHARD, s(f, "landuse")) ||
      isLandZone(f) || isGraveYard(f) || isRefugeeSite(f) ||
      find(WATERWAY, s(f, "waterway")) ||
      find(LEISURE, s(f, "leisure")) || "marina".equals(s(f, "leisure")) ||
      find(PIER, s(f, "man_made")) ||
      find(MAN_MADE_AREA, s(f, "man_made")) || isDishAntenna(f) || "cutline".equals(s(f, "man_made")) ||
      ("pipeline".equals(s(f, "man_made")) && find(SURFACE_PIPE, s(f, "location"))) ||
      find(PISTE_TYPE, s(f, "piste:type")) ||
      "line".equals(s(f, "power")) || "minor_line".equals(s(f, "power")) ||
      find(LIFT, s(f, "aerialway")) ||
      isCarPark(f) ||
      isMast(f) || "lighthouse".equals(s(f, "man_made")) || f.hasTag("tomb") || find(WALL, s(f, "barrier")) ||
      find(POINT_BARRIER, s(f, "barrier")) || "guard_rail".equals(s(f, "barrier")) ||
      "dam".equals(s(f, "waterway")) || "weir".equals(s(f, "waterway")) || "tree_row".equals(s(f, "natural")) ||
      // cranes along their rails or by their footprints (crane-mesher), docks (dock-mesher, way-styles)
      "crane".equals(s(f, "man_made")) || "dock".equals(s(f, "waterway"));
  }

  static boolean relationWanted(SourceFeature f) {
    return f.hasTag("building") || f.hasTag("building:part") ||
      isRailSite(f) ||
      "aerodrome".equals(s(f, "aeroway")) || "terminal".equals(s(f, "aeroway")) ||
      "apron".equals(s(f, "aeroway")) || "jet_bridge".equals(s(f, "aeroway")) ||
      find(NATURAL_WAY, s(f, "natural")) || "fuel".equals(s(f, "amenity")) || find(SURFACE_MATERIAL, s(f, "surface")) ||
      find(PISTE_TYPE, s(f, "piste:type")) ||
      "forest".equals(s(f, "landuse")) || "farmland".equals(s(f, "landuse")) || find(ORCHARD, s(f, "landuse")) ||
      isLandZone(f) || isGraveYard(f) || isRefugeeSite(f) || "park".equals(s(f, "leisure")) ||
      isCarPark(f) || "dock".equals(s(f, "waterway")) || "block".equals(s(f, "barrier")) || "hedge".equals(s(f, "barrier")) || find(MAN_MADE_AREA, s(f, "man_made")) || isDishAntenna(f);
  }

  static boolean isMast(SourceFeature f) {
    // with the masts: the minarets (tower:type=minaret), points or footprints (minaret-mesher.ts)
    String tt = s(f, "tower:type");
    return find(MAST, s(f, "man_made")) || ("tower".equals(s(f, "man_made")) && ("communication".equals(tt) || "minaret".equals(tt)));
  }

  static boolean nodeWanted(SourceFeature f) {
    return "helipad".equals(s(f, "aeroway")) || isMast(f) || isWindTurbine(f) || f.hasTag("entrance") || "peak".equals(s(f, "natural")) ||
      find(NATURAL_POINT, s(f, "natural")) || find(POWER_SUPPORT, s(f, "power")) || find(BUILDING_AMENITY_POINT, s(f, "amenity")) ||
      "gate".equals(s(f, "barrier")) || "entrance".equals(s(f, "barrier")) || find(POINT_BARRIER, s(f, "barrier")) || "loading_dock".equals(s(f, "amenity")) ||
      "toll_booth".equals(s(f, "barrier")) || "toll_booth".equals(s(f, "highway")) ||
      find(MAN_MADE_POINT, s(f, "man_made")) || isDishAntenna(f) || isStreetFixture(f) || isBusShelter(f) || isRefugeeSite(f) ||
      "marina".equals(s(f, "leisure")) || find(LIFT_NODE, s(f, "aerialway")) || isSeaLight(f) || f.hasTag("tomb") || "tree".equals(s(f, "natural")) ||
      "tree".equals(s(f, "xmas:feature")) ||
      // traffic lights at junctions (osm-mesher: a post at each approach's stop line)
      "traffic_signals".equals(s(f, "highway")) || "crossing".equals(s(f, "highway")) ||
      f.hasTag("crossing:signals") || f.hasTag("crossing:traffic_signals") || "traffic_signals".equals(s(f, "crossing")) ||
      "uncontrolled".equals(s(f, "crossing")) || "no".equals(s(f, "crossing")) ||
      // the stop and give-way signs mapped on a junction's approaches (ground-cover placeSigns)
      "stop".equals(s(f, "highway")) || "give_way".equals(s(f, "highway")) ||
      find(RAIL_TRACK_POINT, s(f, "railway")) || isRailSite(f) ||
      "crane".equals(s(f, "man_made"));
  }

  static boolean isWindTurbine(SourceFeature f) {
    return "generator".equals(s(f, "power")) && "wind".equals(s(f, "generator:source")) &&
      !"vertical_axis".equals(s(f, "generator:type"));
  }

  static boolean isStreetFixture(SourceFeature f) {
    String amenity = s(f, "amenity");
    return "billboard".equals(s(f, "advertising")) || "waste_disposal".equals(amenity) ||
      ("recycling".equals(amenity) && "container".equals(s(f, "recycling_type")));
  }

  static boolean isBusShelter(SourceFeature f) {
    if ("shelter".equals(s(f, "amenity")) && "public_transport".equals(s(f, "shelter_type"))) return true;
    String transit = s(f, "public_transport"), highway = s(f, "highway"), bus = s(f, "bus");
    return "yes".equals(s(f, "shelter")) && !"stop_position".equals(transit) && !"no".equals(bus) &&
      ("bus_stop".equals(highway) || "yes".equals(bus) && ("platform".equals(transit) || "platform".equals(highway)));
  }

  /** overpass.ts: lighthouses, beacons, buoys and the charted lights */
  static boolean isSeaLight(SourceFeature f) {
    String st = s(f, "seamark:type");
    return find(SEA_LIGHT, s(f, "man_made")) || (st != null && (st.equals("light_major") || st.equals("light_minor") || st.startsWith("beacon_") || st.startsWith("buoy_")));
  }

  static Map<String, Object> keptTags(SourceFeature f) {
    Map<String, Object> out = new TreeMap<>();
    for (var e : f.tags().entrySet()) {
      String k = e.getKey();
      boolean keep = KEYS.contains(k) || k.equals("seamark:type");
      for (String p : SEAMARK_PREFIXES) keep |= k.startsWith(p);
      for (String p : KEY_PREFIXES) keep |= k.startsWith(p);
      if (keep && e.getValue() != null) out.put(k, e.getValue().toString());
    }
    return out;
  }

  static FeatureCollector.Feature withTags(FeatureCollector.Feature feat, Map<String, Object> tags) {
    feat.setMinZoom(Z).setPixelToleranceAtAllZooms(0).setMinPixelSizeAtAllZooms(0);
    for (var e : tags.entrySet()) feat.setAttr(e.getKey(), e.getValue());
    return feat;
  }

  @Override
  public void processFeature(SourceFeature f, FeatureCollector fc) {
    // -Dsim.debug=<osm id>: how one feature is seen (way and relation ids may collide)
    if (f.id() == Long.getLong("sim.debug", -1L)) {
      System.err.printf("DEBUG %d point=%s line=%s polygon=%s tags=%s wanted=%s%n", f.id(), f.isPoint(), f.canBeLine(), f.canBePolygon(), f.tags(), wayWanted(f));
    }
    collectPlace(f);
    if (f.isPoint()) {
      if (nodeWanted(f)) withTags(fc.point("points"), keptTags(f)).setBufferPixels(BUILDING_BUFFER_PX);
      return;
    }
    // not !canBeLine(): a closed way with area=yes cannot be a line either
    boolean relation = f instanceof OsmSourceFeature<?> o && o.originalElement().type() == OsmElement.Type.RELATION;
    if (!relation && (isWindTurbine(f) || "tree".equals(s(f, "xmas:feature")))) {
      withTags(fc.centroid("points"), keptTags(f)).setBufferPixels(BUILDING_BUFFER_PX);
      return;
    }
    if ((isStreetFixture(f) || isBusShelter(f)) && !isRailSite(f) && !isBuilding(f)) {
      if (f.canBePolygon()) withTags(fc.polygon("areas"), keptTags(f)).setBufferPixels(BUILDING_BUFFER_PX);
      else if (!relation && f.canBeLine()) withTags(fc.line("lines"), keptTags(f)).setBufferPixels(BUILDING_BUFFER_PX);
      return;
    }
    if (relation ? !relationWanted(f) : !wayWanted(f)) return;
    Map<String, Object> tags = keptTags(f);
    String aeroway = s(f, "aeroway");
    if ("jet_bridge".equals(aeroway)) {
      if (f.canBePolygon() && !"no".equals(s(f, "area"))) {
        withTags(fc.polygon("areas"), tags).setBufferPixels(REACH_BUFFER_PX);
      } else if (!relation && f.canBeLine()) {
        withTags(fc.line("lines"), tags).setBufferPixels(REACH_BUFFER_PX);
      }
      return;
    }
    try {
      if ("aerodrome".equals(aeroway) && f.canBePolygon()) {
        Geometry g = f.latLonGeometry();
        for (int i = 0; i < g.getNumGeometries(); i++) {
          if (g.getGeometryN(i) instanceof Polygon p) aerodromes.add(Map.of("tags", tags, "rings", rings(p)));
        }
        return;
      }
      boolean area = f.canBePolygon() && (isBuilding(f) || isAreaTags(f, relation));
      if (area && !isBuilding(f) && (find(NATURAL_POINT, s(f, "natural")) && f.hasTag("height") ||
        "vineyard".equals(s(f, "landuse")) || "allotments".equals(s(f, "landuse")) || "farmland".equals(s(f, "landuse")))) {
        keepLandmarkOutline(f.latLonGeometry(), tags);
      }
      if ("runway".equals(aeroway) && !area) {
        if (f.latLonGeometry() instanceof LineString l) runways.add(Map.of("tags", tags, "points", coords(l.getCoordinates())));
        return;
      }
    } catch (Exception e) {
      return; // broken geometry: Overpass would hand it over, but parseOverpass drops what does not close or has < 2 nodes
    }
    if (f.canBePolygon() && (isBuilding(f) || isAreaTags(f, relation))) {
      if (!isBuilding(f)) {
        collectStandingWater(f, relation, tags);
        if (find(PISTE_TYPE, s(f, "piste:type")) && !"yes".equals(s(f, "area"))) tags.put("area", "yes");
      }
      var feat = withTags(fc.polygon("areas"), tags);
      if (isBuilding(f)) {
        feat.setBufferPixels(BUILDING_BUFFER_PX);
        collectFoundationCandidate(f, relation, feat.getId());
      }
      else if ("terminal".equals(aeroway) || "apron".equals(aeroway) || "water".equals(s(f, "natural")) ||
        "glacier".equals(s(f, "natural")) || find(NATURAL_POINT, s(f, "natural")) ||
        "fuel".equals(s(f, "amenity")) || find(ORCHARD, s(f, "landuse")) || "allotments".equals(s(f, "landuse")) ||
        find(PISTE_TYPE, s(f, "piste:type")) || f.hasTag("waterway") || find(MAN_MADE_AREA, s(f, "man_made")) || isDishAntenna(f) || "hedge".equals(s(f, "barrier"))) feat.setBufferPixels(REACH_BUFFER_PX);
      else if (find(GROUND, s(f, "leisure")) || isRailSite(f)) feat.setBufferPixels(GROUND_BUFFER_PX);
    } else if (!relation) {
      withTags(fc.line("lines"), tags).setBufferPixels(REACH_BUFFER_PX);
    }
  }

  final ConcurrentLinkedQueue<Map<String, Object>> standingWater = new ConcurrentLinkedQueue<>();
  final ConcurrentLinkedQueue<FoundationCandidate> foundationCandidates = new ConcurrentLinkedQueue<>();

  // Only polygons reached by a seed are decoded. The rest stay packed during the OSM scan.
  record FoundationCandidate(String id, long featureId, Envelope bounds, byte[] geometry, boolean seed) {}
  record FoundationMember(FoundationCandidate candidate, Polygon polygon) {}
  final ThreadLocal<WKBWriter> foundationWriter = ThreadLocal.withInitial(WKBWriter::new);

  private static boolean atGround(SourceFeature f, String key) {
    String value = s(f, key);
    return value == null || value.trim().matches("[+-]?0+(?:[.,]0+)?(?:\\s*m)?");
  }

  void collectFoundationCandidate(SourceFeature f, boolean relation, long featureId) {
    String building = s(f, "building"), part = s(f, "building:part"), location = s(f, "location");
    if ((building == null && (part == null || part.equals("no"))) ||
        building != null && NON_FOUNDATION_BUILDINGS.contains(building) ||
        part != null && NON_FOUNDATION_BUILDINGS.contains(part) && !part.equals("no") ||
        location != null && NON_GROUND_LOCATIONS.contains(location) || "yes".equals(s(f, "indoor")) ||
        "yes".equals(s(f, "floating")) || "yes".equals(s(f, "bridge")) ||
        !atGround(f, "layer") || !atGround(f, "min_height") || !atGround(f, "building:min_level")) return;
    Geometry geometry;
    try {
      geometry = f.latLonGeometry();
    } catch (Exception e) {
      return;
    }
    String id = (relation ? "r" : "w") + f.id();
    int count = geometry.getNumGeometries();
    for (int i = 0; i < count; i++) {
      if (!(geometry.getGeometryN(i) instanceof Polygon polygon) || polygon.isEmpty()) continue;
      Envelope bounds = polygon.getEnvelopeInternal();
      double lonScale = METRES_PER_DEGREE * Math.cos(Math.toRadians((bounds.getMinY() + bounds.getMaxY()) / 2));
      double perimeter = perimeterMeters(polygon.getExteriorRing().getCoordinates(), lonScale);
      // Disconnected shells participate independently. Their vector feature still contains all shells.
      foundationCandidates.add(new FoundationCandidate(count == 1 ? id : id + ":" + i,
          count == 1 ? featureId : 0, bounds, foundationWriter.get().write(polygon), perimeter >= MIN_FOOTING_PERIMETER_M));
    }
  }

  private static double perimeterMeters(Coordinate[] ring, double lonScale) {
    double perimeter = 0;
    for (int i = 1; i < ring.length; i++) {
      perimeter += Math.hypot((ring[i].x - ring[i - 1].x) * lonScale,
          (ring[i].y - ring[i - 1].y) * METRES_PER_DEGREE);
    }
    return perimeter;
  }

  private static boolean adjoining(Polygon a, Polygon b) {
    var intersection = a.relate(b);
    return intersection.get(Location.INTERIOR, Location.INTERIOR) == Dimension.A ||
        intersection.get(Location.BOUNDARY, Location.BOUNDARY) == Dimension.L;
  }

  private static Polygon readPolygon(WKBReader reader, FoundationCandidate candidate) {
    try {
      return (Polygon) reader.read(candidate.geometry());
    } catch (ParseException e) {
      throw new IllegalStateException("Could not read a packed foundation candidate", e);
    }
  }

  List<Map<String, Object>> mergeFoundations() {
    var index = new HPRtree();
    var seeds = new ArrayList<FoundationCandidate>();
    int candidateCount = 0;
    for (FoundationCandidate candidate; (candidate = foundationCandidates.poll()) != null;) {
      index.insert(candidate.bounds(), candidate);
      if (candidate.seed()) seeds.add(candidate);
      candidateCount++;
    }
    if (seeds.isEmpty()) return List.of();
    index.build();
    seeds.sort(Comparator.comparing(FoundationCandidate::id));
    var visited = new HashSet<FoundationCandidate>();
    var result = new ArrayList<Map<String, Object>>();
    var reader = new WKBReader();
    for (var seed : seeds) {
      if (!visited.add(seed)) continue;
      Polygon first = readPolygon(reader, seed);
      if (!first.isValid()) continue;
      var component = new ArrayList<FoundationMember>();
      component.add(new FoundationMember(seed, first));
      for (int i = 0; i < component.size(); i++) {
        Polygon polygon = component.get(i).polygon();
        index.query(polygon.getEnvelopeInternal(), item -> {
          var neighbour = (FoundationCandidate) item;
          if (visited.contains(neighbour)) return;
          Polygon next = readPolygon(reader, neighbour);
          if (!next.isValid()) {
            visited.add(neighbour);
          } else if (adjoining(polygon, next)) {
            visited.add(neighbour);
            component.add(new FoundationMember(neighbour, next));
          }
        });
      }
      component.sort(Comparator.comparing(member -> member.candidate().id()));
      Geometry merged = component.size() == 1 ? first :
          OverlayNGRobust.union(component.stream().<Geometry>map(FoundationMember::polygon).toList());
      if (merged instanceof Polygon polygon) {
        result.add(foundationOutline(seed, polygon, component));
      } else {
        for (var member : component) {
          if (member.candidate().seed()) result.add(foundationOutline(member.candidate(), member.polygon(), List.of(member)));
        }
      }
    }
    System.out.printf("Foundation candidates: %d polygons, %d seeds%n", candidateCount, seeds.size());
    return result;
  }

  private static Map<String, Object> foundationOutline(FoundationCandidate seed, Polygon polygon, List<FoundationMember> component) {
    var members = component.stream().filter(member -> member.candidate().featureId() > 0)
        .map(member -> {
          String featureId = Long.toString(member.candidate().featureId());
          return component.size() == 1 ? Map.of("featureId", featureId) :
              Map.of("featureId", featureId, "rings", rings(member.polygon()));
        }).toList();
    return Map.of("id", seed.id(), "rings", rings(polygon), "members", members);
  }

  void collectStandingWater(SourceFeature f, boolean relation, Map<String, Object> tags) {
    String water = s(f, "water");
    boolean tailings = "tailings_pond".equals(s(f, "man_made"));
    boolean basin = "basin".equals(s(f, "landuse")) && water != null && !water.equals("no");
    if (f.hasTag("waterway") || "yes".equals(s(f, "intermittent"))) return;
    if (!tailings && !basin && (!"water".equals(s(f, "natural")) || water == null || !STANDING_WATER.contains(water))) return;
    Geometry geometry;
    try {
      geometry = f.latLonGeometry();
    } catch (Exception e) {
      return;
    }
    Envelope box = geometry.getEnvelopeInternal();
    if (!fitsDetailBlock(box)) return;
    // An outline narrower than the DEM sampling inset on both sides has no interior sample.
    double lonMetres = box.getWidth() * METRES_PER_DEGREE * Math.cos(Math.toRadians(box.centre().y));
    if (lonMetres < 20 || box.getHeight() * METRES_PER_DEGREE < 20) return;
    String id = (relation ? "r" : "w") + f.id();
    Map<String, Object> waterTags = new TreeMap<>(tags);
    if (water == null && tailings) waterTags.put("water", "pond");
    for (int i = 0; i < geometry.getNumGeometries(); i++) {
      if (geometry.getGeometryN(i) instanceof Polygon p && !p.isEmpty()) {
        standingWater.add(Map.of("id", id, "rings", rings(p), "tags", waterTags));
      }
    }
    tags.put(STANDING_WATER_KEY, id);
  }

  static boolean fitsDetailBlock(Envelope box) {
    return !box.isNull() && detailColumn(box.getMaxX()) - detailColumn(box.getMinX()) <= 1 &&
        detailRow(box.getMinY()) - detailRow(box.getMaxY()) <= 1;
  }

  static int detailColumn(double lon) {
    return (int) Math.floor((lon + 180) / 360 * (1 << Z));
  }

  static int detailRow(double lat) {
    double sin = Math.sin(Math.toRadians(Math.max(-85.05112878, Math.min(85.05112878, lat))));
    return (int) Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * (1 << Z));
  }

  /** A settlement, airfield or refugee site for `<output>.places.json`. */
  void collectPlace(SourceFeature f) {
    boolean settlement = f.isPoint() && find(PLACE, s(f, "place"));
    if (!settlement && !isRefugeeSite(f) && !find(MAP_AEROWAY, s(f, "aeroway"))) return;
    Coordinate c;
    try {
      Geometry g = f.latLonGeometry();
      if (f.isPoint()) c = g.getCoordinate();
      else {
        Envelope e = g.getEnvelopeInternal();
        c = e.isNull() ? null : e.centre();
      }
    } catch (Exception e) {
      return; // broken geometry: Overpass gives it no centre either
    }
    if (c == null) return;
    Map<String, Object> tags = new TreeMap<>();
    for (String k : PLACE_KEYS) {
      String v = s(f, k);
      if (v != null) tags.put(k, v);
    }
    // an aerodrome node tagged place=* too stays an aerodrome (map-features.ts reads aeroway first)
    places.add(Map.of("type", f.isPoint() ? "node" : "way", "lat", Math.round(c.y * 1e6) / 1e6, "lon", Math.round(c.x * 1e6) / 1e6, "tags", tags));
  }

  static List<List<double[]>> rings(Polygon p) {
    List<List<double[]>> out = new ArrayList<>();
    out.add(coords(p.getExteriorRing().getCoordinates()));
    for (int i = 0; i < p.getNumInteriorRing(); i++) out.add(coords(p.getInteriorRingN(i).getCoordinates()));
    return out;
  }

  /** Keep the footprint used for rock bases and planting rows when a vector tile clips it. */
  static void keepLandmarkOutline(Geometry g, Map<String, Object> tags) throws IOException {
    var envelope = g.getEnvelopeInternal();
    double n = 1 << Z;
    if (Math.floor((envelope.getMinX() + 180) / 360 * n) == Math.floor((envelope.getMaxX() + 180) / 360 * n) &&
      Math.floor(mercatorY(envelope.getMinY()) * n) == Math.floor(mercatorY(envelope.getMaxY()) * n)) return;
    var polygons = new ArrayList<List<List<double[]>>>();
    for (int i = 0; i < g.getNumGeometries(); i++) {
      if (g.getGeometryN(i) instanceof Polygon p) polygons.add(rings(p));
    }
    if (polygons.isEmpty()) return;
    var writer = new StringWriter();
    json(writer, polygons);
    tags.put(LANDMARK_OUTLINE_KEY, writer.toString());
  }

  static double mercatorY(double lat) {
    var sin = Math.sin(Math.toRadians(Math.max(-85.05112878, Math.min(85.05112878, lat))));
    return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  }

  static List<double[]> coords(Coordinate[] cs) {
    List<double[]> out = new ArrayList<>(cs.length);
    for (Coordinate c : cs) out.add(new double[] {Math.round(c.x * 1e7) / 1e7, Math.round(c.y * 1e7) / 1e7});
    return out;
  }

  @Override
  public String name() {
    return "sim-unlimited";
  }

  @Override
  public String description() {
    return "sim-unlimited OSM tiles (M6 prototype): Overpass FULL_FILTER selection, raw OSM tags";
  }

  @Override
  public String attribution() {
    return "<a href=\"https://www.openstreetmap.org/copyright\">© OpenStreetMap contributors</a>";
  }

  // --- aerodrome index: a small hand-rolled JSON writer (no JSON library on planetiler's classpath is guaranteed) ---

  static void json(Writer w, Object v) throws IOException {
    if (v instanceof Map<?, ?> m) {
      w.write('{');
      boolean first = true;
      for (var e : m.entrySet()) {
        if (!first) w.write(',');
        first = false;
        json(w, e.getKey().toString());
        w.write(':');
        json(w, e.getValue());
      }
      w.write('}');
    } else if (v instanceof List<?> l) {
      w.write('[');
      for (int i = 0; i < l.size(); i++) {
        if (i > 0) w.write(',');
        json(w, l.get(i));
      }
      w.write(']');
    } else if (v instanceof Double d) {
      w.write(num(d));
    } else if (v instanceof double[] d) {
      w.write('[' + num(d[0]) + ',' + num(d[1]) + ']');
    } else {
      String str = v.toString();
      StringBuilder sb = new StringBuilder("\"");
      for (char c : str.toCharArray()) {
        if (c == '"' || c == '\\') sb.append('\\').append(c);
        else if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
        else sb.append(c);
      }
      w.write(sb.append('"').toString());
    }
  }

  static String num(double d) {
    String t = java.math.BigDecimal.valueOf(d).stripTrailingZeros().toPlainString();
    return t.equals("-0") ? "0" : t;
  }

  void writeIndex(Path path) throws IOException {
    try (Writer w = Files.newBufferedWriter(path, StandardCharsets.UTF_8)) {
      json(w, Map.of("aerodromes", new ArrayList<>(aerodromes), "runways", new ArrayList<>(runways)));
    }
  }

  void writePlaces(Path path) throws IOException {
    try (Writer w = Files.newBufferedWriter(path, StandardCharsets.UTF_8)) {
      json(w, Map.of("elements", new ArrayList<>(places)));
    }
  }

  static void writeOutlines(Path path, ConcurrentLinkedQueue<Map<String, Object>> outlines) throws IOException {
    try (Writer w = Files.newBufferedWriter(path, StandardCharsets.UTF_8)) {
      json(w, new ArrayList<>(outlines));
    }
  }

  public static void main(String[] argv) throws Exception {
    Arguments args = Arguments.fromArgsOrConfigFile(argv).orElse(Arguments.of(Map.of("minzoom", "14", "maxzoom", "14")));
    Path osm = args.file("osm", "OSM .osm.pbf extract", null);
    Path output = args.file("output", "output .pmtiles", Path.of("tiles/data/out/sim.pmtiles"));
    if (osm == null) throw new IllegalArgumentException("--osm=<extract.osm.pbf> is required");
    SimProfile profile = new SimProfile();
    Planetiler.create(args).setProfile(profile).addOsmSource("osm", osm).overwriteOutput(output).run();
    Path index = Path.of(output.toString().replaceFirst("\\.pmtiles$", "") + ".aerodromes.json");
    profile.writeIndex(index);
    System.out.printf("aerodrome index: %d aerodromes, %d runways → %s%n", profile.aerodromes.size(), profile.runways.size(), index);
    Path placesPath = Path.of(output.toString().replaceFirst("\\.pmtiles$", "") + ".places.json");
    profile.writePlaces(placesPath);
    System.out.printf("map places: %d → %s%n", profile.places.size(), placesPath);
    Path waterPath = Path.of(output.toString().replaceFirst("\\.pmtiles$", "") + ".water.json");
    writeOutlines(waterPath, profile.standingWater);
    System.out.printf("standing water: %d polygons → %s%n", profile.standingWater.size(), waterPath);
    Path footingPath = Path.of(output.toString().replaceFirst("\\.pmtiles$", "") + ".footings.json");
    long started = System.nanoTime();
    var foundations = profile.mergeFoundations();
    try (Writer w = Files.newBufferedWriter(footingPath, StandardCharsets.UTF_8)) {
      json(w, foundations);
    }
    System.out.printf("foundations: %d polygons in %.1f s → %s%n", foundations.size(),
        (System.nanoTime() - started) / 1e9, footingPath);
  }
}
