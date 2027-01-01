import { groundVertexTransitions } from '../world/ground-vertices';
import { waterDistanceBaker } from '../world/water-vertices';
import { applyQuarryBenches } from '../world/quarry-benches';
import { buildRocks } from '../world/rock-mesher';
import { CROP_ROWS_SIZE } from '../world/crop-rows';
import { buildFuelPumps } from '../world/fuel-mesher';
import { RetryableError } from '../engine/queue';
import { SCHEMA_VERSION, getCachedMesh, hasCachedMesh, putCachedMesh } from '../world/tile-cache';
import { partitionIndex, roadPasses, type OsmDrawLayout } from '../world/draw-cells';
import { tileKey, tileLattice, tileSizeMeters, type Tile } from '../world/geodesy';
import { buildOsmMesh } from '../world/osm-mesher';
import { buildTerrainMesh, terrainMeshBuffers, terrainTransitionEdges } from '../world/terrain-mesher';
import { weld } from '../world/weld';
import { SURFACE_LOD_VERSION, surfaceLod } from '../world/surface-lod';
import { applyBuildingFootings, buildBuildingMesh, buildingNightLights, hangarTargets, WINDOW_ATTR_FLOATS } from '../world/building-mesher';
import { buildMasts } from '../world/mast-mesher';
import { clipTileData } from '../world/clip';
import { addCover, plantCover, soundMap, type OsmSoundMaps } from '../world/sound-map';
import { BUILDING_SILHOUETTE_STRIDE } from '../world/building-silhouettes';
import { buildProps, TREE_STRIDE, TREE_TYPES, turbineInstances } from '../world/props-mesher';
import { insertAt } from '../world/bridge-mesher';
import { buildPiers } from '../world/pier-mesher';
import { buildRuins } from '../world/ruin-mesher';
import { buildAerialways, aerialwaySupportPoints } from '../world/aerialway-mesher';
import { buildLighthouses } from '../world/lighthouse-mesher';
import { buildTombs } from '../world/tomb-mesher';
import { buildWalls } from '../world/wall-mesher';
import { buildRoadBarriers } from '../world/road-barriers';
import { buildTollBooths } from '../world/toll-booths';
import { buildStreetFixtures } from '../world/street-fixtures';
import { buildBusShelters } from '../world/bus-shelter';
import { buildManMade } from '../world/man-made-mesher';
import { buildStadiums } from '../world/stadium-mesher';
import { buildDams } from '../world/dam-mesher';
import { buildCranes } from '../world/crane-mesher';
import { buildDocks } from '../world/dock-mesher';
import { buildMinarets, isMappedMinaret, minaretSites } from '../world/minaret-mesher';
import { buildPower } from '../world/power-mesher';
import { OsmSource, osmSourceMode, parseOsmTile, terrainMeshKey, type OsmTerrainSource } from '../world/osm-source';
import type { OsmDetail, OsmTileData } from '../world/osm-types';
import { demHeights, instancesSlopeAspect, latticeSlopeAspect, loadTileDem, verticesSlopeAspect, type HeightSampler } from '../world/terrain-source';
import { COAST_LEVEL, tinLocator, tinSampler } from '../world/terrain-tin';
import { buildSurfaceTin, fetchRoadSurface } from '../world/surface-tin';
import { isCarriageway } from '../world/road-net';
import { canopyColour, greenColour, isMaterial, RAMP, rgbOf, snowy } from '../engine/palette';
import { applyPads, loadPads, neighbourPads } from '../world/aerodrome';
import { applyPeaks, groundPeaks, peaksOf } from '../world/peaks';
import { DETAIL_Z, gridForZoom } from '../world/chunks';
import { loadGroundCover, coverRamp } from '../world/ground-cover';
import { isNeutralGrade, NEUTRAL_GRADE, type ColourGrade } from '../world/landsat-process';
import { climateFaceColor } from '../world/climate-colour';
import { coastlineWays } from '../world/coast';
import { DEFAULT_AREA_STYLES, isDefaultAreaStyles, LIVE_AREA_COLOUR_CACHE_SUFFIX, type AreaStyles } from '../world/area-styles';
import { KindRuns, STRUCTURE } from '../world/structure-kinds';
import { applyGlow, applyGlowByRuns, applyGlowToTrees, buildingCoverage, glowLevels } from '../world/night-glow';

