// 70: summits raised to their ele (peaks.ts), cliff rock bands (cliffs.ts); 71: swimming pools; 72: land zones; 73: ruins are dark at night (night-glow); 74: summits pull the ground up within PEAK.REACH_M; 75: terrain, zone and roof colours matched to an aerial panorama (climate-colour, area-styles, building-mesher); 76: shaded forest floor; 77: transition belts round the land areas (ground-cover 'belt'); 78: untagged roofs by climate (warm: terracotta and pale concrete), rosier town zones; 79: every sports ground on a level pad; 80: the sea up to COAST_SEA_NEAR_MAX_M near the coastline; 81: the parts of a building in one style (overpass shareStyleInParts); 82: at-grade junctions as surfaces of their own, the roads trimmed to them (junctions.ts); 102: a footbridge's ramps and steps (the urban paths its lift holds up: NetWay.approach) structures like it, decks on walls with parapets over the ground left as it was, met with it and at their bends in mitres (bridge-mesher deckJoint), coming down at 45° (road-levels PATH_GRADE); every embankment a prism a stretch, swept round its bends; the parapets closed at a slab's cut ends; 104: traffic lights at the junctions mapped with them (ground-cover signals); 105: traffic lights on the right of their traffic, lit lenses on their heads; 106: junctions' shoulders round their kerbs, a road widening over its whole length, a branch wider than its trunk narrowing to it; 107: paths over the roads' shoulders, pedestrian crossings' yellow-white zebras; 108: welded terrain meshes drawn by their index (weld.ts); 110: a style's crowning cornice on a frieze over the top floor's windows, a gap of wall over their surrounds (building-mesher friezeHeight); 111: street lamps' arms raised 30°, their light a lens under the head, a street's lamps in one colour temperature (palette.ts streetLampValue); 112: garages one storey, a row of doors on the wall facing the road (building-mesher garageDoors); 113: houses under pitched roofs (terraces gabled), bungalows one storey, low sheds and huts, carports canopies (building-mesher HOUSE_ROOFS, SHED, CARPORT_M); 114: no windows on tanks, hangars, minarets, containers and tents (building-mesher UNLIT_TYPES); 115: wooden walls and roofs in shades of their own, boards on them (palette WOOD_FLAG, BOARDS); 116: no parapet on a one-storey shed, garage or outbuilding (building-mesher PARAPET.ONE_STOREY_M); 117: hangars an arch from the ground unless OSM tells their shape, doors facing the apron (building-mesher HANGAR); 118: an arch turned so its door end faces the apron, at most HANGAR.ARCH_MAX_M high by default; 119: an arch's door under its chords (building-mesher archDoorHeight); 120: farm buildings one storey under gabled roofs, half of them wooden; farmhouses, cabins, static caravans (building-mesher FARM); 123: wet docks are water, dry docks floored (way-styles dockKind); 124: hipped and gabled roofs on footprints where two all but antiparallel edges meet (straight-skeleton spike); 125: heights from Mapterhorn's planet layer, z13+ cut from z12 (terrain-source); 126: an outline none of whose parts reaches the ground stays, the body they stand on (overpass hideOutlinesWithParts); a footway underpass entered by a canopy over its stairs, not a tunnel portal (osm-mesher buildCanopy); 127: no canopy on a carriageway or at a mapped building (the pavilion OSM has); 128: an outline is hidden by a part that comes down to its own base, not only to the ground (overpass reachesBase: the London Eye), no pylons on a power line mapped in a tunnel or underground (power-mesher isPowerLine), the parts of a building on one ground: its outline's, else their centre of mass (overpass shareStyleInParts, building-mesher standingOf); 129: no parapet where another bridge deck lies beside the edge (bridge-mesher SHARED_DECK: a viaduct's tracks and crossovers), no portal tube on the flat before a way the tunnel goes under (osm-mesher buildPortal), a fork branch mapped as several ways shifted onto the trunk along all of them (ribbon-shapes forkShift walkToFork), round a short refuge on the trunks' edges all along, square to the trunk at the fork, branches that would hide one another starting narrowed side by side (forkWidths); a deck's carriageway over its paths (osm-mesher DECK_OVER_PATH_M); 130: a fork branch's end cut square to the trunk, on the trunk's own end, the branches laid side by side by what they span across it (ribbon-shapes roadEnds, slant); 131: a zebra's stripes along the road's chord ZEBRA_LENGTH_M either side of the crossing, not its one nearest stretch; 132: round a short refuge a branch along the chord between the forks on the trunks' edges, its own line only past them by more than its width (the bulge OSM draws round a refuge flattened), its end's slant from that chord (ribbon-shapes branchDir); 133: a fork's trunk too short to widen gently from the road before it (TRUNK_SPLAY) at that road's width all along, the branches round a short refuge widening from fork to fork instead (ribbon-shapes widthsAlong, painted); 134: a road's end at a way carrying it on mitred onto that way as drawn (a fork's branch shifted), not OSM's bend there (ribbon-shapes roadEnds); 135: such a short trunk painted with the lanes that fit its width (painted); 136: a track's rails a band of their own over every ballast (osm-mesher RAIL_TOP_M, WORLD_FS railsAt), tracks one over another by their first points (cover tie, a deck's tieBreak bias); 137: a way continued at a node by one of another layer where none of its own is there (a bridge and its approach: ribbon-shapes meeting, sameRoadOn), a short way between narrower ones at their widths, a deck as wide as its road is drawn (osm-mesher halves); 138: a short passage mapped as a tunnel under ways and nothing more on the ground, those ways over it on bridges (underbridge.ts); 140: a bridge's deck straight from end to end, a bridge mapped as several ways one deck (surface-tin straightBridges, osm-mesher straightDecks chains: Westminster Bridge under the Thames no more); 141: the pieces of the drape on a face lit by the face's normal, a dropped shape a depth level of its own among those of its rank (osm-mesher normalOf, shapeRank: a lawn in two greens in squares); 142: bridges of one layer side by side one deck on one profile (surface-tin straightBridges BRIDGE_SIDE_M: Waterloo Bridge's pavements 5 m over its carriageways no more), straight to a band round a tile's edge the neighbour sees alike (BRIDGE_REACH_M), the gap between their decks decked over (bridge-mesher besideDeck); 143: a fork's branches in its plane until clear of each other, the one climbing to a bridge only then (road-levels FORK_*: Thameslink at Blackfriars Junction); 144: the lanes' arrows at the junctions, an overlay more among the cover's shapes (ground-cover buildArrows); 145: the far ring's thinned faces after the mesh's own (far-lod.ts: lodFirst, lodCount)
// 146: lower terrain under stadiums with a DEM rise and share their pad heights across seams.
// 148: cut approaches into vehicle tunnels, square their pavement ends, and place their retaining walls on the cut.
// 151: join parallel sidewalks to the carriageway deck, graded to the banks above the channel.
// 154: line road tunnel entrances into the terrain and use cuts only where natural cover is shallow.
// 155: narrow default residential streets and join branches that are too narrow for a fork.
// 156: fill and grade enclosed gaps between the arms of clustered junctions.
// 157: give trail bridges road-network heights and bring pedestrian landings down to their roads.
// 158: grade the beds and decks of the newly drawn urban railways.
// 159: use Mapterhorn with low relief scaled about the z12 tile mean.
// 160: pin the terrain across bridge ends wherever the deck meets a ground approach.
// 161: taper bridge deck clearance at raised approaches.
// 165: keep footbridge side links elevated and join stairs to the deck using projected stations.
// 166: retain the ground material under the rail mask and separate sleepers from ballast.
// 167: narrower rail ground strips independent of ballast faces.
// 169: grade shared rail cuts and pin the terrain to each track at rail bridge landings.
// 170: preserve separate rail grades at overlapping bridge landings.
// 171: preserve sustained relief in low-range DEM tiles.
// 172: keep canopy-scale relief damped on flat terrain.
// 175: compare fork lifts at matching stations on parallel bridge approaches.
// 176: share road bridge decks with trams and grade the connected track approaches.
// 177: join ranked one-way fork branches across the full carriageway.
// 178: continue one-way lane tapers through junctions on their mapped centre lines.
// 179: preserve mapped slip-road bends between independent forks.
// 180: keep fork paint metric and share the transverse cut of paired carriageways.
// 181: join curved slip roads using their tangent at the shared cut.
// 182: carry directional turn lanes onto their slip roads and align their paint and arrows.
// 184: store metric divider spacing independently of the asphalt at shared fork mouths.
// 185: grade trails that join footbridges with the rest of the approach network.
// 186: refresh baked area colours for the updated grass and meadow filters.
// 188: leave pedestrian clearance where a road or railway bridge crosses a ground path.
// 189: water surfaces follow their mapped banks and longitudinal profiles.
// 190: level recessed and adjoining building foundations.
// 191: sample sea-level DEM data on seams with missing ocean tiles.
// 192: fit building foundations from closer DEM samples where the ground resolution allows it.
// 193: render covered passages at road grade, with openings in the buildings above.
// 194: infer individual carriageway widths where a divided bridge repeats its full deck width.
// 195: share the vertical profile across divided carriageways on a mapped bridge deck.
// 196: tie elevated slip roads to the new profile at their forks.
// 197: render spoil heaps and landfills separately, and include tailings ponds and refugee sites.
// 198: give the Russky Bridge's navigation span its engineering profile.
// 199: preserve tulip beds as seasonal terrain covers.
// 200: cover unpaved mountain paths with winter snow and render glaciers and ski pistes.
// 201: render snow-covered mountain trails as compacted trodden snow so they stay visible.
// 202: join mapped bridge decks whose abutment nodes are shared across layer tags.
// 203: retain the track bed of a separately layered tramway on a shared slab.
// 204: correct roof level tags that include facade storeys.
// 207: drape ice roads over the existing surface for climate-dependent drawing.
// 208: mark paved parking in both terrain and draped area meshes for rain reflections.
// 209: keep tagged road and path surface materials in both terrain and OSM meshes.
// 210: keep road surfaces clear of sleepers, crossing panels and catenary masts.
// 211: carry side-road materials to the straight edge of the wider road at junctions.
// 213: cut river gorges between opposing mapped cliffs and keep their faces bare.
// 215: build thin timber decks, piers and open railings on wooden bridges.
// 216: brace timber piers, render railings as cutouts and orient deck boards across the way.
// 217: support mixed-material deck joints with the more durable support material.
// 218: share cross-sections between bridge shells and their wearing surfaces.
// 219: stop footbridge landings and their parapets at the carriageway edge.
// 220: align the river bank with the road bed at skew bridge landings.
// 221: keep promenade decks closed and leave side paths open at their landings.
// 222: orient paving to its way and store paving joints with the ground edges.
// 223: take tagged building and roof colours as tagged (building-mesher TONE_DOWN_TAGGED_COLOURS off).
// 224: a colour name as the shade it stands for on a wall or roof, a hex as tagged (building-mesher namedBuildingColour).
// 225: treat CGA and basic 16-colour hex/rgb codes as named building colours (building-mesher).
// 226: store smooth per-vertex DEM slope aspect for continuous snow boundaries.
// 227: index exact sea edges and wide sand-to-vegetation bands.
// 228: grade tunnel forks and align bridge decks, landings and canal banks.
// 229: pave the shared banks of mapped road and sidewalk decks.
// 230: align repeating surface patterns with roads and bridge decks.
// 231: apply tagged colours to highway surfaces.
// 234: outdoor pools in the water mesh and their walls in the ground edge index.
// 235: orient pool floor tiles along the longest outer wall.
// 236: keep hard ground covers sharp while blending soft shoulders.
// 237: share bridge profiles across layer tags and grade road and sidewalk landings at bank streets.
// 238: refresh terrain and vegetation colours in dry climate zones.
// 239: distinct airfield pavements and exposed rock on steep dry-summer slopes.
// 240: store downstream headings on river faces.
// 243: share shoals, channel widths, bank elevations and current transitions across water passes.
// 244: use one solved channel grade for the water ribbon and its polygon.
// 247: conforming water rows and interpolated bank and shelf distances.
// 248: vertex-only water proximity and packed bank material.
// 253: vertex distances on both banks, also for draped land and roads.
// 254: compute shelf distances directly from bank segments at each vertex.
// 255: persist dry ground transitions and baked water attributes only.
// 256: bake cover boundaries, paving joints and pool walls into welded vertices.
// 257: compress repeated vertex transition descriptors in the mesh cache.
// 258: sample offshore shoals and resolve dry ridges between banks.
// 259: align the relief and surface profiles at sloping pad crossings.
// 260: keep channel axis samples at tile cuts.
// 261: interleave smooth terrain normals with the snow aspect byte.
// 262: keep canal banks dry and align textured footbridge landings with their approaches.
// 263: use open metal railings on pedestrian bridges and their ramps.
// 264: carry boardwalk grades and rails down to their shared path landings.
// 265: add rows of cap tiles to the creases of tiled roofs.
// 266: leave nearly coplanar roof panels and their triangulation free of cap tiles.
// 267: carry road coordinates and width on unmarked asphalt.
// 268: use road coordinates on other hard surfaces and leave parking aisles untracked.
export const SCHEMA_VERSION = 268;
const DB_NAME = 'sim-unlimited';
const DB_VERSION = 4;
const STORE = 'meshes';
const META = 'meta';
const OSM_STORE = 'osm';
export const OSM_TTL_MS = 30 * 24 * 3600 * 1000;
export const MAX_ENTRIES = 4000;
/**
 * The meshes' budget: half the origin's storage quota (Chrome keeps IndexedDB values compressed on
 * disk, a mesh at about 40 % of its bytes), from MIN to MAX. A fixed gigabyte held 15 tiles of central
 * Moscow (an OSM mesh of 45–104 MB): the first ones were evicted while the view was still loading.
 */
