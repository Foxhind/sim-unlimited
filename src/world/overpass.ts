import earcut from 'earcut';
import { tileBounds, type Tile, type TileBounds } from './geodesy';
import { cliffBands } from './cliffs';
import { craneOnWay, isCrane } from './crane-mesher';
import { isAntenna } from './mast-mesher';
import { CLIPPED_ARENA_TAG, outlineKey, STYLE_AT_TAG, STYLE_TYPE_TAG, WATER_ID_TAG, type LonLat, type OsmArea, type OsmBuilding, type OsmDetail, type OsmLine, type OsmPoint, type OsmTileData } from './osm-types';
import { computeHeights, EXPOSED_PART_TAG, FACADE_ZONES, FLAT_ROOF_BAND_M, isColumnPart, JOINED_BASE_TAG, JOINED_TOP_TAG } from './building-mesher';
import { parseLength } from './osm-length';
import { expandTemples, FOOTING_TAG } from './temples';
import { underbridges } from './underbridge';
import { normalizeBridgeWidths } from './bridge-widths';
import { isRusskyPylonPlaceholder } from './cable-stayed-sites';
import { normalizeBuildingPassages } from './building-passages';
import { isAirportTerminal, isJetBridge, separateTerminalBridges } from './boarding-bridges';
import { isPisteArea, isPisteType, PISTE_TYPES, RAIL_KINDS } from './way-styles';
import { isWindTurbine } from './wind-turbine';
import { isPointBarrier, isTollBooth, POINT_BARRIERS, WAY_BARRIERS, WAY_BARRIER_VALUES } from './barrier-tags';
import { DISH_SELECTORS, isDishAntenna, isSurfacePipeline, MAN_MADE_AREAS, MAN_MADE_POINTS, manMadeAreaKinds } from './man-made-tags';
import { isStreetFixture, STREET_FIXTURE_FILTERS, streetFixtureOnWay } from './street-fixtures';
import { BUS_SHELTER_FILTERS, isBusShelter, isTransitShelter } from './bus-shelter';
import { isRailPlatform, isRailSite, isRailTrackPoint, RAIL_SITE_SELECTORS, RAIL_TRACK_POINT_SELECTOR } from './rail-sites-tags';
import { applyAmenityPoints, isBuildingAmenityPoint, worshipTags } from './building-amenities';
import { surfaceMaterial, SURFACE_PATTERN } from './surface-materials';

/** the drawn roads and paths (osm-mesher classifyLine), as an Overpass statement without its bbox */
export const ROAD_SELECTOR = 'way["highway"~"^((motorway|trunk|primary|secondary|tertiary)(_link)?|residential|unclassified|road|living_street|service|track|pedestrian|busway|raceway|footway|path|cycleway|bridleway|steps)$"]';
const RAIL_SELECTOR = `way["railway"~"^(${[...RAIL_KINDS].join('|')})$"]`;
const OPENING_NODE_SELECTOR = 'node["barrier"~"^(gate|entrance)$"]';
const WALL_WAY_SELECTOR = 'way["barrier"~"^(wall|retaining_wall|city_wall|fence)$"]';
const GATE_WAY_SELECTOR = 'way["barrier"="gate"]';
const HEDGE_SELECTOR = 'way["barrier"="hedge"]';
const TOLL_BOOTH_SELECTORS = ['node["barrier"="toll_booth"]', 'node["highway"="toll_booth"]'];
const BARRIER_NODE_SELECTOR = `node["barrier"~"^(${POINT_BARRIERS.join('|')})$"]`;
const BARRIER_WAY_SELECTOR = `way["barrier"~"^(${WAY_BARRIERS.join('|')})$"]`;
const LOADING_DOCK_SELECTOR = 'node["amenity"="loading_dock"]';
const MAN_MADE_AREA_PATTERN = `^(${MAN_MADE_AREAS.join('|')})$`;
const BRIDGE_AND_CLEARCUT_PATTERN = '^(bridge|clearcut)$';
const PISTE_PATTERN = `^(${[...PISTE_TYPES].join('|')})$`;
const PISTE_WAY_SELECTOR = `way["piste:type"~"${PISTE_PATTERN}"]`;
const CUTLINE_SELECTOR = 'way["man_made"="cutline"]';
const PIPELINE_SELECTOR = 'way["man_made"="pipeline"]["location"~"^(overground|overhead|surface)$"]';
const SHELTER_SELECTORS = BUS_SHELTER_FILTERS.flatMap((filter) => [
  `node${filter}`, `way${filter}`, `relation${filter}["type"="multipolygon"]`,
]);
const REFUGEE_SITE_AREAS = 'way["amenity"="refugee_site"]; relation["amenity"="refugee_site"]["type"="multipolygon"];';
const LANDMARK_POINTS = [
  'node["natural"~"^(rock|stone)$"]',
  'node["power"~"^(tower|pole|portal|catenary_mast)$"]',
  'node["amenity"~"^(fuel|place_of_worship)$"]',
];
const LANDMARK_AREAS = '^(water|wood|scrub|beach|bare_rock|glacier|wetland|scree|sand|rock|stone)$';
const POWER_SUPPORT = /^(tower|pole|portal|catenary_mast)$/;
export const isLandmarkPoint = (tags: Record<string, string>): boolean =>
  isBuildingAmenityPoint(tags) || tags.natural === 'rock' || tags.natural === 'stone' || POWER_SUPPORT.test(tags.power);

/** Keep the signal and crossing nodes selected by REACH_SELECTORS, including at tile borders. */
export const isSignalPoint = (tags: Record<string, string>): boolean =>
  tags.highway === 'traffic_signals' || tags.highway === 'crossing' || tags['crossing:signals'] !== undefined ||
  tags['crossing:traffic_signals'] !== undefined || tags.crossing === 'traffic_signals' ||
  tags.crossing === 'uncontrolled' || tags.crossing === 'no';

/**
 * A near tile also gets the drawn roads this far round it: how a road's ribbon starts or ends
 * (a fork's branches shifted onto the trunk over FORK_TAPER_M, a lane tapering over ROAD_TAPER_M,
 * a cap or a mitre) depends on every road at its end node, and the tiles either side of a border
 * must see the same ones there, or the ribbon steps at the seam. A road crossing a corner of the
 * tile with no node inside it comes along too.
 *
 * A bridge's lift over what it crosses reaches LIFT_REACH_M along the roads (road-levels.ts), on
 * over the ways that join it: both tiles of a border must see the same crossings too, so the
 * railways, the waterways and the water come along with the roads (REACH_SELECTORS).
 */