// 83: orchard trees, greenhouse glass (gVertices, gRamps) on a frame; 84: summits, cliff bands; 85: piers, yachts; 86: minarets; 87: power lines (wires); 88: double-circuit pylons; 89: pools; 90: land zones (the junior zone cover); 91: ruins (roofless walls); 92: cable cars and chair lifts; 93: lighthouses (flashes); 94: structure kinds of the building vertices (bKinds); 95: a house's night glow as one, by its footprint; 96: a level deck's slab and parapets level across; 97: tombs; 98: walls; 99: the shaded forest floor, far trees thinned; 100: sectored lights (the flashes' sectors); 101: every sports ground on a level pad; 102: stadium stands; 103: dams and weirs; 104: single trees and tree rows; 105: fences; 106: a 1 px line along every wall and fence; 107: masts as hexagonal monopoles with antenna housings; 108: power supports whose arms would cross merged into one; 109: facade codes with a 16-bit seed, two-floor buildings uniform, panoramic windows; 110: shop windows on every wall of supermarkets, malls, newer retail and commercial; 111: traffic lights on their cycle (signals), their lenses dark in the drape; 112: small yes/residential without levels are one-storey outbuildings under a flat roof; 113: architectural styles (building:architecture): cornices, belt courses, the profile on the facade's wall height; 114: the style inferred from start_date where untagged; 115: welded meshes drawn by their index (weld.ts); 116: a building's faces without windows carry their height over its ground (snow on roofs as on the ground); 117: power supports as 1 px lines too (poleLines: a phone's simple props); 118: cranes (crane-mesher), dry and floating docks (dock-mesher), buoys (lighthouse-mesher); 120: the lanes' arrows and the road signs at the junctions and crossings (road-signs.ts); 121: the arrows smaller, clear of the lanes' lines; 122: the signs as rows (signs), drawn near the camera only; 123: far window dots again (nightDots): the far buildings dots by night too
// 124: road clearance and a horizontal scale limit per tree instance.
// 125: lighthouse lantern types in the flash rows.
// 126: sparse trees in parks outside mapped forests.
// 127: keep trees and their crowns clear of sports pitches.
// 128: centered pylon grid under unsupported roofs.
// 129: place traffic lights at the outer entrances of divided-road junctions.
// 130: omit trees rooted in water areas.
// 131: rebuild cached meshes with separate sleeper ribbons for each track at turnouts.
// 133: merge overlapping tunnel portals and keep bridge rails on the ballast mesh.
// 134: reserve the technical storey below exposed flat roofs, including mapped building parts.
// 135: overhead railway wires, their supports and railway signals.
// 136: bridge-mounted railway supports at the joints with their approaches.
// 137: shorter trackside railway signals.
// 138: keep street lamps and catenary supports clear of overhead slabs.
// 139: infer railway signals at the outer approaches of a turnout throat.
// 140: add illumination along railways tagged lit=yes.
// 141: place raised barriers on the deck of their mapped layer.
// 142: keep the tagged heights, colours and surface materials of barriers.
// 143: give fences cutouts in their original OSM segment coordinates.
// 144: keep the surface textures of building walls and roofs alongside the facade attributes.
// 145: instanced daytime building silhouettes.
// 146: cap inferred roof heights when zero roof levels are mapped.
// 147: add pitch-dependent roof eaves to the close building mesh.
// 148: keep pitched booth roofs within their footprints.
// 149: raise inferred roofs with eaves over a technical floor.
// 150: lower the technical floor under pitched roofs to 50 cm.
// 152: give facade vertices a local shade under close eaves.
// 155: align bridge slabs at tile edges and close cuts in the roadway at landings.
// 156: keep eave-shaded meshes distinct from bridge-only meshes.
// 157: match power pylon crossarm thickness to the tower members.
// 158: keep eave-shaded meshes distinct after the pylon update.
// 160: fence gates and warehouse roof and facade geometry.
// 161: roadside and access barriers.
// 162: additional man-made structures, forest clearings and fitted bridge slabs.
// 163: smaller spruce instances with crown clearance computed at their new size.
// 164: building plinths inherit the surface colour, including OSM ground cover.
// 165: street fixtures and wooden picket fence attributes.
// 166: cable-stayed bridge towers, stays and land-only approach footings.
// 167: bridge obstruction lights and elevation-aware deck lighting.
// 168: bus shelters, obelisks and newly rendered land and water areas.
// 169: bridge slabs and parapets receive deck lighting at their own elevation.
// 170: Russky Bridge pylons and stays replace its building placeholders and main-span piers.
// 171: a Russky Bridge stay anchor belongs to one tile even where the deck straddles a border.
// 172: clip walls and fences to each tile and subdivide them along undulating terrain.
// 173: orient untagged billboards perpendicular to the nearest vehicular highway.
// 174: skip synthetic domes and towers on untagged auxiliary wings inside a temple compound.
// 175: align inland cranes perpendicular to the nearest railway track or vehicular road.
// 176: add chain-link mesh fences, solid masonry/sheet-metal fences, and warmer wood board fences.
// 177: use a T-shaped single-web cross-section for open metal, chain-link and gate fences.
// 178: constrain bridge outline widening at joints, sharp bends, branching arms and concave notches.
// 179: descend bridge-tagged staircases at path grade instead of holding full deck height.
// 182: render snowy trails, glaciers and ski pistes.
// 183: reconstruct whole clipped aerialways across tiles and sample off-tile support elevations from DEM.
// 184: distinguish glazed building facades from painted walls.
// 185: store the non-residential window colour on facade vertices and distant window cells.
// 186: share a seed across glazed facades for floor and room lighting.
// 187: railway stations, platform slabs and level-crossing equipment.
// 188: hedge volumes along OSM barriers.
// 189: toll booths and pedestrian wicket gates.
// 190: cut mapped entrances through all linear barriers.
// 191: honor min_height on elevated fences and walls.
// 192: join pier and breakwater bends and orient polygon pier walls by ring winding.
// 193: align fuel pumps with drive-throughs under their canopies.
// 194: use parallel pump rows across wide canopies and taller dispensers.
// 195: bake window light onto neighbouring building surfaces.
// 196: cars on the roads (trafficWays, trafficCars).
// 197: directed lanes with stop distances and signal plans.
// 198: daily density range per traffic lane, excluding generic roads and busways.
// 199: traffic runs end at shared interior road nodes for junction routing.
// 200: roundabout entry signs.
// 202: omit street lamps whose posts would stand on a carriageway.
// 203: retain raised building bodies over their supports.
// 204: align shared storey boundaries on raised buildings.
// 205: allotments use shader rows on terrain and loose area covers.
// 206: fade crop rows towards the original polygon edges.
// 207: keep crop rows clear of the road and water outlines.
// 208: index crop edges through the full width of the border.
// 209: keep crop rows clear of ground-level building footprints.
// 210: building wings, including the facade code in the instance stream.
// 211: preserve the window base and height of each facade.
// 212: vegetation on ground polygons clipped to terrain faces.
// 216: preserve the road and crossing grades at bridge landings over tunnel cuts.
// 217: store smooth per-vertex DEM slope aspect on ground drapes and roads.
// 218: store smooth per-vertex DEM slope aspect on tree instances.
// 219: radio telescopes and tower:construction=dish antennas.
// 220: drape aerodrome markings on the pavement and share its width with the edge lights.
// 222: keep raised aerodrome lights clear of the combined pavement and sink apron guides into it.
// 224: use one ground surface for aircraft pavement and paint filtered service-route lines on it.
// 225: leave apron service-road junctions clear of approach markings.
// 227: model tagged boarding bridges and infer them from terminal outlines on the apron.
// 228: clear snow from paved aerodrome surfaces.
// 229: raise surface pipe crossings above carriageways.
// 230: skip synthetic worship structures and finials on ruins.
// 231: drape coastal features on the corrected sea-level border profile.
// 232: join channel mouths to mapped sea even when the centreline ends inland.
// 233: key detailed meshes to the exact raw input shared with the terrain worker.
// 237: separate covered roads and sidewalks from overlapping bridge landings.
// 238: include mapped Christmas tree instances.
// 239: preserve carriageway and traffic heights at overlapping footbridge landings.
// 240: variable signal windows, pedestrian heads and matching vehicle stops.
// 241: terrain-following vine instances with road clearance.
// 243: low shrubs on natural=scrub and the updated instance type indices.
// 245: mapped hedges use rows of shrubs up to the pavement edge.
// 246: store downstream headings on river faces and ribbons.
// 247: retain road and paint coordinates on crossings and lane arrows.
export const OSM_MESH_SCHEMA = 247;