export const CACHE_BYTES = { MIN: 1e9, MAX: 8e9, QUOTA_SHARE: 0.5 } as const;
export function cacheBudget(quota: number | undefined): number {
  return Math.max(CACHE_BYTES.MIN, Math.min(CACHE_BYTES.MAX, (quota ?? 0) * CACHE_BYTES.QUOTA_SHARE));
}
let budget: Promise<number> | undefined;
/** this origin's budget, asked once per thread */
function meshBudget(): Promise<number> {
  return (budget ??= Promise.resolve(globalThis.navigator?.storage?.estimate?.())
    .then((e) => cacheBudget(e?.quota))
    .catch(() => CACHE_BYTES.MIN));
}

export interface CachedMesh {
  key: string;
  ts: number;
  vertices: ArrayBuffer;
  ramps: ArrayBuffer;
  /**
   * Uint32 triangle lists into the welded vertices (weld.ts) of the mesh (terrain; OSM: the drape),
   * the buildings (b), the glass (g), the roads (r) and the water (w); absent or empty: the vertices
   * are a triangle list themselves (a mesh cached before)
   */
  index?: ArrayBuffer;
  bIndex?: ArrayBuffer;
  gIndex?: ArrayBuffer;
  rIndex?: ArrayBuffer;
  /** Intermediate surface indices into the same drape and road vertices. */
  surfaceLodVersion?: number;
  midIndex?: ArrayBuffer;
  rMidIndex?: ArrayBuffer;
  wIndex?: ArrayBuffer;
  /** OSM tiles: per vertex of the drape, the roads and the water its depth level (osm-mesher depthLevels), or empty */
  levels?: ArrayBuffer;
  rLevels?: ArrayBuffer;
  wLevels?: ArrayBuffer;
  /** terrain tiles: stitching to a coarser neighbour (TerrainMeshData.morph) */
  morph?: ArrayBuffer;
  /** Terrain and OSM drape: field-local metres, crop type and area index. */
  cropRows?: ArrayBuffer;
  cropEdges?: ArrayBuffer;
  transitions?: ArrayBuffer;
  roadTransitions?: ArrayBuffer;
  poolTransitions?: ArrayBuffer;
  dunes?: boolean;
  waterDistances?: ArrayBuffer;
  landDistances?: ArrayBuffer;
  roadDistances?: ArrayBuffer;
  /** One vegetation class per welded terrain or OSM ground vertex. */
  vegetation?: ArrayBuffer;
  /** Signed normalized smooth DEM slope aspect per welded ground, road, or tree instance. */
  slopeAspect?: ArrayBuffer;
  rSlopeAspect?: ArrayBuffer;
  treeSlopeAspect?: ArrayBuffer;
  /** Terrain tiles: the grass faces before the shadow run at the end of the index. */
  grassCount?: number;
  /** terrain tiles with a cover: vertices drawn near and far (TerrainMeshData.nearCount, farCount); absent: all */
  nearCount?: number;
  farCount?: number;
  /** terrain tiles with a cover: the far ring's thinned faces, a run of the index (TerrainMeshData.lodFirst, lodCount) */
  lodFirst?: number;
  lodCount?: number;
  /** Terrain tiles: the simplified shadow faces at the end of the index. */
  shadowCount?: number;
  trees?: ArrayBuffer;
  lights?: ArrayBuffer;
  /** OSM tiles: building mesh (vertices, ramps, facade window attributes) and far building silhouettes */
  bVertices?: ArrayBuffer;
  bRamps?: ArrayBuffer;
  bWindows?: ArrayBuffer;
  bTextures?: ArrayBuffer;
  bEaveShade?: ArrayBuffer;
  bWindowLight?: ArrayBuffer;
  /** the building vertices without the small parts (BuildingMeshData.coreVertexCount): the far LOD */
  bCore?: number;
  /** Number of runway and aerodrome pads affecting neighbouring terrain tiles. */
  runways?: number;
  /** OSM tiles: see-through faces (greenhouse glass), drawn blended */
  gVertices?: ArrayBuffer;
  gRamps?: ArrayBuffer;
  /** structure kinds of the building vertices (structure-kinds KindRuns pairs) */
  bKinds?: ArrayBuffer;
  silhouettes?: ArrayBuffer;
  /** OSM tiles, night: roof obstruction lights (near), building night dots (far), mast lines (far), mast beacons */
  roofLights?: ArrayBuffer;
  nightDots?: ArrayBuffer;
  mastLines?: ArrayBuffer;
  /** OSM tiles: the power supports as lines (a phone's simple props) */
  poleLines?: ArrayBuffer;
  beacons?: ArrayBuffer;
  bridgeBeacons?: ArrayBuffer;
  /** OSM tiles: road ribbons (near) and their far 1 px lines */
  rVertices?: ArrayBuffer;
  railGround?: ArrayBuffer;
  rRamps?: ArrayBuffer;
  /** per road vertex: the railway track's u, v (WORLD_VS aWinUV, aWinEdge) */
  rAttrs?: ArrayBuffer;
  /** OSM tiles: water areas and river ribbons */
  wVertices?: ArrayBuffer;
  wRamps?: ArrayBuffer;
  roadLines?: ArrayBuffer;
  /** OSM tiles: pitch markings (near 1 px lines) */
  pitchLines?: ArrayBuffer;
  /** OSM tiles: visible lamp points followed by illumination-only points. */
  lamps?: ArrayBuffer;
  /** OSM tiles: packed endpoints of power conductors, lift ropes and wall edges. */
  wires?: ArrayBuffer;
  /** OSM tiles: packed endpoints of overhead railway wires and droppers. */
  railWires?: ArrayBuffer;
  /** OSM tiles, night: lighthouses' flashes (lighthouse-mesher FLASH_STRIDE) */
  flashes?: ArrayBuffer;
  /** OSM tiles: traffic lights (traffic-signals SIGNAL_STRIDE) */
  signals?: ArrayBuffer;
  /** OSM tiles: road signs (road-signs SIGN_STRIDE) */
  signs?: ArrayBuffer;
  /** OSM tiles: cars on the roads (traffic.ts) */
  trafficWays?: ArrayBuffer;
  trafficCars?: ArrayBuffer;
}