export const ROAD_REACH_M = 150;
/** what a near tile is given from ROAD_REACH_M round it, as Overpass statements without their bbox */
export const REACH_SELECTORS = [
  ROAD_SELECTOR,
  'way["aeroway"~"^(terminal|apron|jet_bridge)$"]',
  'relation["aeroway"~"^(terminal|apron|jet_bridge)$"]["type"="multipolygon"]',
  'way["building"="stadium"]',
  'relation["building"="stadium"]["type"="multipolygon"]',
  RAIL_SELECTOR,
  RAIL_TRACK_POINT_SELECTOR,
  ...RAIL_SITE_SELECTORS,
  'way["waterway"~"^(river|riverbank|canal|stream|brook|ditch|drain)$"]',
  'way["natural"="water"]',
  'relation["natural"="water"]',
  // a cliff's rock band reaches up to MITER_LIMIT × MAX_M off its line (cliffs.ts): into the next tile
  'way["natural"="cliff"]',
  // the yachts of a pontoon past the border, and of a marina mapped there (props-mesher MARINA)
  'way["man_made"="pier"]',
  'node["leisure"="marina"]',
  // a summit pulls the ground up to PEAK.REACH_M round it (peaks.ts): the nodes over the border too
  'node["natural"="peak"]',
  // a junction's traffic lights stand at its approaches, maybe across the border (ground-cover signals)
  'node["highway"="traffic_signals"]',
  // a road's pedestrian crossings (ground-cover zebras)
  'node["highway"="crossing"]',
  'node["crossing:signals"]',
  'node["crossing:traffic_signals"]',
  'node["crossing"~"^(traffic_signals|uncontrolled|no)$"]',
  // the stop and give-way signs mapped on a junction's approaches (ground-cover placeSigns)
  'node["highway"~"^(stop|give_way)$"]',
  OPENING_NODE_SELECTOR,
  BARRIER_NODE_SELECTOR,
  WALL_WAY_SELECTOR,
  GATE_WAY_SELECTOR,
  HEDGE_SELECTOR,
  ...TOLL_BOOTH_SELECTORS,
  BARRIER_WAY_SELECTOR,
  LOADING_DOCK_SELECTOR,
  CUTLINE_SELECTOR,
  PISTE_WAY_SELECTOR,
  PIPELINE_SELECTOR,
  ...SHELTER_SELECTORS,
  ...LANDMARK_POINTS,
  'way["power"~"^(line|minor_line)$"]',
  `way["man_made"~"${BRIDGE_AND_CLEARCUT_PATTERN}"]`,
  `relation["man_made"~"${BRIDGE_AND_CLEARCUT_PATTERN}"]["type"="multipolygon"]`,
];

/** a tile's bounds grown by ROAD_REACH_M */
export function roadReachBounds(b: TileBounds): TileBounds {
  const dLat = ROAD_REACH_M / 111320;
  const dLon = dLat / Math.max(0.1, Math.cos((((b.north + b.south) / 2) * Math.PI) / 180));
  return { west: b.west - dLon, south: b.south - dLat, east: b.east + dLon, north: b.north + dLat };
}