export interface OsmRequest {
  drawLayout?: boolean;
  type: 'osm';
  id: number;
  tile: Tile;
  detail: OsmDetail;
  /** Landsat colour correction (relief inspector); a graded mesh is neither read from nor written to the cache */
  grade?: ColourGrade;
  /** filters of the areas over the imagery (area style editor); not the defaults: the mesh is neither read from nor written to the cache */
  areaStyles?: AreaStyles;
  liveAreaColours?: boolean;
  /** scattered trees in woods, forests and parks × the game's density; values other than 1 bypass the mesh cache */
  treeDensity?: number;
}

export interface OsmMeshResponse {
  sound?: OsmSoundMaps;
  layout?: OsmDrawLayout;
  type: 'mesh';
  id: number;
  /** drape: areas, roads, points */
  vertices: ArrayBuffer;
  ramps: ArrayBuffer;
  vegetation?: ArrayBuffer;
  slopeAspect?: ArrayBuffer;
  rSlopeAspect?: ArrayBuffer;
  treeSlopeAspect?: ArrayBuffer;
  cropRows?: ArrayBuffer;
  cropEdges?: ArrayBuffer;
  /**
   * per vertex of the drape, the roads and the water: its depth level (osm-mesher depthLevels, WORLD_VS
   * aDepthLevel), or empty when none has one
   */
  levels: ArrayBuffer;
  rLevels: ArrayBuffer;
  wLevels: ArrayBuffer;
  /** buildings (near), their facade window attributes (building-mesher BuildingMeshData.windows) and their far silhouettes */
  bVertices: ArrayBuffer;
  bRamps: ArrayBuffer;
  /**
   * Uint32 triangle lists into the welded vertices (weld.ts) of the drape, the buildings (b), the
   * glass (g), the roads (r) and the water (w); empty: the vertices are the list (a mesh cached before)
   */
  index: ArrayBuffer;
  bIndex: ArrayBuffer;
  gIndex: ArrayBuffer;
  rIndex: ArrayBuffer;
  midIndex: ArrayBuffer;
  rMidIndex: ArrayBuffer;
  wIndex: ArrayBuffer;
  bWindows: ArrayBuffer;
  bTextures: ArrayBuffer;
  bEaveShade: ArrayBuffer;
  bWindowLight: ArrayBuffer;
  /** the first bCore building vertices: the buildings without their small parts (the far LOD) */
  bCore: number;
  /** see-through faces: greenhouse glass (building-mesher BuildingMeshData.glass), drawn blended */
  gVertices: ArrayBuffer;
  gRamps: ArrayBuffer;
  /** the structure kind of each building vertex: Uint32 pairs (first vertex, kind), structure-kinds KindRuns */
  bKinds: ArrayBuffer;
  silhouettes: ArrayBuffer;
  trees: ArrayBuffer;
  lights: ArrayBuffer;
  /** night: roof obstruction lights (near; lit windows are on the walls), building lights (far), mast beacons (any distance) */
  roofLights: ArrayBuffer;
  nightDots: ArrayBuffer;
  beacons: ArrayBuffer;
  bridgeBeacons: ArrayBuffer;
  /** far stand-in for masts: GL line vertex pairs (x, y, z, palette index) */
  mastLines: ArrayBuffer;
  /** the power supports as GL line vertex pairs (x, y, z, palette index): a phone's simple props */
  poleLines: ArrayBuffer;
  /** road ribbons (near, pos+normal with Uint32 face colours) and their far 1 px GL lines (x, y, z, palette index) */
  rVertices: ArrayBuffer;
  railGround: ArrayBuffer;
  rRamps: ArrayBuffer;
  /** per road vertex WINDOW_ATTR_FLOATS: the railway track's u, v (osm-mesher roadAttrs) */
  rAttrs: ArrayBuffer;
  transitions?: ArrayBuffer;
  roadTransitions?: ArrayBuffer;
  poolTransitions?: ArrayBuffer;
  waterDistances?: ArrayBuffer;
  landDistances?: ArrayBuffer;
  roadDistances?: ArrayBuffer;
  /** water areas and river ribbons (pos+normal with Uint32 face colours), drawn with depth writes: nothing overlaps them */
  wVertices: ArrayBuffer;
  wRamps: ArrayBuffer;
  roadLines: ArrayBuffer;
  /** pitch markings: near 1 px GL lines (x, y, z, palette index) */
  pitchLines: ArrayBuffer;
  /** Night light points, followed by illumination-only points. */
  lamps: ArrayBuffer;
  /** Power conductors, lift ropes and wall edges as endpoint pairs of x, y, z and colour. */
  wires: ArrayBuffer;
  railWires: ArrayBuffer;
  /** lighthouses' and sea lights' flashes (lighthouse-mesher FLASH_STRIDE) */
  flashes: ArrayBuffer;
  /** traffic lights, their lenses lit each frame (traffic-signals SIGNAL_STRIDE) */
  signals: ArrayBuffer;
  /** road signs, the near ones drawn from their rows (road-signs SIGN_STRIDE) */
  signs: ArrayBuffer;
  /** cars on the roads (traffic.ts): way pieces and lanes */
  trafficWays: ArrayBuffer;
  trafficCars: ArrayBuffer;
  terrainSource?: OsmTerrainSource;
  runways: number;
  /**
   * The tile's OSM, just downloaded, decides its shore (a coastline, or DEM sea without one): its
   * terrain was built without it and is rebuilt (TinOptions.coast). From the cache it is false: the raw OSM was there when the
   * terrain worker built the tile, so the terrain already has the coastline.
   */
  coast: boolean;
  /**
   * The tile's OSM, just downloaded, gave this build its ground covers (z14: ground-cover.ts, roads or
   * not; the surface is built under the roads and the covers): the terrain was built without them and
   * is rebuilt. From the cache false, like `coast`.
   */
  roads: boolean;
}

export interface OsmErrorResponse {
  type: 'error';
  id: number;
  retryable: boolean;
  message: string;
}