type MeshBuffers = 'vertices' | 'ramps' | 'index' | 'bIndex' | 'gIndex' | 'rIndex' | 'midIndex' | 'rMidIndex' | 'wIndex' | 'levels' | 'rLevels' | 'wLevels' | 'morph' | 'trees' | 'lights' | 'bVertices' | 'bRamps' | 'bWindows' | 'bTextures' | 'bEaveShade' | 'bWindowLight' | 'bKinds' | 'gVertices' | 'gRamps' | 'silhouettes' | 'roofLights' | 'nightDots' | 'mastLines' | 'poleLines' | 'beacons' | 'bridgeBeacons' | 'rVertices' | 'railGround' | 'rRamps' | 'rAttrs' | 'wVertices' | 'wRamps' | 'roadLines' | 'pitchLines' | 'lamps' | 'wires' | 'railWires' | 'flashes' | 'signals' | 'signs' | 'trafficWays' | 'trafficCars';
export function meshBytes(m: Pick<CachedMesh, 'vertices' | 'ramps'> & Partial<Pick<CachedMesh, MeshBuffers | 'cropRows' | 'cropEdges' | 'transitions' | 'roadTransitions' | 'poolTransitions' | 'waterDistances' | 'landDistances' | 'roadDistances' | 'vegetation' | 'slopeAspect' | 'rSlopeAspect' | 'treeSlopeAspect'>>): number {
  return m.vertices.byteLength + m.ramps.byteLength +
    (m.midIndex?.byteLength ?? 0) + (m.rMidIndex?.byteLength ?? 0) + (m.railGround?.byteLength ?? 0) +
    (m.index?.byteLength ?? 0) + (m.bIndex?.byteLength ?? 0) + (m.gIndex?.byteLength ?? 0) + (m.rIndex?.byteLength ?? 0) + (m.wIndex?.byteLength ?? 0) + (m.levels?.byteLength ?? 0) + (m.rLevels?.byteLength ?? 0) + (m.wLevels?.byteLength ?? 0) +
    (m.morph?.byteLength ?? 0) + (m.cropRows?.byteLength ?? 0) + (m.cropEdges?.byteLength ?? 0) + (m.transitions?.byteLength ?? 0) + (m.roadTransitions?.byteLength ?? 0) + (m.poolTransitions?.byteLength ?? 0) + (m.waterDistances?.byteLength ?? 0) + (m.landDistances?.byteLength ?? 0) + (m.roadDistances?.byteLength ?? 0) + (m.vegetation?.byteLength ?? 0) + (m.slopeAspect?.byteLength ?? 0) + (m.rSlopeAspect?.byteLength ?? 0) + (m.treeSlopeAspect?.byteLength ?? 0) + (m.trees?.byteLength ?? 0) + (m.lights?.byteLength ?? 0) +
    (m.bVertices?.byteLength ?? 0) + (m.bRamps?.byteLength ?? 0) + (m.bWindows?.byteLength ?? 0) + (m.bTextures?.byteLength ?? 0) + (m.bEaveShade?.byteLength ?? 0) + (m.bKinds?.byteLength ?? 0) + (m.silhouettes?.byteLength ?? 0) +
    (m.bWindowLight?.byteLength ?? 0) +
    (m.roofLights?.byteLength ?? 0) + (m.nightDots?.byteLength ?? 0) + (m.mastLines?.byteLength ?? 0) + (m.poleLines?.byteLength ?? 0) + (m.beacons?.byteLength ?? 0) + (m.bridgeBeacons?.byteLength ?? 0) +
    (m.rVertices?.byteLength ?? 0) + (m.rRamps?.byteLength ?? 0) + (m.rAttrs?.byteLength ?? 0) + (m.roadLines?.byteLength ?? 0) + (m.pitchLines?.byteLength ?? 0) +
    (m.wVertices?.byteLength ?? 0) + (m.wRamps?.byteLength ?? 0) +
    (m.gVertices?.byteLength ?? 0) + (m.gRamps?.byteLength ?? 0) + (m.wires?.byteLength ?? 0) + (m.railWires?.byteLength ?? 0) + (m.flashes?.byteLength ?? 0) + (m.signals?.byteLength ?? 0) + (m.signs?.byteLength ?? 0) +
    (m.lamps?.byteLength ?? 0) + (m.trafficWays?.byteLength ?? 0) + (m.trafficCars?.byteLength ?? 0);
}