// Land cover comes from Landsat (terrain colours): of OSM areas only farmland, water, beach, scrub,
// bare rock, parks, car parks and airfield surfaces are filled; wood/forest is fetched to plant trees and shade their floor,
// orchards for their rows of trees and a tint, vineyards for a tint; of other landuse the zones below.
// Land zones tint the ground the climate colours alike in town and out of it (way-styles landZone);
// a town's own and its quarries far too, so a town stands out of the land round it from afar.
// Cliff lines give bands of bare rock (cliffs.ts), summits their height to the relief (peaks.ts).
// Piers and breakwaters are solid bodies (pier-mesher.ts); a marina puts yachts at its pontoons (props-mesher).
// Power lines stand their pylons or poles at their vertices and hang their conductors (power-mesher.ts).
// Cable cars and chair lifts: their pylons and stations by the nodes, ropes and cabins (aerialway-mesher.ts).
// Lighthouses and the sea's charted lights: towers, posts, beacons and buoys, flashing at night (lighthouse-mesher.ts).
// Cranes: tower, portal, container and jib cranes, their booms over the water (crane-mesher.ts).
// Docks: a wet one is water, a dry one a concrete basin, a floating one a pontoon (dock-mesher.ts).
// Tombs: rock-cut fronts, Lycian sarcophagi and pillar tombs (tomb-mesher.ts); an outline at its middle.
// Walls and fences: garden, retaining and town walls, fences, as solid bands along their lines (wall-mesher.ts).
// Dams and weirs mapped as lines: an embankment, a sill (dam-mesher.ts).
// Single trees and tree rows: props-mesher plants them as the woods' trees.
const LAND_ZONES = '^(residential|commercial|retail|industrial|cemetery|quarry|landfill|construction|brownfield|grass|meadow|village_green|recreation_ground|allotments|basin)$';
const TOWN_LAND_ZONES = '^(residential|commercial|retail|industrial|quarry|landfill)$';
const FULL_FILTER = `
  way["building"]; relation["building"]["type"="multipolygon"];
  way["building:part"]; relation["building:part"]["type"="multipolygon"];
  relation["type"="building"];
  ${ROAD_SELECTOR};
  ${RAIL_SELECTOR};
  ${RAIL_TRACK_POINT_SELECTOR};
  ${RAIL_SITE_SELECTORS.join('; ')};
  way["aeroway"~"runway|taxiway|apron|helipad"]; node["aeroway"="helipad"];
  way["aeroway"~"^(terminal|jet_bridge)$"]; relation["aeroway"~"^(terminal|apron|jet_bridge)$"]["type"="multipolygon"];
  way["aeroway"="aerodrome"]; relation["aeroway"="aerodrome"];
  way["natural"~"${LANDMARK_AREAS}"]; relation["natural"~"${LANDMARK_AREAS}"]["type"="multipolygon"];
  way["surface"~"${SURFACE_PATTERN}"](if:is_closed()); relation["type"="multipolygon"]["surface"~"${SURFACE_PATTERN}"];
  ${LANDMARK_POINTS.join('; ')};
  way["amenity"="fuel"]; relation["amenity"="fuel"]["type"="multipolygon"];
  ${PISTE_WAY_SELECTOR}; relation["piste:type"~"${PISTE_PATTERN}"]["type"="multipolygon"];
  way["landuse"="forest"]; relation["landuse"="forest"]; relation["natural"="wood"];
  way["waterway"~"^(river|riverbank|canal|stream|brook|ditch|drain)$"];
  way["natural"="coastline"];
  way["landuse"="farmland"]; relation["landuse"="farmland"];
  way["landuse"~"^(orchard|vineyard)$"]; relation["landuse"~"^(orchard|vineyard)$"];
  way["landuse"~"${LAND_ZONES}"]; relation["landuse"~"${LAND_ZONES}"];
  node["amenity"="refugee_site"]; ${REFUGEE_SITE_AREAS}
  way["natural"~"^(grassland|heath)$"]; relation["natural"~"^(grassland|heath)$"]; way["amenity"="grave_yard"];
  relation["amenity"="grave_yard"]["type"="multipolygon"];
  way["leisure"~"park|pitch|golf_course|swimming_pool|track|stadium"]; relation["leisure"~"^(park|pitch|track|stadium)$"];
  way["amenity"="parking"]; relation["amenity"="parking"];
  node["man_made"~"^(mast|antenna)$"]; node["man_made"="tower"]["tower:type"="communication"];
  way["man_made"~"^(mast|antenna)$"]; way["man_made"="tower"]["tower:type"="communication"];
  node["man_made"="tower"]["tower:type"="minaret"]; way["man_made"="tower"]["tower:type"="minaret"];
  way["power"~"^(line|minor_line)$"];
  node["power"="generator"]["generator:source"="wind"]; way["power"="generator"]["generator:source"="wind"];
  way["aerialway"~"^(gondola|cable_car|chair_lift|mixed_lift)$"]; node["aerialway"~"^(pylon|station)$"];
  node["man_made"~"^(lighthouse|beacon)$"]; way["man_made"="lighthouse"]; node["seamark:type"~"^(light_major|light_minor|beacon_|buoy_)"];
  node["man_made"="crane"]; way["man_made"="crane"];
  node["man_made"~"^(${MAN_MADE_POINTS.join('|')})$"];
  way["man_made"~"${MAN_MADE_AREA_PATTERN}"]; relation["man_made"~"${MAN_MADE_AREA_PATTERN}"]["type"="multipolygon"];
  ${DISH_SELECTORS.map((filter) => `node${filter}; way${filter}; relation${filter}["type"="multipolygon"];`).join('\n  ')}
  ${CUTLINE_SELECTOR}; ${PIPELINE_SELECTOR};
  ${STREET_FIXTURE_FILTERS.map((filter) => `node${filter}; way${filter}; relation${filter}["type"="multipolygon"];`).join('\n  ')}
  ${SHELTER_SELECTORS.join('; ')};
  way["waterway"="dock"]; relation["waterway"="dock"];
  node["tomb"]; way["tomb"];
  ${WALL_WAY_SELECTOR};
  ${GATE_WAY_SELECTOR}; ${OPENING_NODE_SELECTOR};
  ${HEDGE_SELECTOR}; relation["barrier"="hedge"]["type"="multipolygon"];
  ${TOLL_BOOTH_SELECTORS.join('; ')};
  ${BARRIER_NODE_SELECTOR}; ${BARRIER_WAY_SELECTOR};
  relation["barrier"="block"]["type"="multipolygon"];
  way["waterway"~"^(dam|weir)$"];
  node["natural"="tree"]; way["natural"="tree_row"];
  node["xmas:feature"="tree"]; way["xmas:feature"="tree"];
  node["entrance"]; ${LOADING_DOCK_SELECTOR};
  way["natural"="cliff"]; node["natural"="peak"];
  way["man_made"~"^(pier|breakwater|groyne)$"]; node["leisure"="marina"]; way["leisure"="marina"];
`;

// summits far too: they raise the relief's lattice (peaks.ts)
const LARGE_FILTER = `
  node["natural"="peak"];
  way["natural"="water"]; relation["natural"="water"];
  way["natural"="glacier"]; relation["natural"="glacier"];
  way["landuse"="farmland"]; relation["landuse"="farmland"];
  way["landuse"~"${TOWN_LAND_ZONES}"]; relation["landuse"~"${TOWN_LAND_ZONES}"];
  ${REFUGEE_SITE_AREAS}
  way["man_made"~"^(spoil_heap|tailings_pond)$"]; relation["man_made"~"^(spoil_heap|tailings_pond)$"]["type"="multipolygon"];
  way["waterway"="river"];
  way["aeroway"~"runway|aerodrome"]; relation["aeroway"="aerodrome"];
  way["highway"~"motorway|trunk"];
`;

/** Overpass filter statements for a detail level (also the client-side filter of the OSM API) */
export function osmFilter(detail: OsmDetail): string {
  return detail === 'full' ? FULL_FILTER : LARGE_FILTER;
}

/**
 * Aerodrome outlines are fetched from AERODROME_REACH_DEG around a near tile too: a tile inside a
 * large aerodrome, or beside one, must know it to put its terrain on the aerodrome's pad (see
 * aerodrome.ts) even when no outline vertex or edge lies in the tile itself.
 */
export const AERODROME_REACH_DEG = 0.05;

export function overpassQuery(tile: Tile, detail: OsmDetail): string {
  const b = tileBounds(tile);
  let filter = osmFilter(detail);
  if (detail === 'full') {
    const dLat = AERODROME_REACH_DEG;
    const dLon = AERODROME_REACH_DEG / Math.max(0.1, Math.cos((((b.north + b.south) / 2) * Math.PI) / 180));
    const wide = `(${b.south - dLat},${b.west - dLon},${b.north + dLat},${b.east + dLon})`;
    // an explicit bbox overrides the global one for its statement
    filter += `  way["aeroway"="aerodrome"]${wide}; relation["aeroway"="aerodrome"]${wide};\n`;
    const r = roadReachBounds(b);
    for (const s of REACH_SELECTORS) filter += `  ${s}(${r.south},${r.west},${r.north},${r.east});\n`;
  } else {
    // the summits by the border, as a near tile has them (peaks.ts)
    const r = roadReachBounds(b);
    filter += `  node["natural"="peak"](${r.south},${r.west},${r.north},${r.east});\n`;
  }
  return `[out:json][timeout:25][bbox:${b.south},${b.west},${b.north},${b.east}];(${filter});out body; >; out skel qt;`;
}