interface WorkerScope {
  onmessage: ((e: MessageEvent<OsmRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const ctx = self as unknown as WorkerScope;
const source = new OsmSource();

/**
 * What in a tile's OSM reshapes its terrain: runways (flattened) and the shore — a coastline, or
 * DEM sea in a tile without one (it becomes all land or all sea; see TinOptions.coast).
 */
/** `runways`: aerodromes and runways — what puts terrain on a pad (see aerodrome.ts) */
/**
 * What of a tile's OSM reshapes the terrain beyond it: `runways`, its aerodromes and runways (their
 * pads blend into the neighbours' relief, which the caller rebuilds round it, and they get an ILS);
 * not its sports grounds, whose pads stay within the tile (counted, every OSM tile of a town centre
 * rebuilt the terrain 2.5 km round: thousands of rebuilds while central Moscow loaded)
 */
function terrainFlags(data: Pick<OsmTileData, 'areas' | 'lines'>, lattice?: Float32Array): { runways: number; coast: boolean } {
  const demSea = lattice ? lattice.some((h) => h < COAST_LEVEL) : false;
  return { runways: neighbourPads(data).length, coast: coastlineWays(data.lines).length > 0 || demSea };
}

/** Recover the runway count from raw OSM for meshes cached before the count was saved. */
function cachedRunways(raw: OsmTerrainSource): number {
  try {
    return raw ? neighbourPads(parseOsmTile(raw)).length : 0;
  } catch {
    return 0;
  }
}

function concatF32(a: Float32Array, b: Float32Array) {
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
function concatU32(a: Uint32Array, b: Uint32Array): Uint32Array {
  const out = new Uint32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

ctx.onmessage = async (e: MessageEvent<OsmRequest>) => {
  const { id, tile, detail, liveAreaColours } = e.data;
  const grade = e.data.grade ?? NEUTRAL_GRADE;
  const areaStyles = e.data.areaStyles;
  const treeDensity = e.data.treeDensity ?? 1;
  const cacheTerrain = isNeutralGrade(grade) && (!areaStyles || isDefaultAreaStyles(areaStyles));
  const useCache = cacheTerrain && treeDensity === 1;
  const colourSuffix = liveAreaColours ? LIVE_AREA_COLOUR_CACHE_SUFFIX : '';
  // draped on the terrain TIN: a cached mesh is only valid for the terrain version it was built on,
  // and near ('full': on the surface built under its roads and covers) for the raw OSM it was built
  // from, by its download time (`raw`), as the terrain worker's mesh is: a raw fetched anew by
  // whoever is another surface
  const keyOf = (raw: OsmTerrainSource) =>
    `${tileKey(osmSourceMode() === 'pmtiles' ? 'osmmesh-pm' : 'osmmesh', tile, OSM_MESH_SCHEMA)}/t${SCHEMA_VERSION}/${detail}${detail === 'full' && raw ? `@${raw.ts}` : ''}${colourSuffix}`;
  const send = (m: Omit<OsmMeshResponse, 'type' | 'id'>) => {
    const res: OsmMeshResponse = { type: 'mesh', id, ...m };
    const transfers: ArrayBuffer[] = [];
    for (const stream of [res.transitions, res.roadTransitions, res.poolTransitions]) if (stream) transfers.push(stream);
    if (e.data.drawLayout) {
      if (res.waterDistances) transfers.push(res.waterDistances);
      if (res.landDistances) transfers.push(res.landDistances);
      if (res.roadDistances) transfers.push(res.roadDistances);
      const width = tileSizeMeters(tile);
      // Derive local sound sources for fresh and cached tiles alike, before releasing the meshes.
      const sound: OsmSoundMaps = res.sound = res.vegetation
        ? plantCover(width, res.vertices, new Uint32Array(res.index), res.vegetation) : {};
      const boxes = new Float32Array(res.silhouettes), props = new Float32Array(res.trees);
      for (let i = 0; i < boxes.length; i += BUILDING_SILHOUETTE_STRIDE) {
        addCover(sound.buildings ??= soundMap(width), boxes[i], boxes[i + 2], 4 * boxes[i + 6] * boxes[i + 7]);
      }
      for (let i = 0; i < props.length; i += TREE_STRIDE) {
        if (props[i + 5] < TREE_TYPES) addCover(sound.trees ??= soundMap(width), props[i], props[i + 2], 0.35 * props[i + 3] ** 2);
      }
      for (const map of [sound.buildings, sound.trees, sound.grass, sound.woodland]) if (map) transfers.push(map.buffer);
      const attrs = new Float32Array(res.rAttrs);
      const { index, ...roads } = roadPasses(res.rVertices, attrs, res.rIndex, width);
      res.rIndex = index;
      const layout: OsmDrawLayout = res.layout = { roads };
      if (res.rMidIndex.byteLength) {
        const { index, ...midRoads } = roadPasses(res.rVertices, attrs, res.rMidIndex, width);
        res.rMidIndex = index;
        layout.midRoads = midRoads;
      }
      const cuts = [res.bCore], kinds = new Uint32Array(res.bKinds);
      for (let i = 0; i < kinds.length; i += 2) cuts.push(kinds[i]);
      layout.buildings = partitionIndex(res.bVertices, res.bIndex, width, cuts.sort((a, b) => a - b));
      layout.ground = partitionIndex(res.vertices, res.index, width);
      layout.medium = partitionIndex(res.vertices, res.midIndex, width);
      layout.water = partitionIndex(res.wVertices, res.wIndex, width);
      for (const cells of [layout.buildings, layout.ground, layout.medium, layout.water, roads.cells, layout.midRoads?.cells]) {
        if (cells) transfers.push(cells.buffer);
      }
    }
    ctx.postMessage(res, [
      ...transfers, res.vertices, res.ramps, res.index, res.bIndex, res.gIndex, res.rIndex, res.midIndex, res.rMidIndex, res.wIndex, res.levels, res.rLevels, res.wLevels, res.bVertices, res.bRamps, res.bWindows, res.bTextures, res.bEaveShade, res.bWindowLight, res.bKinds, res.gVertices, res.gRamps, res.silhouettes, res.trees, res.lights,
      res.roofLights, res.nightDots, res.beacons, res.bridgeBeacons, res.mastLines, res.poleLines,
      res.rVertices, res.rRamps, res.rAttrs, res.railGround, res.wVertices, res.wRamps, res.roadLines, res.pitchLines, res.lamps, res.wires, res.railWires, res.flashes, res.signals, res.signs,
      ...(res.vegetation ? [res.vegetation] : []),
      ...(res.slopeAspect ? [res.slopeAspect] : []),
      ...(res.rSlopeAspect ? [res.rSlopeAspect] : []),
      ...(res.treeSlopeAspect ? [res.treeSlopeAspect] : []),
      res.trafficWays, res.trafficCars, ...(res.cropRows ? [res.cropRows] : []), ...(res.cropEdges ? [res.cropEdges] : []),
    ]);
  };
  const empty = () => new ArrayBuffer(0);
  try {
    const raw = detail === 'full' ? await source.fetchRaw(tile, detail) : null;
    const terrainSource = detail === 'full' ? raw : undefined;
    const cached = useCache && (detail !== 'full' || raw) ? await getCachedMesh(keyOf(raw)) : undefined;
    if (cached) {
      const upgrade = detail === 'full' && cached.surfaceLodVersion !== SURFACE_LOD_VERSION;
      const midIndex = upgrade ? surfaceLod(tile, cached.vertices, cached.index ?? empty(), cached.ramps, cached.levels ?? empty()) : cached.midIndex ?? empty();
      const rMidIndex = upgrade
        ? surfaceLod(tile, cached.rVertices ?? empty(), cached.rIndex ?? empty(), cached.rRamps ?? empty(), cached.rLevels ?? empty(), cached.rAttrs)
        : cached.rMidIndex ?? empty();
      if (upgrade) {
        await putCachedMesh({ ...cached, surfaceLodVersion: SURFACE_LOD_VERSION, midIndex, rMidIndex })
          .catch((err) => console.warn(`[osm] ${cached.key} surface LOD not cached: ${err}`));
      }
      send({
        vertices: cached.vertices, ramps: cached.ramps, vegetation: cached.vegetation, slopeAspect: cached.slopeAspect, rSlopeAspect: cached.rSlopeAspect, treeSlopeAspect: cached.treeSlopeAspect, cropRows: cached.cropRows, cropEdges: cached.cropEdges,
        index: cached.index ?? empty(), bIndex: cached.bIndex ?? empty(), gIndex: cached.gIndex ?? empty(), rIndex: cached.rIndex ?? empty(), wIndex: cached.wIndex ?? empty(),
        midIndex, rMidIndex,
        levels: cached.levels ?? empty(), rLevels: cached.rLevels ?? empty(), wLevels: cached.wLevels ?? empty(),
        bVertices: cached.bVertices ?? empty(), bRamps: cached.bRamps ?? empty(), bWindows: cached.bWindows ?? empty(),
        bTextures: cached.bTextures ?? empty(),
        bEaveShade: cached.bEaveShade ?? empty(),
        bWindowLight: cached.bWindowLight ?? empty(),
        bCore: cached.bCore ?? (cached.bRamps?.byteLength ?? 0) / 4,
        gVertices: cached.gVertices ?? empty(), gRamps: cached.gRamps ?? empty(),
        bKinds: cached.bKinds ?? empty(),
        silhouettes: cached.silhouettes ?? empty(),
        trees: cached.trees ?? empty(), lights: cached.lights ?? empty(),
        roofLights: cached.roofLights ?? empty(), nightDots: cached.nightDots ?? empty(),
        beacons: cached.beacons ?? empty(), mastLines: cached.mastLines ?? empty(), poleLines: cached.poleLines ?? empty(),
        bridgeBeacons: cached.bridgeBeacons ?? empty(),
        rVertices: cached.rVertices ?? empty(), rRamps: cached.rRamps ?? empty(), rAttrs: cached.rAttrs ?? empty(), roadLines: cached.roadLines ?? empty(), pitchLines: cached.pitchLines ?? empty(),
        railGround: cached.railGround ?? empty(),
        transitions: cached.transitions, roadTransitions: cached.roadTransitions, poolTransitions: cached.poolTransitions,
        landDistances: cached.landDistances, roadDistances: cached.roadDistances,
        waterDistances: cached.waterDistances, wVertices: cached.wVertices ?? empty(), wRamps: cached.wRamps ?? empty(),
        lamps: cached.lamps ?? empty(), wires: cached.wires ?? empty(), railWires: cached.railWires ?? empty(), flashes: cached.flashes ?? empty(), signals: cached.signals ?? empty(), signs: cached.signs ?? empty(),
        trafficWays: cached.trafficWays ?? empty(), trafficCars: cached.trafficCars ?? empty(),
        terrainSource,
        runways: cached.runways ?? cachedRunways(raw),
        coast: false,
        roads: false,
      });
      return;
    }
    const data = detail === 'full' ? parseOsmTile(raw) : await source.fetch(tile, detail);
    const grid = gridForZoom(tile.z);
    // Q40: one shared lattice surface (aerodromes on their pads for 'full') → the same isoline TIN the terrain mesh renders
    const dem = await loadTileDem(tile, grid);
    const { heights: lattice, borders } = dem;
    const pads = detail === 'full' ? await loadPads(data) : [];
    applyQuarryBenches(tile, grid, lattice, data.areas, data.lines);
    applyPads(dem, tile, grid, pads);
    // mapped summits up to their height, as the terrain worker raises them (peaks.ts)
    applyPeaks(dem, tile, grid, await groundPeaks(peaksOf(data.points), tile.z));
    // the same face colours as the terrain mesh (height × temperature, climate-colour.ts)
    const ls = { faceColor: climateFaceColor(tile, grid, lattice) };
    // the same TIN as the terrain worker builds from the same OSM: coastline and roads included
    const roads = detail === 'full' ? await fetchRoadSurface(tile, data, pads) : undefined;
    // and the covers the terrain worker builds (z14 with its OSM, roads or not): the drape is on the same faces
    const cover = detail === 'full' && tile.z === DETAIL_Z ? await loadGroundCover(tile, grid, raw ? data : undefined, roads) : undefined;
    const tin = buildSurfaceTin(tile, grid, lattice, { borders, coast: coastlineWays(data.lines), pads, roads, cover });
    const drape = tinSampler(tin, tile);
    // foliage: the colour of the land face under the tree, pulled to the nearest green land colour
    const locate = tinLocator(tin, tile);
    const treeRamp = (lon: number, lat: number) => {
      const r = locate(lon, lat);
      if (!r) return RAMP.FOREST;
      const t = tin.tris[r.tri];
      const ramp = ls.faceColor(tin.vx[t.a], tin.vy[t.a], tin.vx[t.b], tin.vy[t.b], tin.vx[t.c], tin.vy[t.c]);
      return isMaterial(ramp) ? RAMP.FOREST : canopyColour(greenColour(ramp));
    };
    const mesh = buildOsmMesh({ tile, detail, data, sampleHeight: drape, tin, buildings: false, faceColor: ls.faceColor, areaStyles, liveAreaColours, roads, cover });
    const clipped = clipTileData(data, tile);
    const own = applyBuildingFootings(clipped.buildings, pads);
    const toLattice = tileLattice(tile, grid);
    const styles = areaStyles ?? DEFAULT_AREA_STYLES;
    // Sample the cover at the wall, including areas drawn over faces that cross a cover boundary.
    const groundColour = (lon: number, lat: number): number | undefined => {
      const r = locate(lon, lat);
      if (!r) return undefined;
      const t = tin.tris[r.tri];
      const ramp = ls.faceColor(tin.vx[t.a], tin.vy[t.a], tin.vx[t.b], tin.vy[t.b], tin.vx[t.c], tin.vy[t.c]);
      if (cover) {
        const [x, y] = toLattice([lon, lat]);
        const shape = cover.shapes[cover.locate(x, y)];
        if (shape) return coverRamp(shape, styles, rgbOf(ramp), liveAreaColours);
      }
      return ramp === RAMP.WATER ? ramp : snowy(ramp);
    };
    // the whole fetch's roads: a garage by the border faces a road of the next tile
    const garageRoads = data.lines.filter((l) => isCarriageway(l.tags)).map((l) => l.points);
    // Also use the whole fetch's aprons, taxiways and entrances for buildings at the border.
    const houses = buildBuildingMesh({
      tile, buildings: own, includeSilhouettes: true, nearbyBuildings: applyBuildingFootings(data.buildings, pads), bakeWindowLight: detail === 'full',
      sampleHeight: drape, points: data.points, groundColour, roads: garageRoads, coveredRoads: data.lines, ...hangarTargets(data.areas, data.lines),
    });
    // antenna trusses are drawn with the buildings (near), as lines far away
    const masts = buildMasts(clipped.points, tile, drape);
    // bridge bodies and embankments (bridge-mesher.ts) are solid like the buildings and drawn with
    // them: after the buildings' core, as part of it (the far LOD and the shadows draw the core only)
    // piers and breakwaters (pier-mesher.ts) likewise: solid, with the bridges in the core
    const piers = buildPiers(tile, clipped.lines, clipped.areas, drape);
    // and the minarets (minaret-mesher.ts): mapped, or guessed by the tile's mosques; the whole fetch's
    // mapped ones keep a mosque by the border from a guess; far away a line each, as the masts
    const known = [
      ...data.points.filter((p) => isMappedMinaret(p.tags)).map((p) => p.at),
      ...data.buildings.filter((b) => isMappedMinaret(b.tags) && b.rings[0]?.length).map((b) => b.rings[0][0]),
    ];
    const minarets = buildMinarets(minaretSites(clipped.points, own, known), tile, drape);
    // and the power lines' pylons and poles (power-mesher.ts), from the whole lines; their conductors are GL lines
    const power = buildPower(tile, data.lines, drape, data.points);
    // and the ruins (ruin-mesher.ts): roofless walls, left out of the houses (building-mesher isRuin)
    const ruins = buildRuins(tile, own, drape, true);
    // and the cable cars and chair lifts (aerialway-mesher.ts) from the whole lines: their ropes with the conductors
    const liftSupportPts = aerialwaySupportPoints(data.lines, data.points);
    let liftSupportHeight: HeightSampler = drape;
    if (liftSupportPts.length > 0) {
      const hs = await demHeights(liftSupportPts, tile.z);
      const byPoint = new Map<string, number>();
      liftSupportPts.forEach((p, i) => {
        if (Number.isFinite(hs[i])) byPoint.set(`${p[0]},${p[1]}`, hs[i]);
      });
      liftSupportHeight = (lon, lat) => byPoint.get(`${lon},${lat}`) ?? drape(lon, lat);
    }
    const lifts = buildAerialways(tile, data.lines, data.points, drape, liftSupportHeight);
    // and the lighthouses and the sea's lights (lighthouse-mesher.ts): their towers, their lights flashing at night
    const lighthouses = buildLighthouses(tile, data.points, drape);
    // and the tombs (tomb-mesher.ts): Lycia's rock-cut fronts, sarcophagi and pillar tombs
    const tombs = buildTombs(tile, data.points, drape);
    // Use the whole fetch so a gate at a tile edge can still be matched to its fence.
    const walls = buildWalls(tile, data.lines, drape, roads, mesh.deckHeight, data.points);
    const barriers = buildRoadBarriers(tile, { lines: data.lines, points: data.points, areas: clipped.areas }, drape, mesh.deckHeight);
    const tollBooths = buildTollBooths(tile, data, drape, mesh.deckHeight);
    const fixtures = buildStreetFixtures(tile, data.points, drape, data.lines);
    const busShelters = buildBusShelters(tile, data, drape);
    const manMade = buildManMade(tile, data, drape);
    // and the stadiums' stands (stadium-mesher.ts), along their long sides, on their level pads
    const stadiums = buildStadiums(tile, data.areas, drape);
    // and the dams and weirs (dam-mesher.ts) from the whole lines
    const dams = buildDams(tile, data.lines, drape);
    // and the cranes (crane-mesher.ts), their booms over the whole fetch's water; the dry and floating docks (dock-mesher.ts)
    const cranes = buildCranes(tile, data.points, data.lines, data.areas, drape);
    const docks = buildDocks(tile, data.areas, drape);
    const rocks = await buildRocks(tile, data.areas, data.points, drape, tin);
    const pumps = buildFuelPumps(tile, own, drape, data.lines);
    // each part of the solids with its structure kind (structure-kinds), in this order
    const parts = [
      [mesh.bridges, STRUCTURE.BRIDGE], [piers, STRUCTURE.PIER], [minarets, STRUCTURE.MINARET], [power, STRUCTURE.POWER],
      [ruins, STRUCTURE.RUINS], [lifts, STRUCTURE.LIFT], [lighthouses, STRUCTURE.LIGHTHOUSE], [tombs, STRUCTURE.TOMB],
      [walls, STRUCTURE.WALL], [barriers, STRUCTURE.WALL], [tollBooths, STRUCTURE.TOLL_BOOTH], [stadiums, STRUCTURE.STADIUM], [dams, STRUCTURE.DAM], [cranes, STRUCTURE.CRANE], [docks, STRUCTURE.DOCK],
      ...manMade.parts,
      [fixtures.billboards, STRUCTURE.BILLBOARD], [fixtures.containers, STRUCTURE.WASTE_CONTAINER],
      [busShelters, STRUCTURE.BUS_SHELTER],
      [rocks, STRUCTURE.ROCK], [pumps, STRUCTURE.CANOPY],
      ...(mesh.railSites ? [
        [mesh.railSites.platforms, STRUCTURE.RAIL_PLATFORM],
        [mesh.railSites.stations, STRUCTURE.RAIL_STATION],
        [mesh.railSites.crossings, STRUCTURE.RAIL_CROSSING],
      ] as const : []),
    ] as const;
    const solid = {
      vertices: parts.map(([p]) => p.vertices).reduce(concatF32),
      ramps: parts.map(([p]) => p.ramps).reduce(concatU32),
    };
    const core = houses.coreVertexCount, decks = solid.ramps.length;
    // night glow: each terrain triangle lit by how densely it is built up, and everything on it too;
    // a house as one, by its footprint (a wall split between two lit levels shows a diagonal seam)
    const levels = glowLevels(buildingCoverage(tin, tile, own, locate));
    // the z14 terrain mesh on this same surface, into the terrain worker's cache (as it would build it
    // from the same raw OSM): the terrain tile rebuilt once this OSM is in finds it there, instead of
    // loading the pads, the road surface, the covers and the TIN again. Before the reply, which triggers that rebuild
    let groundEdges: Uint32Array | undefined;
    let bake: ReturnType<typeof waterDistanceBaker> | undefined;
    if (raw && cover) {
      const key = terrainMeshKey(tile, raw) + colourSuffix;
      const terrainOpts = {
        tile, grid, heights: lattice, borders, aspect: dem.aspect, slopes: dem.slopes, faceColor: ls.faceColor, coast: coastlineWays(data.lines), pads, roads, cover, areaStyles, liveAreaColours,
        glow: () => levels, surface: tin,
      };
      if (cacheTerrain && !(await hasCachedMesh(key))) {
        const terrain = buildTerrainMesh(terrainOpts);
        groundEdges = terrain.groundEdges;
        if (terrain.waterEdges) bake = waterDistanceBaker(terrain.waterEdges.buffer);
        await putCachedMesh({ key, ts: Date.now(), ...terrainMeshBuffers(terrain, true, bake) })
          .catch(err => console.warn(`[osm] terrain mesh of ${tile.z}/${tile.x}/${tile.y} not cached: ${err}`));
      } else if (!liveAreaColours && (mesh.water.ramps.length || mesh.ramps.length || mesh.roads.ramps.length)) {
        const edges = terrainTransitionEdges(terrainOpts);
        groundEdges = edges.groundEdges;
        if (edges.waterEdges) bake = waterDistanceBaker(edges.waterEdges.buffer);
      }
    }
    applyGlowByRuns(houses.ramps, houses.footprints, tile, locate, levels);
    applyGlow(solid.vertices, solid.ramps, tile, locate, levels);
    applyGlow(masts.vertices, masts.ramps, tile, locate, levels);
    const railway = mesh.railInfrastructure;
    if (railway) applyGlow(railway.vertices, railway.ramps, tile, locate, levels);
    const small = railway?.ramps.length ? {
      vertices: concatF32(masts.vertices, railway.vertices),
      ramps: concatU32(masts.ramps, railway.ramps),
    } : masts;
    // the same order: the houses' core, the solids, the houses' small parts, the masts
    const kinds = new KindRuns();
    for (let i = 0; i < houses.kinds.length; i += 2) {
      const first = houses.kinds[i];
      if (first >= core) break;
      kinds.mark(first, houses.kinds[i + 1]);
    }
    let at = core;
    const solidAttrs = new Float32Array(decks * WINDOW_ATTR_FLOATS);
    for (const [p, kind] of parts) {
      if (p === walls) solidAttrs.set(walls.attrs, (at - core) * WINDOW_ATTR_FLOATS);
      if (p === mesh.bridges && mesh.bridges.attrs) solidAttrs.set(mesh.bridges.attrs, (at - core) * WINDOW_ATTR_FLOATS);
      kinds.mark(at, kind);
      at += p.ramps.length;
    }
    const withStructurePadding = <T extends Float32Array | Uint32Array>(attr: T): T => {
      if (!attr.length) return attr;
      const out = new (attr.constructor as new (n: number) => T)(attr.length + decks + small.ramps.length);
      out.set(attr.subarray(0, core));
      out.set(attr.subarray(core), core + decks);
      return out;
    };
    const bmesh = {
      vertices: concatF32(insertAt(houses.vertices, solid.vertices, core * 6), small.vertices),
      ramps: concatU32(insertAt(houses.ramps, solid.ramps, core), small.ramps),
      windows: concatF32(insertAt(houses.windows, solidAttrs, core * WINDOW_ATTR_FLOATS), new Float32Array(small.ramps.length * WINDOW_ATTR_FLOATS)),
      textures: withStructurePadding(houses.textures),
      eaveShade: withStructurePadding(houses.eaveShade),
      windowLight: withStructurePadding(houses.windowLight),
    };
    for (let i = 0; i < houses.kinds.length; i += 2) {
      const first = houses.kinds[i], end = i + 2 < houses.kinds.length ? houses.kinds[i + 2] : houses.vertexCount;
      // a run that starts in the core and goes on into the small parts is cut at the core's end
      if (end > core) kinds.mark(Math.max(first, core) + decks, houses.kinds[i + 1]);
    }
    kinds.mark(houses.vertexCount + decks, STRUCTURE.MAST);
    if (railway?.ramps.length) kinds.mark(houses.vertexCount + decks + masts.ramps.length, STRUCTURE.RAIL_INFRASTRUCTURE);
    // The far window dots use facade cells once the building meshes are out of range.
    const night = buildingNightLights(own, tile, drape);
    const props = buildProps({
      tile, detail, data, sampleHeight: drape, treeRamp, treeDensity, hedges: walls.hedges,
      roadCover: cover && { shapes: cover.shapes, grid, locate: cover.locate },
    });
    if (!liveAreaColours) applyGlow(mesh.vertices, mesh.ramps, tile, locate, levels);
    applyGlow(mesh.roads.vertices, mesh.roads.ramps, tile, locate, levels);
    applyGlow(mesh.water.vertices, mesh.water.ramps, tile, locate, levels);
    const turbines = turbineInstances(clipped.points, tile, drape);
    const instances = [props.trees, houses.acs, mesh.lampPosts, props.yachts, turbines, props.christmasTrees, props.vines, props.hedges].reduce(concatF32);
    applyGlowToTrees(instances, tile, locate, levels);
    // each mesh welded into an index (weld.ts): its ranges (the core, the kinds' runs) are the index's
    const welded = (vertices: Float32Array, ramps: Uint32Array, ...more: [Float32Array | Uint32Array, number][]) => {
      const w = weld(ramps.length, [{ data: vertices, size: 6, normal: true }, { data: ramps, size: 1 }, ...more.map(([data, size]) => ({ data, size }))]);
      return { index: w.index.buffer as ArrayBuffer, streams: w.streams.map((a) => (a.buffer === vertices.buffer || more.some(([m]) => m === a) ? a.slice().buffer : a.buffer) as ArrayBuffer) };
    };
    const surface = (vertices: Float32Array, ramps: Uint32Array, ...attributes: [Float32Array | Uint32Array, number][]) => {
      const bands = groundVertexTransitions(groundEdges, vertices, ramps, true);
      if (bands) attributes.push([bands, 4]);
      const result = welded(vertices, ramps, ...attributes);
      return { ...result, transitions: bands && result.streams.pop() };
    };
    const attributes: [Float32Array | Uint32Array, number][] = [[mesh.depthLevels, 1]];
    if (mesh.cropRows) attributes.push([mesh.cropRows, CROP_ROWS_SIZE]);
    if (mesh.vegetation) attributes.push([mesh.vegetation, 1]);
    const ground = surface(mesh.vertices, mesh.ramps, ...attributes);
    const vegetation = mesh.vegetation && Uint8Array.from(new Uint32Array(ground.streams[mesh.cropRows ? 4 : 3])).buffer;
    const ribbons = surface(mesh.roads.vertices, mesh.roads.ramps, [mesh.roadAttrs, WINDOW_ATTR_FLOATS], [mesh.roadDepthLevels, 1]);
    const aspectGrid = dem.aspect ?? latticeSlopeAspect(tile, grid, lattice);
    const slopeAspect = verticesSlopeAspect(tile, grid, aspectGrid, new Float32Array(ground.streams[0]));
    const rSlopeAspect = verticesSlopeAspect(tile, grid, aspectGrid, new Float32Array(ribbons.streams[0]));
    const treeSlopeAspect = instancesSlopeAspect(tile, grid, aspectGrid, instances, TREE_STRIDE, TREE_TYPES);
    const water = surface(mesh.water.vertices, mesh.water.ramps, [mesh.waterDepthLevels, 1]);
    const solids = welded(bmesh.vertices, bmesh.ramps, [bmesh.windows, WINDOW_ATTR_FLOATS], [bmesh.textures, 1], [bmesh.eaveShade, 1], [bmesh.windowLight, 1]);
    const glass = welded(houses.glass.vertices, houses.glass.ramps);
    const midIndex = detail === 'full' ? surfaceLod(tile, ground.streams[0], ground.index, ground.streams[1], ground.streams[2]) : empty();
    const rMidIndex = detail === 'full'
      ? surfaceLod(tile, ribbons.streams[0], ribbons.index, ribbons.streams[1], ribbons.streams[3], ribbons.streams[2]) : empty();
    const out = {
      vertices: ground.streams[0], ramps: ground.streams[1], index: ground.index, vegetation, slopeAspect, rSlopeAspect,
      cropRows: mesh.cropRows && ground.streams[3], cropEdges: mesh.cropEdges?.buffer,
      midIndex, rMidIndex,
      levels: ground.streams[2], rLevels: ribbons.streams[3], wLevels: water.streams[2],
      bVertices: solids.streams[0], bRamps: solids.streams[1], bWindows: solids.streams[2], bIndex: solids.index,
      bTextures: solids.streams[3],
      bEaveShade: solids.streams[4],
      bWindowLight: solids.streams[5],
      bKinds: new Uint32Array(kinds.pairs).buffer,
      // the masts come after the houses: small parts too
      bCore: core + decks,
      gVertices: glass.streams[0], gRamps: glass.streams[1], gIndex: glass.index,
      silhouettes: concatF32(houses.silhouettes, ruins.silhouettes).buffer,
      // instances sorted by type: trees, then air conditioners, then lamp posts (props-mesher INSTANCE)
      trees: instances.buffer as ArrayBuffer, treeSlopeAspect, lights: props.lights.slice().buffer,
      roofLights: night.roofLights.slice().buffer, nightDots: night.dots.slice().buffer,
      beacons: concatF32(masts.beacons, cranes.beacons).buffer as ArrayBuffer, mastLines: [masts.lines, minarets.lines, cranes.lines].reduce(concatF32).buffer as ArrayBuffer,
      bridgeBeacons: mesh.bridgeBeacons.slice().buffer,
      poleLines: power.lines.slice().buffer,
      rVertices: ribbons.streams[0], rRamps: ribbons.streams[1], rAttrs: ribbons.streams[2], rIndex: ribbons.index,
      railGround: mesh.railGround.buffer as ArrayBuffer,
      transitions: ground.transitions, roadTransitions: ribbons.transitions, poolTransitions: water.transitions,
      landDistances: bake?.({ vertices: ground.streams[0], ramps: ground.streams[1], index: ground.index }),
      roadDistances: bake?.({ vertices: ribbons.streams[0], ramps: ribbons.streams[1], index: ribbons.index }),
      waterDistances: bake?.({ vertices: water.streams[0], ramps: water.streams[1], index: water.index }),
      wVertices: water.streams[0], wRamps: water.streams[1], wIndex: water.index,
      roadLines: mesh.roadLines.slice().buffer,
      pitchLines: mesh.pitchLines.slice().buffer,
      lamps: mesh.lamps.slice().buffer,
      wires: [power.wires, lifts.ropes, walls.lines, barriers.lines, manMade.lines].reduce(concatF32).slice().buffer,
      railWires: railway ? railway.wires.buffer as ArrayBuffer : empty(),
      flashes: lighthouses.flashes.slice().buffer,
      signals: mesh.signals.slice().buffer,
      signs: mesh.signs.slice().buffer,
      trafficWays: mesh.traffic.ways.buffer as ArrayBuffer, trafficCars: mesh.traffic.cars.buffer as ArrayBuffer,
    };
    // under the raw it was built from (just fetched, or kept)
    // a cache that cannot take it (the quota) fails no tile: it is built again next time
    const flags = detail === 'full' ? terrainFlags(data, lattice) : { runways: 0, coast: false };
    if (useCache && (detail !== 'full' || raw)) {
      const key = keyOf(raw);
      await putCachedMesh({ key, ts: Date.now(), surfaceLodVersion: SURFACE_LOD_VERSION, runways: flags.runways, ...out }).catch((err) => console.warn(`[osm] ${key} not cached: ${err}`));
    }
    send({ ...out, ...flags, terrainSource, roads: cover !== undefined });
  } catch (err) {
    const res: OsmErrorResponse = {
      type: 'error',
      id,
      retryable: err instanceof RetryableError,
      message: err instanceof Error ? err.message : String(err),
    };
    ctx.postMessage(res);
  }
};