export interface CacheEntryMeta {
  key: string;
  ts: number;
  bytes: number;
}

/** Oldest-first eviction until both quotas hold. Pure for testability. */
export function pickEvictions(entries: CacheEntryMeta[], maxEntries: number, maxBytes: number): string[] {
  const sorted = [...entries].sort((a, b) => a.ts - b.ts);
  let count = sorted.length;
  let bytes = sorted.reduce((s, e) => s + e.bytes, 0);
  const evict: string[] = [];
  for (const e of sorted) {
    if (count <= maxEntries && bytes <= maxBytes) break;
    evict.push(e.key);
    count--;
    bytes -= e.bytes;
  }
  return evict;
}

let dbPromise: Promise<IDBDatabase> | undefined;

function openDB(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(META)) {
        db.createObjectStore(META, { keyPath: 'key' });
        // backfill metadata for meshes written by db version 1
        const t = req.transaction!;
        const meta = t.objectStore(META);
        t.objectStore(STORE).openCursor().onsuccess = (e) => {
          const cur = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cur) return;
          const m = cur.value as CachedMesh;
          meta.put({ key: m.key, ts: m.ts, bytes: meshBytes(m) });
          cur.continue();
        };
      }
      if (!db.objectStoreNames.contains(OSM_STORE)) db.createObjectStore(OSM_STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    // Quota checks can abort the commit after every individual request has succeeded.
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>, store = STORE): Promise<T> {
  const db = await openDB();
  const transaction = db.transaction(store, mode);
  const request = fn(transaction.objectStore(store));
  await committed(transaction);
  return request.result;
}