export interface RawNode {
  type: 'node';
  id: number;
  lat: number;
  lon: number;
  tags?: Record<string, string>;
}
export interface RawWay {
  type: 'way';
  id: number;
  nodes: number[];
  tags?: Record<string, string>;
}
export interface RawRelation {
  type: 'relation';
  id: number;
  members: { type: string; ref: number; role: string }[];
  tags?: Record<string, string>;
}
export type OverpassJson = {
  elements: (RawNode | RawWay | RawRelation)[];
  waterReferences?: Record<string, import('./water-reference').WaterReference>;
  foundations?: OsmTileData['foundations'];
  roadRules?: OsmTileData['roadRules'];
};

const AREA_KEYS = ['natural', 'landuse', 'leisure', 'aeroway', 'waterway', 'building'];

function isAreaTags(tags: Record<string, string>, multipolygon = false): boolean {
  if (tags.area === 'no') return false;
  // an island's coastline closes on itself, but it is a line: land on its left (see coast.ts);
  // so is a cliff round a plateau: the low side on its right (cliffs.ts)
  if (tags.natural === 'coastline' || tags.natural === 'cliff') return false;
  // a closed pier or breakwater is its outline (pier-mesher.ts)
  const surfaceArea = surfaceMaterial(tags.surface) !== undefined && (multipolygon || tags.area === 'yes' ||
    (!tags.highway && !tags.railway && !tags.barrier && !tags.power));
  return AREA_KEYS.some((k) => tags[k] !== undefined) || surfaceArea ||
    tags.amenity === 'parking' || tags.amenity === 'grave_yard' || tags.amenity === 'fuel' ||
    tags.amenity === 'refugee_site' || tags.barrier === 'block' || isPierTags(tags) || manMadeAreaKinds.has(tags.man_made) ||
    isDishAntenna(tags) || isPisteArea(tags, multipolygon) || isRailSite(tags);
}

function isPierTags(tags: Record<string, string>): boolean {
  return tags.man_made === 'pier' || tags.man_made === 'breakwater' || tags.man_made === 'groyne';
}

function isLineTags(tags: Record<string, string>): boolean {
  return tags.highway !== undefined || tags.railway !== undefined || tags.waterway !== undefined || tags.aeroway !== undefined ||
    tags.man_made === 'cutline' || isSurfacePipeline(tags) || isPisteType(tags['piste:type']) ||
    tags.natural === 'coastline' || tags.natural === 'cliff' || isPierTags(tags) || tags.power === 'line' || tags.power === 'minor_line' || tags.aerialway !== undefined ||
    tags.barrier === 'wall' || tags.barrier === 'retaining_wall' || tags.barrier === 'city_wall' || tags.barrier === 'fence' ||
    tags.barrier === 'gate' || tags.barrier === 'hedge' || WAY_BARRIER_VALUES.has(tags.barrier) || tags.natural === 'tree_row' || isRailPlatform(tags);
}

function hasBuildingTags(tags: Record<string, string>): boolean {
  return (tags.building !== undefined && tags.building !== 'no' && tags.man_made !== 'obelisk' && !isDishAntenna(tags)) ||
    tags['building:part'] !== undefined || isAirportTerminal(tags) && tags.building !== 'no' && tags.area !== 'no';
}

function buildingVisible(tags: Record<string, string>): boolean {
  if (tags.location === 'underground' || tags.building === 'underground') return false;
  const layer = Number(tags.layer);
  if (Number.isFinite(layer) && layer < 0) return false;
  return true;
}

/** Join way segments into closed rings by matching endpoints. */
function assembleRings(segments: LonLat[][]): LonLat[][] {
  const rings: LonLat[][] = [];
  const open = segments.map((s) => s.slice());
  const same = (a: LonLat, b: LonLat) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
  while (open.length) {
    let ring = open.pop()!;
    let guard = 0;
    while (!same(ring[0], ring[ring.length - 1]) && guard++ < segments.length) {
      const head = ring[0];
      const tail = ring[ring.length - 1];
      const idx = open.findIndex((s) => same(s[0], tail) || same(s[s.length - 1], tail) || same(s[0], head) || same(s[s.length - 1], head));
      if (idx < 0) break;
      const seg = open.splice(idx, 1)[0];
      if (same(seg[0], tail)) ring = ring.concat(seg.slice(1));
      else if (same(seg[seg.length - 1], tail)) ring = ring.concat(seg.slice(0, -1).reverse());
      else if (same(seg[seg.length - 1], head)) ring = seg.slice(0, -1).concat(ring);
      else ring = seg.slice(1).reverse().concat(ring);
    }
    if (ring.length > 3) rings.push(ring);
  }
  return rings;
}