const transitionStreams = ['transitions', 'roadTransitions', 'poolTransitions'] as const;

/** Check for a paired terrain mesh without cloning its vertex buffers. */
export async function hasCachedMesh(key: string): Promise<boolean> {
  return tx('readonly', store => store.count(key)).then(count => count > 0, () => false);
}

export async function getCachedMesh(key: string): Promise<CachedMesh | undefined> {
  const hit = await tx<CachedMesh | undefined>('readonly', (s) => s.get(key)).catch(() => undefined);
  if (hit) {
    const meta: CacheEntryMeta = { key, ts: Date.now(), bytes: meshBytes(hit) };
    for (const field of transitionStreams) if (hit[field]) hit[field] = unpackTransitions(hit[field]);
    // bookkeeping must never fail the tile read
    void tx('readwrite', (s) => s.put(meta), META).catch(() => {});
  }
  return hit;
}

export async function putCachedMesh(mesh: CachedMesh): Promise<void> {
  mesh = { ...mesh };
  for (const field of transitionStreams) if (mesh[field]) mesh[field] = packTransitions(mesh[field]);
  const meta: CacheEntryMeta = {
    key: mesh.key,
    ts: mesh.ts,
    bytes: meshBytes(mesh),
  };
  const db = await openDB();
  const write = db.transaction([STORE, META], 'readwrite');
  write.objectStore(STORE).put(mesh);
  write.objectStore(META).put(meta);
  await committed(write);
  const all = await tx<CacheEntryMeta[]>('readonly', (s) => s.getAll(), META);
  const evict = pickEvictions(all, MAX_ENTRIES, await meshBudget());
  if (evict.length) {
    const cleanup = db.transaction([STORE, META], 'readwrite');
    for (const key of evict) {
      cleanup.objectStore(STORE).delete(key);
      cleanup.objectStore(META).delete(key);
    }
    await committed(cleanup);
  }
}