export function parseOverpass(json: OverpassJson): OsmTileData {
  const nodes = new Map<number, LonLat>();
  const ways = new Map<number, RawWay>();
  const relations: RawRelation[] = [];
  const points: OsmPoint[] = [];
  for (const el of json.elements) {
    if (el.type === 'node') {
      nodes.set(el.id, [el.lon, el.lat]);
      if (el.tags && (el.tags.aeroway !== undefined || el.tags.man_made !== undefined || el.tags.entrance !== undefined || el.tags.amenity === 'loading_dock' || el.tags.amenity === 'refugee_site' || isStreetFixture(el.tags) || isBusShelter(el.tags) || el.tags.barrier === 'gate' || el.tags.barrier === 'entrance' || isPointBarrier(el.tags.barrier) || isTollBooth(el.tags) || el.tags.natural === 'peak' || el.tags.leisure === 'marina' || el.tags.aerialway !== undefined || el.tags['seamark:type'] !== undefined || el.tags.tomb !== undefined || el.tags.natural === 'tree' || isSignalPoint(el.tags) || el.tags.highway === 'stop' || el.tags.highway === 'give_way' || isRailTrackPoint(el.tags) || isRailSite(el.tags) || isWindTurbine(el.tags) ||
        el.tags['xmas:feature'] === 'tree' || isLandmarkPoint(el.tags) || isDishAntenna(el.tags))) {
        points.push({ at: [el.lon, el.lat], tags: el.tags });
      }
    } else if (el.type === 'way') ways.set(el.id, el);
    else relations.push(el);
  }
  const wayGeom = (w: RawWay): LonLat[] =>
    w.nodes.map((id) => nodes.get(id)).filter((p): p is LonLat => p !== undefined);

  const areas: OsmArea[] = [];
  const lines: OsmLine[] = [];
  const buildings: OsmBuilding[] = [];
  const bridgeLines: OsmLine[] = [];
  const bridgeAreas: OsmArea[] = [];
  const arenas: LonLat[][] = [];
  const usedWays = new Set<number>();
  const keepArena = (tags: Record<string, string>, rings: LonLat[][]): void => {
    if (tags.building !== 'stadium' || tags[CLIPPED_ARENA_TAG] !== undefined || isPart({ rings, tags })) return;
    const ring = rings[0];
    if (!ring || ring.length < 4 || compareLonLat(ring[0], ring[ring.length - 1]) !== 0) return;
    const outer = canonicalArenaRing(ring);
    rings[0] = outer;
    arenas.push(outer);
  };

  const relById = new Map(relations.map((r) => [r.id, r]));
  // parts of a type=building relation: one style (shareStyleInParts), the outline's tags its source
  const partGroup = new Map<OsmBuilding, number>();
  const groupStyle = new Map<number, Record<string, string>>();
  /** a type=building relation's outline (its first outer ring): the ground its parts stand on */
  const groupRing = new Map<number, LonLat[]>();
  const groupOfPartRel = new Map<number, number>();
  for (const rel of relations) {
    if (rel.tags?.type !== 'building') continue;
    for (const m of rel.members) if (m.type === 'relation' && m.role === 'part') groupOfPartRel.set(m.ref, rel.id);
  }
  const memberRings = (rel: RawRelation): { rings: LonLat[][][]; partWays: RawWay[]; partRelations: RawRelation[]; outlineTags?: Record<string, string> } => {
    const outer: LonLat[][] = [];
    const inner: LonLat[][] = [];
    const partWays: RawWay[] = [];
    const partRelations: RawRelation[] = [];
    let outlineTags: Record<string, string> | undefined;
    for (const m of rel.members) {
      if (m.type === 'relation' && m.role === 'part') {
        const part = relById.get(m.ref);
        if (part) partRelations.push(part);
      }
      if (m.type !== 'way') continue;
      const w = ways.get(m.ref);
      if (!w) continue;
      usedWays.add(w.id);
      if (m.role === 'part') partWays.push(w);
      else if (m.role === 'inner') inner.push(wayGeom(w));
      else {
        if (m.role === 'outline' && w.tags) outlineTags ??= w.tags;
        outer.push(wayGeom(w));
      }
    }
    const outers = assembleRings(outer);
    const inners = assembleRings(inner);
    const rings = outers.map((o) => [o, ...inners.filter((h) => pointInRing(h[0], o))]);
    return { rings, partWays, partRelations, outlineTags };
  };

  for (const rel of relations) {
    const tags = rel.tags ?? {};
    if (tags.type === 'building') {
      if (!buildingVisible(tags)) continue;
      const { rings, partWays, partRelations, outlineTags } = memberRings(rel);
      // The heights and colours live on the outline way; the relation adds what the way lacks.
      const outline = { ...tags, ...(outlineTags ?? {}) };
      for (const r of rings) Object.assign(outline, worshipTags(outline, r, points, pointInRing));
      for (const r of rings) keepArena(outline, r);
      groupStyle.set(rel.id, outline);
      if (rings[0]?.[0]?.length) groupRing.set(rel.id, rings[0][0]);
      // Part relations are drawn as multipolygons. Only parts at the outline's base can replace it.
      let replaced = false;
      for (const p of partWays) {
        const geom = wayGeom(p);
        if (geom.length > 3 && buildingVisible(p.tags ?? {})) {
          const part = { rings: [geom], tags: p.tags ?? {} };
          partGroup.set(part, rel.id);
          buildings.push(part);
          replaced ||= replacesOutline(part.tags, outline);
        }
      }
      if (!replaced && !partRelations.some(({ tags = {} }) => buildingVisible(tags) && replacesOutline(tags, outline))) {
        delete outline.type;
        if (buildingVisible(outline)) for (const r of rings) buildings.push({ rings: r, tags: outline });
      }
      continue;
    }
    if (tags.type !== 'multipolygon') continue;
    if (isJetBridge(tags) && tags.area !== 'no') {
      for (const rings of memberRings(rel).rings) bridgeAreas.push({ rings, tags });
      continue;
    }
    if ((isStreetFixture(tags) || isBusShelter(tags)) && !isRailSite(tags) && !hasBuildingTags(tags)) {
      for (const [outer] of memberRings(rel).rings) points.push(streetFixtureOnWay(outer, tags, isTransitShelter(tags)));
      continue;
    }
    const hedge = tags.barrier === 'hedge';
    if (!hedge && !isAreaTags(tags, true) && tags['building:part'] === undefined) continue;
    const { rings } = memberRings(rel);
    if (hasBuildingTags(tags)) {
      const group = groupOfPartRel.get(rel.id);
      if (buildingVisible(tags)) for (const r of rings) {
        keepArena(tags, r);
        const b = { rings: r, tags };
        if (group !== undefined) partGroup.set(b, group);
        buildings.push(b);
      }
      continue;
    }
    if (hedge) {
      for (const r of rings) for (const points of r) lines.push({ points, tags });
    }
    if (!hedge || isAreaTags(tags, true)) for (const r of rings) areas.push({ rings: r, tags });
  }

  for (const w of ways.values()) {
    const tags = w.tags ?? {};
    const geom = wayGeom(w);
    if (geom.length < 2) continue;
    const closed = geom.length > 3 && geom[0][0] === geom[geom.length - 1][0] && geom[0][1] === geom[geom.length - 1][1];
    if (isJetBridge(tags)) {
      if (!usedWays.has(w.id)) {
        if (closed && tags.area !== 'no') bridgeAreas.push({ rings: [geom], tags });
        else bridgeLines.push({ points: geom, tags });
      }
      continue;
    }
    if (!usedWays.has(w.id) && (isStreetFixture(tags) || isBusShelter(tags)) && !isRailSite(tags) && !hasBuildingTags(tags)) {
      points.push(streetFixtureOnWay(geom, tags, isTransitShelter(tags)));
      continue;
    }
    // a mast mapped by its footprint (often the guyed giants, e.g. the 442 m Balashikha mast) stands at
    // its vertex mean; so does a minaret mapped so (minaret-mesher.ts)
    const minaret = tags.man_made === 'tower' && tags['tower:type'] === 'minaret';
    // and a lighthouse, building or not: its tower is lighthouse-mesher's; a tomb but a built one (tomb-mesher)
    const lighthouse = tags.man_made === 'lighthouse';
    const tomb = tags.tomb !== undefined && !hasBuildingTags(tags);
    if (tags['xmas:feature'] === 'tree' || (!usedWays.has(w.id) && ((!hasBuildingTags(tags) && (isAntenna(tags) || minaret)) || lighthouse || tomb || isWindTurbine(tags)))) {
      const n = closed ? geom.length - 1 : geom.length;
      let lon = 0, lat = 0;
      for (let i = 0; i < n; i++) { lon += geom[i][0]; lat += geom[i][1]; }
      points.push({ at: [lon / n, lat / n], tags });
      continue;
    }
    // a crane mapped along its rails or by its footprint: a point with its rails' bearing (crane-mesher.ts)
    if (!usedWays.has(w.id) && isCrane(tags) && !hasBuildingTags(tags)) {
      points.push(craneOnWay(geom, tags));
      continue;
    }
    if (closed && !usedWays.has(w.id)) {
      if (hasBuildingTags(tags)) {
        if (buildingVisible(tags)) {
          const rings = [geom];
          keepArena(tags, rings);
          buildings.push({ rings, tags });
        }
        continue;
      }
      if (isAreaTags(tags)) {
        areas.push({ rings: [geom], tags });
        if (tags.barrier === 'hedge') lines.push({ points: geom, tags });
        continue;
      }
    }
    if (isLineTags(tags) && !(usedWays.has(w.id) && isRailPlatform(tags))) lines.push({ points: geom, tags });
  }
  // each cliff's face: a band of bare rock on its low side (cliffs.ts)
  areas.push(...cliffBands(lines));
  applyAmenityPoints(buildings, areas, points, pointInRing);
  // places of worship: as mapped (their symbols added), or built from a bare outline (temples.ts)
  const footings = new Map<LonLat[][], string>();
  const styled = shareStyleInParts(buildings.filter((b) => !isRusskyPylonPlaceholder(b)), partGroup, groupStyle, groupRing, footings);
  const kept = hideOutlinesWithParts(expandTemples(styled, partOwners(styled)));
  // the parts of one building on one ground (applied last: partOwners leaves out the parts with a footing, a temple's own)
  const footed = kept.map((b) => {
    const f = footings.get(b.rings);
    return f !== undefined && b.tags[FOOTING_TAG] === undefined ? { rings: b.rings, tags: { ...b.tags, [FOOTING_TAG]: f } } : b;
  });
  // a short passage under ways mapped as a tunnel: on the ground, they over it on bridges (underbridge.ts)
  if (json.waterReferences) for (const area of areas) {
    const ref = json.waterReferences[area.tags[WATER_ID_TAG]];
    if (ref) area.waterReference = ref;
  }
  const terminalBridges = separateTerminalBridges(footed, buildings.filter((b) => isAirportTerminal(b.tags)), areas,
    bridgeAreas, bridgeLines, json.foundations);
  const { foundations } = terminalBridges;
  return {
    areas, lines: underbridges(normalizeBuildingPassages(normalizeBridgeWidths(lines), terminalBridges.buildings)), points,
    buildings: terminalBridges.buildings,
    ...(json.roadRules && { roadRules: json.roadRules }),
    ...(arenas.length ? { arenas } : {}), ...(foundations?.length ? { foundations } : {}),
  };
}