/** Drops cached meshes and their metadata together. With no filter, clears both mesh stores. */
export async function deleteCachedMeshes(match?: (key: string) => boolean): Promise<number> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORE, META], 'readwrite');
    const meshes = t.objectStore(STORE);
    const metadata = t.objectStore(META);
    let removed = 0;
    if (match) {
      const keys = meshes.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result) {
          if (!match(String(key))) continue;
          meshes.delete(key);
          metadata.delete(key);
          removed++;
        }
      };
    } else {
      const count = meshes.count();
      count.onsuccess = () => { removed = count.result; };
      meshes.clear();
      metadata.clear();
    }
    t.oncomplete = () => resolve(removed);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const MESH_TILE_PREFIXES = ['dem', 'osmmesh', 'osmmesh-pm', 'farosm'];

/** The tile of a cached terrain or OSM mesh, across sources and versions. */
export function cachedMeshTileKey(key: string): string | undefined {
  const [kind, z, x, y, version] = key.split('/', 5);
  return version && MESH_TILE_PREFIXES.includes(kind) ? `${z}/${x}/${y}` : undefined;
}

export interface CachedOsmRaw {
  key: string;
  ts: number;
  json: string;
  /** the build of the archives it was read from (our own tiles: setOsmRawStamp) */
  src?: string;
}