const isPart = (b: OsmBuilding) => b.tags['building:part'] !== undefined && b.tags['building:part'] !== 'no';

const compareLonLat = (a: LonLat, b: LonLat): number => a[0] - b[0] || a[1] - b[1];

/** The pad samples the same points even when the tile lists the outline from another vertex or in reverse. */
function canonicalArenaRing(ring: LonLat[]): LonLat[] {
  const n = ring.length - 1;
  let first = 0;
  for (let i = 1; i < n; i++) if (compareLonLat(ring[i], ring[first]) < 0) first = i;
  const direction = compareLonLat(ring[(first + 1) % n], ring[(first + n - 1) % n]) <= 0 ? 1 : -1;
  return Array.from({ length: n + 1 }, (_, i) => ring[(first + i * direction + n) % n]);
}

/**
 * The style tags a part takes from its building's outline, by family: walls, roof, architectural style. A part with any tag of
 * a family keeps its own for it (its material is not overridden by the outline's colour).
 */
export const SHARED_STYLE_KEYS = [
  ['building:colour', 'building:color', 'colour', 'color', 'building:material'],
  ['roof:colour', 'roof:color', 'roof:material'],
  ['building:architecture'],
  // the year a style is inferred from (arch-styles inferArchitecture), also of shop and panoramic windows
  ['start_date'],
  // a place of worship's faith: its domes' and spires' symbols (temples.ts)
  ['religion', 'denomination'],
] as const;

/** Earcut returns counterclockwise triangles covering the footprint outside its holes. */
function footprintTriangles(rings: LonLat[][]): LonLat[][] {
  const vertices: LonLat[] = [];
  const holes: number[] = [];
  for (const ring of rings) {
    if (vertices.length) holes.push(vertices.length);
    for (const vertex of ring) vertices.push(vertex);
  }
  const indices = earcut(vertices.flat(), holes);
  const triangles: LonLat[][] = [];
  for (let i = 0; i < indices.length; i += 3) {
    triangles.push([vertices[indices[i]], vertices[indices[i + 1]], vertices[indices[i + 2]]]);
  }
  return triangles;
}

/** A point on the part's actual footprint, including when its centre falls in a courtyard. */
function probeOf(rings: LonLat[][]): LonLat | undefined {
  const [ring, ...holes] = rings;
  const n = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.length - 1 : ring.length;
  let lon = 0, lat = 0;
  for (let i = 0; i < n; i++) { lon += ring[i][0]; lat += ring[i][1]; }
  const probe: LonLat = [lon / n, lat / n];
  if (pointInRing(probe, ring) && !holes.some((h) => pointInRing(probe, h))) return probe;

  let bestArea = 0;
  let inside: LonLat | undefined;
  for (const [a, b, c] of footprintTriangles(rings)) {
    const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    if (area <= bestArea) continue;
    bestArea = area;
    inside = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
  }
  return inside;
}

/** the outlines (non-part buildings) each part lies in: a point inside the part lies in the outline */
function partOwners(buildings: OsmBuilding[]): Map<OsmBuilding, OsmBuilding[]> {
  const owners = new Map<OsmBuilding, OsmBuilding[]>();
  const CELL = 0.001;
  const grid = new Map<string, { part: OsmBuilding; probe: LonLat }[]>();
  for (const p of buildings) {
    // a temple's generated parts stand in its body, which they do not hide (temples.ts)
    if (!isPart(p) || !p.rings[0]?.length || p.tags[FOOTING_TAG] !== undefined) continue;
    const probe = probeOf(p.rings);
    if (!probe) continue;
    const key = `${Math.floor(probe[0] / CELL)},${Math.floor(probe[1] / CELL)}`;
    const list = grid.get(key);
    if (list) list.push({ part: p, probe });
    else grid.set(key, [{ part: p, probe }]);
  }
  if (!grid.size) return owners;
  for (const b of buildings) {
    if (isPart(b) || !b.rings[0]?.length) continue;
    const outer = b.rings[0];
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const [lo, la] of outer) { w = Math.min(w, lo); e = Math.max(e, lo); s = Math.min(s, la); n = Math.max(n, la); }
    for (let x = Math.floor(w / CELL); x <= Math.floor(e / CELL); x++) {
      for (let y = Math.floor(s / CELL); y <= Math.floor(n / CELL); y++) {
        for (const { part, probe } of grid.get(`${x},${y}`) ?? []) {
          if (pointInRing(probe, outer) && !b.rings.slice(1).some((h) => pointInRing(probe, h))) {
            const list = owners.get(part);
            if (list) list.push(b);
            else owners.set(part, [b]);
          }
        }
      }
    }
  }
  return owners;
}

/** the centre of mass of flat rings together (each weighted by its area), else the mean of their vertices */
function massCentre(rings: LonLat[][]): LonLat {
  let w = 0, cx = 0, cy = 0, n = 0, mx = 0, my = 0;
  for (const r of rings) {
    // about the ring's first vertex: lon/lat products keep their precision that way
    const [ox, oy] = r[0];
    let a2 = 0, sx = 0, sy = 0;
    for (let i = 0; i < r.length; i++) {
      const [x0, y0] = r[i], [x1, y1] = r[(i + 1) % r.length];
      const ax = x0 - ox, ay = y0 - oy, bx = x1 - ox, by = y1 - oy;
      const c = ax * by - bx * ay;
      a2 += c;
      sx += (ax + bx) * c;
      sy += (ay + by) * c;
      mx += x0; my += y0; n++;
    }
    if (a2 === 0) continue;
    const area = Math.abs(a2) / 2;
    w += area;
    cx += (ox + sx / (3 * a2)) * area;
    cy += (oy + sy / (3 * a2)) * area;
  }
  return w > 0 ? [cx / w, cy / w] : [mx / n, my / n];
}

/** An edge separating the triangles also excludes adjacent parts sharing just a wall. */
function separated(a: LonLat[], b: LonLat[]): boolean {
  return a.some(([x, y], i) => {
    const [u, v] = a[(i + 1) % 3];
    return b.every(([px, py]) => (u - x) * (py - y) <= (v - y) * (px - x));
  });
}

/** Stacked parts keep their shared level. Test before tile ownership splits up their footprints. */
function partsUnderStoreys(parts: OsmBuilding[]): Set<OsmBuilding> {
  const covered = new Set<OsmBuilding>();
  if (!parts.some(({ tags }) => tags.min_height || tags['building:min_level'])) return covered;
  const spans = parts.map(part => {
    const { min, wall, roof } = computeHeights(part.tags);
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const [lon, lat] of part.rings[0]) {
      west = Math.min(west, lon); east = Math.max(east, lon);
      south = Math.min(south, lat); north = Math.max(north, lat);
    }
    return { part, min, top: min + wall + roof, west, east, south, north };
  }).sort((a, b) => a.west - b.west);
  const triangles = new Map<OsmBuilding, LonLat[][]>();
  const footprint = (part: OsmBuilding) => {
    let tris = triangles.get(part);
    if (!tris) { tris = footprintTriangles(part.rings); triangles.set(part, tris); }
    return tris;
  };
  for (const upper of spans) {
    if (upper.min <= 0) continue;
    for (const lower of spans) {
      if (lower.west >= upper.east) break;
      if (lower.east <= upper.west || lower.south >= upper.north || lower.north <= upper.south
        || upper.min <= lower.min || upper.top <= lower.top || upper.min >= lower.top + FLAT_ROOF_BAND_M
        || covered.has(lower.part)) continue;
      if (footprint(lower.part).some(a => footprint(upper.part).some(b => !separated(a, b) && !separated(b, a)))) {
        covered.add(lower.part);
      }
    }
  }
  return covered;
}

/**
 * The parts of one building look alike: a part takes each style tag it lacks (SHARED_STYLE_KEYS: wall
 * and roof colours and materials) from its building's outline, and all of them draw the defaults for
 * what is left untagged by one vertex (STYLE_AT_TAG) and one wall palette (STYLE_TYPE_TAG), not each by
 * its own. A building is a type=building relation (`partGroup`, its outline tags in `groupStyle`), else
 * the outline the parts lie in, else parts sharing a vertex.
 *
 * `footings`, when given, gets each part's footing (FOOTING_TAG, keyed by its rings): all the parts of a
 * building stand on one ground, not each on the ground under itself. That is the building's outline
 * (the relation's, `groupRing`, else the outline way the parts lie in), else the centre of mass of the
 * parts together.
 */