/** the raw OSM keys a source build stamps, and that build (our own tiles: osm-source) */
let rawStamp: { prefix: string; stamp: () => Promise<string | undefined> } | undefined;
/**
 * Raw tiles under `prefix` are of a build of their source (`stamp`: our archives, rebuilt by
 * tiles/build.sh): one cached from another build is stale, whatever its age
 */
export function setOsmRawStamp(prefix: string, stamp: () => Promise<string | undefined>): void {
  rawStamp = { prefix, stamp };
}
const stampOf = async (key: string): Promise<string | undefined> =>
  rawStamp && key.startsWith(rawStamp.prefix) ? rawStamp.stamp().catch(() => undefined) : undefined;

export async function getOsmRaw(key: string): Promise<CachedOsmRaw | undefined> {
  const hit = await tx<CachedOsmRaw | undefined>('readonly', (s) => s.get(key), OSM_STORE).catch(() => undefined);
  if (hit && Date.now() - hit.ts > OSM_TTL_MS) return undefined;
  if (hit) {
    const now = await stampOf(key);
    if (now !== undefined && hit.src !== now) return undefined;
  }
  return hit;
}

export async function putOsmRaw(entry: CachedOsmRaw): Promise<void> {
  const src = entry.src ?? (await stampOf(entry.key));
  await tx('readwrite', (s) => s.put(src === undefined ? entry : { ...entry, src }), OSM_STORE);
}