export function shareStyleInParts(
  buildings: OsmBuilding[],
  partGroup: ReadonlyMap<OsmBuilding, number> = new Map(),
  groupStyle: ReadonlyMap<number, Record<string, string>> = new Map(),
  groupRing: ReadonlyMap<number, LonLat[]> = new Map(),
  footings?: Map<LonLat[][], string>,
): OsmBuilding[] {
  const parts = buildings.filter((b) => isPart(b) && b.rings[0]?.length);
  if (!parts.length) return buildings;
  const covered = partsUnderStoreys(parts);
  const owners = partOwners(buildings);
  // union-find over the parts: one relation, one outline, or a shared vertex
  const parent = parts.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
  const firstOf = new Map<unknown, number>();
  parts.forEach((p, i) => {
    const keys: unknown[] = [];
    const g = partGroup.get(p);
    if (g !== undefined) keys.push(`rel:${g}`);
    keys.push(...owners.get(p) ?? []);
    // loose parts only: neighbouring buildings of a block share wall vertices too
    if (!keys.length) for (const [lo, la] of p.rings[0]) keys.push(`${lo},${la}`);
    for (const k of keys) {
      const j = firstOf.get(k);
      if (j === undefined) firstOf.set(k, i);
      else union(i, j);
    }
  });
  const members = new Map<number, number[]>();
  parts.forEach((_, i) => { const r = find(i); const m = members.get(r); if (m) m.push(i); else members.set(r, [i]); });
  const shared = new Map<OsmBuilding, OsmBuilding>();
  for (const idx of members.values()) {
    // the outline's tags: the relation's, else the outline way the parts lie in
    let source: Record<string, string> = {};
    for (const i of idx) {
      const g = partGroup.get(parts[i]);
      const t = (g !== undefined ? groupStyle.get(g) : undefined) ?? owners.get(parts[i])?.[0]?.tags;
      if (t) { source = t; break; }
    }
    if (footings) {
      let ring: LonLat[] | undefined;
      for (const i of idx) {
        const g = partGroup.get(parts[i]);
        ring = (g !== undefined ? groupRing.get(g) : undefined) ?? owners.get(parts[i])?.[0]?.rings[0];
        if (ring) break;
      }
      const at = ring ? undefined : massCentre(idx.map((i) => parts[i].rings[0]));
      const footing = outlineKey(ring ?? [at!]);
      for (const i of idx) footings.set(parts[i].rings, footing);
    }
    // the anchor: the least vertex of all the parts (the same whichever tile lists them)
    let at: LonLat | undefined;
    for (const i of idx) for (const v of parts[i].rings[0]) if (!at || v[0] < at[0] || (v[0] === at[0] && v[1] < at[1])) at = v;
    const specific = (t: string | undefined) => t !== undefined && t !== 'yes' && t !== 'no' ? t : undefined;
    const type = specific(source.building)
      ?? idx.map((i) => specific(parts[i].tags['building:part'])).filter((t): t is string => !!t).sort()[0]
      ?? 'yes';
    for (const i of idx) {
      const p = parts[i];
      const tags: Record<string, string> = { ...p.tags, [STYLE_AT_TAG]: `${at![0]},${at![1]}`, [STYLE_TYPE_TAG]: type };
      if (!covered.has(p)) tags[EXPOSED_PART_TAG] = 'yes';
      for (const family of SHARED_STYLE_KEYS) {
        if (family.some((k) => p.tags[k] !== undefined)) continue;
        for (const k of family) if (source[k] !== undefined) tags[k] = source[k];
      }
      shared.set(p, { rings: p.rings, tags });
    }
  }
  return buildings.map((b) => shared.get(b) ?? b);
}

const BASE_TOLERANCE_M = 0.5;

/** Parts can replace a raised body if they extend into it from its base. */
function replacesOutline(part: Record<string, string>, outline: Record<string, string>): boolean {
  const base = Math.max(computeHeights(outline, undefined, undefined, 'mapped').min, 0);
  if (isColumnPart(part) && (base > 0 || outline.building === 'roof')) return false;
  const { min, wall, roof } = computeHeights(part, undefined, undefined, 'mapped');
  return min <= base + BASE_TOLERANCE_M && (base === 0 || min + wall + roof > base);
}

/** Remove replaced outlines and align retained raised bodies with their adjoining parts. */
export function hideOutlinesWithParts(buildings: OsmBuilding[]): OsmBuilding[] {
  const owners = partOwners(buildings);
  if (!owners.size) return buildings;
  const replaced = new Set<OsmBuilding>();
  for (const [part, outlines] of owners) {
    for (const o of outlines) {
      if (replacesOutline(part.tags, o.tags)) replaced.add(o);
    }
  }
  const stacks = new Map<OsmBuilding, { below: OsmBuilding[]; above: OsmBuilding[] }>();
  for (const [part, outlines] of owners) {
    // The first outline also supplies this part's footing.
    const [outline] = outlines;
    if (replaced.has(outline) || !(outline.tags.min_height || outline.tags['building:min_level'])) continue;
    const stack = stacks.get(outline) ?? { below: [], above: [] };
    if (storeysMeet(part, outline)) stack.below.push(part);
    if (storeysMeet(outline, part)) stack.above.push(part);
    stacks.set(outline, stack);
  }
  const joined = new Map<OsmBuilding, Record<string, string>>();
  for (const [outline, { below, above }] of stacks) {
    if (below.length) joinStoreys(below, [outline]);
    if (above.length) joinStoreys([outline], above);
  }
  if (!replaced.size && !joined.size) return buildings;
  return buildings.filter(b => !replaced.has(b)).map(b => {
    const tags = joined.get(b);
    return tags === undefined ? b : { ...b, tags: { ...b.tags, ...tags } };
  });

  function joinStoreys(lower: OsmBuilding[], upper: OsmBuilding[]): void {
    const measuredBase = upper.map(b => parseLength(b.tags.min_height)).find(h => h !== undefined && h > 0);
    const measuredTop = lower.map(b => parseLength(b.tags.height)).find(h => h !== undefined);
    const base = computeHeights(upper[0].tags, undefined, undefined, 'mapped').min;
    // Use one height along the entire join, even when only one of its parts has a measured height.
    const y = String(measuredBase ?? measuredTop ?? (base + FACADE_ZONES.PLINTH_M));
    for (const b of lower) joined.set(b, { ...joined.get(b), [JOINED_TOP_TAG]: y });
    for (const b of upper) joined.set(b, { ...joined.get(b), [JOINED_BASE_TAG]: y });
  }
}

function storeysMeet(lower: OsmBuilding, upper: OsmBuilding): boolean {
  if (parseLength(lower.tags.height) === undefined && parseLength(lower.tags['building:levels']) === undefined) return false;
  const below = computeHeights(lower.tags, undefined, undefined, 'mapped');
  const above = computeHeights(upper.tags, undefined, undefined, 'mapped');
  return below.roof === 0 && above.min > 0 && Math.abs(below.min + below.wall - above.min) <= 0.01;
}

function pointInRing(p: LonLat, ring: LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