// Two four-word bands per vertex. One nibble per band marks presence,
// nonzero distance and changes to the previous active descriptor in that lane.
// Decode in the worker before transfer so uploads need no main-thread work.
export function packTransitions(buffer: ArrayBuffer): ArrayBuffer {
  const src = new Uint16Array(buffer);
  const count = buffer.byteLength / 16;
  const start = 2 + Math.ceil(count / 2);
  const packed = new Uint16Array(start + src.length);
  new Uint32Array(packed.buffer, 0, 1)[0] = count;
  const masks = new Uint8Array(packed.buffer, 4, count);
  const prev = new Uint16Array(8);
  let out = start;
  for (let i = 0; i < src.length; i += 4) {
    if (!src[i + 1]) continue;
    const lane = i & 4;
    let mask = 1;
    if (src[i]) {
      mask |= 2;
      packed[out++] = src[i];
    }
    if (src[i + 1] !== prev[lane + 1]) {
      mask |= 4;
      packed[out++] = prev[lane + 1] = src[i + 1];
    }
    if (src[i + 2] !== prev[lane + 2] || src[i + 3] !== prev[lane + 3]) {
      mask |= 8;
      packed[out++] = prev[lane + 2] = src[i + 2];
      packed[out++] = prev[lane + 3] = src[i + 3];
    }
    masks[i >> 3] |= mask << lane;
  }
  return packed.buffer.slice(0, out * 2);
}

export function unpackTransitions(buffer: ArrayBuffer): ArrayBuffer {
  const count = new Uint32Array(buffer, 0, 1)[0];
  const masks = new Uint8Array(buffer, 4, count);
  const packed = new Uint16Array(buffer);
  let at = 2 + Math.ceil(count / 2);
  const dst = new Uint16Array(count * 8);
  const prev = new Uint16Array(8);
  for (let i = 0; i < dst.length; i += 4) {
    const lane = i & 4;
    const mask = masks[i >> 3] >> lane;
    if (!(mask & 1)) continue;
    if (mask & 2) dst[i] = packed[at++];
    if (mask & 4) prev[lane + 1] = packed[at++];
    if (mask & 8) {
      prev[lane + 2] = packed[at++];
      prev[lane + 3] = packed[at++];
    }
    dst[i + 1] = prev[lane + 1];
    dst[i + 2] = prev[lane + 2];
    dst[i + 3] = prev[lane + 3];
  }
  return dst.buffer;
}
