import { bindGroundTransitions } from './ground-vertices';
import { bindWaterDistances } from './water-vertices';
import { VINE } from './landuse-mesher';
import { mat4, vec3, vec4 } from 'gl-matrix';
import { CITY_CORE_RADIUS_M, detail, FULL_DETAIL, treeFadeRadius } from './detail';
import { christmasTreeLamps, type LampSet } from './street-light';
import { FAR_LAMP_FREE_PATH_M, ICE_ROAD_RAMP, RAMP, rampIndex, SLOPE_ASPECT_ATTR } from '../engine/palette';
import { type UploadQueue, QueueEvictedError, RequestQueue, tileWorkerCount } from '../engine/queue';
import type { OsmDrawLayout } from './draw-cells';
import type { OsmRequest } from '../workers/osm.worker';
import { TileWorker } from './tile-worker';
import { osmSourceMode, type OsmTerrainSource } from './osm-source';
import type { GrassSurface, Mesh, Renderer } from '../engine/renderer';
import { bindIndex } from '../engine/indexed';
import { must } from '../engine/gl';
import { TreeBatch, type TreeRun } from '../engine/tree-batch';
import { TREE_TILE, treeTileLevels } from '../engine/tree-detail';
import { curvatureDrop, drawsOsmDetail, frustumPlanes, heightRange, slantTo, tilePriority, type CameraWorld } from './chunks';
import { GeometryBounds, POOL_DETAIL_M, type WaterBounds, waterBounds, WATER_REFLECTION_M } from './geometry-bounds';
import { useMediumSurface } from './surface-lod';
import { CROP_ROWS_ATTR, CROP_ROWS_SIZE } from './crop-rows';
import { uploadCropEdges } from './crop-edges';
import { LIGHTHOUSE_BEAM_RADIUS_M, LIGHTHOUSE_HALO_RADIUS_M } from '../engine/shaders';
import { GRASS_RANGE_M, VEGETATION_ATTR } from '../engine/grass';
import { frameYaw, latLonToEnu, tileCenter, tileSizeMeters, type LatLon, type Tile } from './geodesy';
import { GREENHOUSE, WINDOW_ATTR_FLOATS } from './building-mesher';
import type { OsmSoundMaps } from './sound-map';
import { buildingLod, uploadBuildingSilhouettes } from './building-silhouettes';
import { FLASH_STRIDE, LANTERN_SURFACE_M, LIGHTHOUSE, LIGHTHOUSE_BEAM_STRIDE, lighthouseBeams, litFlashes } from './lighthouse-mesher';
import { SIGN_DETAIL_M, SIGN_MAX_VERTICES, SIGN_REFRESH_M, SIGN_SHAPE, SIGN_STRIDE, signFaces } from './road-signs';
import { LENS_OUT, LENS_VERTICES, litLenses, MAX_LIT, signalAspects, SIGNAL_STRIDE } from './traffic-signals';
import { INSTANCE, LAMP_SHAPE, lampLenses, SIGNAL_SHAPE, TREE, TREE_GEOMETRY, TREE_MESHES, TREE_PROXY_MESHES, TREE_STRIDE, TREE_THIN, TREE_TYPES, TREE_VERTEX_FLOATS, treeKeep } from './props-mesher';
import { AIRFIELD_LIGHT_DETAIL_M, AIRFIELD_LIGHT_GEOMETRY, AIRFIELD_LIGHT_HEIGHT_M, AIRFIELD_LIGHT_RADIUS_M, AIRFIELD_LIGHT_TOP_M } from './aeroway-lights';
import { CAR_GEOMETRY, CAR_STRIDE, CAR_VERTEX_FLOATS, TRAFFIC_DETAIL_M, TRAFFIC_FAR_M } from './traffic';
import { TRAFFIC_HZ } from './traffic-flow';
import { type CarBatch, TrafficScene, TrafficTile } from './traffic-scene';
import { NEUTRAL_GRADE, type ColourGrade } from './landsat-process';
import { ALL_STRUCTURES, shownRanges, STRUCTURE, structureBatches } from './structure-kinds';
import { TURBINE_TOWER } from './wind-turbine';
import type { TurbineCollider, TurbineTile } from '../flight/turbine-collision';

/** pitch markings toward the eye: metres, plus per metre of distance (renderer.drawLights pull) */
const PITCH_LINE_PULL = [0.05, 0.0004] as const;

/** Skip small fixtures when the shadow map cannot resolve them. */
const SHADOW_PROP_TEXEL_M = 1.5;
/** an instanced prop stands at most this high over its foot, m, or 1.4 of its scale (a tree its height, a yacht its length: the mast 1.35 of it) */
const PROP_TOP_M = 40;

/** Slant range of full buildings and road ribbons before switching to silhouettes and lines. */
export const HOUSE_RADIUS_M = FULL_DETAIL.houseRadiusM;
/** the drape (areas and covers on the terrain's faces) is drawn within this slant of the eye, m (draw) */
export const DRAPE_RADIUS_M = FULL_DETAIL.drapeRadiusM;
/**
 * Building LOD: a tile whose nearest buildings are farther than this (slant, m) draws them without
 * their small parts (parapets, roof plant, doors, masts: building-mesher coreVertexCount), each a
 * pixel or two from here on.
 */
export const BUILDING_DETAIL_M = FULL_DETAIL.buildingDetailM;
/**
 * Prop LOD: wall air conditioners (0.8 m) and lamp posts (0.24 m thick) on a tile whose nearest
 * point is farther than this (slant, m) are not drawn: under a pixel from there on.
 */
/** a lighthouse's flash drawn this much larger than a beacon */
const FLASH_SIZE = 2;
const PROP_DETAIL_M: Partial<Record<number, number>> ={ [INSTANCE.AC]: 1000, [INSTANCE.LAMP]: 1500, [INSTANCE.SIGNAL]: 1000 };
const UNLOAD_DELAY_MS = 15000;
const RETRY_DELAY_MS = 5000;
const PROP_BOUNDS = TREE_MESHES.map(({ first, count }) => {
  let radius = 0, below = 0, above = 0;
  for (let i = first * TREE_VERTEX_FLOATS; i < (first + count) * TREE_VERTEX_FLOATS; i += TREE_VERTEX_FLOATS) {
    radius = Math.max(radius, Math.hypot(TREE_GEOMETRY[i], TREE_GEOMETRY[i + 2]));
    below = Math.max(below, -TREE_GEOMETRY[i + 1]);
    above = Math.max(above, TREE_GEOMETRY[i + 1]);
  }
  return { radius, below, above };
});

interface PropSet {
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  count: number;
}

/** the instances of one tree type: their VAO and the type's slice of TREE_GEOMETRY */
interface TreeSet extends PropSet {
  detail?: TreeRun;
  thin: boolean;
  /** the instance type (props-mesher: tree types, then INSTANCE) */
  type: number;
  first: number;
  vertexCount: number;
}

/** a world mesh rewritten while drawn: its vertex (pos + normal) and face colour buffers */
interface LensSet {
  mesh: Mesh;
  vertices: WebGLBuffer;
  ramps: WebGLBuffer;
}

interface SurfaceMesh extends Mesh {
  hasGroundCovers?: boolean;
  medium?: Mesh;
}

interface OsmChunk {
  tile: Tile;
  key: string;
  status: 'pending' | 'ready' | 'error';
  terrainSource?: OsmTerrainSource;
  /** drape: areas, roads, points */
  mesh?: SurfaceMesh;
  /** road ribbons (near) and their far 1 px lines */
  rmesh?: SurfaceMesh;
  sleepers?: SurfaceMesh;
  rails?: SurfaceMesh;
  apronPaint?: SurfaceMesh;
  railGround?: Mesh;
  mediumSurfaces?: boolean;
  /** water areas and river ribbons: drawn after every drape */
  wmesh?: Mesh;
  waterBounds?: WaterBounds;
  poolBounds?: GeometryBounds;
  roadLines?: PropSet;
  /** pitch markings (near) */
  pitchLines?: PropSet;
  /** night: lamp heads near, and far the street-lit roads' dotted line */
  lamps?: PropSet;
  /** All street lighting points, including covered lamps (street-light.ts). */
  lampData?: Float32Array;
  christmasLamps?: Float32Array;
  /** night, near: the street lamps' lit lenses (props-mesher lampLenses), self-lit faces */
  lampLenses?: Mesh;
  cars?: TrafficTile;
  sound?: OsmSoundMaps;
  /** buildings, and their far silhouettes */
  bmesh?: Mesh;
  /** the same buildings without their small parts (the same VAO, its first vertices): the far LOD */
  bcore?: Mesh;
  /** greenhouse glass: drawn blended with the sun's glints after everything else of the near tiles */
  gmesh?: Mesh;
  /** the structure kind of each building vertex (structure-kinds KindRuns pairs) */
  bKinds?: Uint32Array;
  /** bmesh and bcore cut to the shown structure kinds, for the mask they were cut for */
  bParts?: { mask: number; range: number; near: Mesh[]; far: Mesh[] };
  rocks?: Mesh[];
  silhouettes?: PropSet;
  /** one set per tree type present */
  trees?: TreeSet[];
  /** Aerodrome lights share their positions between the point and instanced fixture passes. */
  lights?: PropSet & { fixtureVao: WebGLVertexArrayObject; bounds: GeometryBounds };
  /** night: roof obstruction lights (near; the lit windows are on the walls), building lights (far), mast beacons (any distance) */
  roofLights?: PropSet;
  nightDots?: PropSet;
  beacons?: PropSet;
  bridgeBeacons?: PropSet;
  /** masts beyond the building radius: vertical GL lines */
  mastLines?: PropSet;
  /** the power supports, and the lamp posts and traffic lights, as GL lines (detail.ts simpleProps) */
  poleLines?: PropSet;
  propLines?: PropSet;
  /** Power line conductors and other cable or wall segments. */
  wires?: PropSet;
  railWires?: PropSet;
  /** night: the lighthouses' lights (lighthouse-mesher FLASH_STRIDE), and the points of those lit now, written each frame */
  flashData?: Float32Array;
  flashes?: PropSet;
  /**
   * the traffic lights (traffic-signals SIGNAL_STRIDE), the lenses lit of each as last written, and
   * the lit lenses' faces: rewritten when any light changes
   */
  signalData?: Float32Array;
  signalLit?: Uint8Array;
  lenses?: LensSet;
  /**
   * the road signs (road-signs SIGN_STRIDE), the faces of those near the camera, and where the
   * camera was (the tile's frame) when they were last picked
   */
  signData?: Float32Array;
  signs?: LensSet;
  signCam?: [number, number, number];
  buffers: WebGLBuffer[];
  vaos: WebGLVertexArrayObject[];
  /** xyz: tile centre in the world; w: yaw of the tile frame (see frameYaw) */
  offset: vec4;
  centerEnu: vec3;
  radius: number;
  bounds?: GeometryBounds;
  /** the lowest foot and the highest top of its buildings, trees and props, m (the tile's frame); none: nothing casts a shadow */
  yMin?: number;
  yMax?: number;
  lastUsed: number;
  lastAttempt: number;
}

interface MeshPayload {
  terrainSource?: OsmTerrainSource;
  sound?: OsmSoundMaps;
  layout?: OsmDrawLayout;
  vertices: ArrayBuffer;
  ramps: ArrayBuffer;
  vegetation?: ArrayBuffer;
  slopeAspect?: ArrayBuffer;
  rSlopeAspect?: ArrayBuffer;
  cropRows?: ArrayBuffer;
  cropEdges?: ArrayBuffer;
  /** triangle lists into the welded vertices (weld.ts) of the drape, buildings, glass, roads, water; empty: the vertices are the list */
  index: ArrayBuffer;
  bIndex: ArrayBuffer;
  gIndex: ArrayBuffer;
  rIndex: ArrayBuffer;
  midIndex: ArrayBuffer;
  rMidIndex: ArrayBuffer;
  wIndex: ArrayBuffer;
  /** per vertex of the drape, the roads and the water: its depth level (WORLD_VS aDepthLevel), or empty */
  levels: ArrayBuffer;
  rLevels: ArrayBuffer;
  wLevels: ArrayBuffer;
  bVertices: ArrayBuffer;
  bRamps: ArrayBuffer;
  bWindows: ArrayBuffer;
  bTextures: ArrayBuffer;
  bEaveShade: ArrayBuffer;
  bWindowLight: ArrayBuffer;
  bCore: number;
  gVertices: ArrayBuffer;
  gRamps: ArrayBuffer;
  bKinds: ArrayBuffer;
  silhouettes: ArrayBuffer;
  trees: ArrayBuffer;
  treeSlopeAspect?: ArrayBuffer;
  lights: ArrayBuffer;
  roofLights: ArrayBuffer;
  nightDots: ArrayBuffer;
  beacons: ArrayBuffer;
  bridgeBeacons: ArrayBuffer;
  mastLines: ArrayBuffer;
  poleLines: ArrayBuffer;
  wires: ArrayBuffer;
  railWires: ArrayBuffer;
  flashes: ArrayBuffer;
  signals: ArrayBuffer;
  signs: ArrayBuffer;
  rVertices: ArrayBuffer;
  railGround: ArrayBuffer;
  rRamps: ArrayBuffer;
  rAttrs: ArrayBuffer;
  transitions?: ArrayBuffer;
  roadTransitions?: ArrayBuffer;
  poolTransitions?: ArrayBuffer;
  waterDistances?: ArrayBuffer;
  landDistances?: ArrayBuffer;
  roadDistances?: ArrayBuffer;
  wVertices: ArrayBuffer;
  wRamps: ArrayBuffer;
  roadLines: ArrayBuffer;
  pitchLines: ArrayBuffer;
  lamps: ArrayBuffer;
  trafficWays: ArrayBuffer;
  trafficCars: ArrayBuffer;
  runways: number;
  coast: boolean;
  roads: boolean;
}

/** far building lights at night: one device pixel (pointSize is 3 device pixels) */
/** street lamp heads, near and far alike (far they are the street-lit roads' dotted line) */
export function lampSize(pointSize: number): number {
  return Math.max(2, pointSize * 0.67);
}

/** what of a tile's OSM is drawn (relief inspector); the buildings and structures by kind: OsmManager.structures */
export interface OsmLayers {
  /** the drape: areas, ground covers, points */
  areas: boolean;
  water: boolean;
  /** road and railway ribbons, their far lines, pitch markings */
  roads: boolean;
  trees: boolean;
  /** wall air conditioners and lamp posts */
  props: boolean;
  /** night lights: street lamps, windows' far dots, roof and mast beacons, point lights */
  lights: boolean;
}

export const ALL_OSM_LAYERS: Readonly<OsmLayers> = { areas: true, water: true, roads: true, trees: true, props: true, lights: true };

export function farLightSize(pointSize: number): number {
  return Math.max(1, Math.round(pointSize / 3));
}

/**
 * OSM of the detailed z14 tiles (Q32, M2). The terrain manager decides which tiles are detailed
 * and shows one only when its OSM here is ready; this draws the OSM of exactly the shown ones.
 */
/**
 * How many of a tile's instances of one type to draw: of the trees the first share kept at the
 * tile's nearest point to the eye (props-mesher TREE_THIN: no tree of the tile is kept past it, the
 * shader thins the rest by each one's own distance); every other prop.
 */
function thinned(t: TreeSet, c: { centerEnu: vec3; radius: number }, camPos: vec3): number {
  if (!t.thin) return t.count;
  const near = Math.hypot(camPos[0] - c.centerEnu[0], camPos[2] - c.centerEnu[2]) - c.radius * 0.71;
  return Math.ceil(t.count * detail.treeShare * treeKeep(near));
}

/** the run a tree set is thinned over (renderer.drawTrees thinCount): only the profile's share of it (detail.ts) */
function thinRun(t: TreeSet): number {
  return t.thin ? t.count * detail.treeShare : 0;
}

/** Use the full tile elevation interval so forested slopes get the same LOD in both passes. */
function treeLevels(c: OsmChunk, eye: vec3, horizontal: number): number {
  const y = eye[1] - c.offset[1], lo = c.yMin ?? -Infinity, hi = c.yMax ?? Infinity;
  const radius = c.radius * 0.71;
  const near = Math.hypot(Math.max(0, horizontal - radius), Math.max(0, lo - y, y - hi));
  const far = Math.hypot(horizontal + radius, Math.max(y - lo, hi - y));
  return treeTileLevels(near - 0.1, far + 0.1, detail.treeDetailScale);
}

/** lamp posts and traffic lights drawn as lines (detail.ts simpleProps): the masts' grey */
const PROP_LINE_INDEX = rampIndex(RAMP.HULL_LIGHT, 8);
const LAMP_TILT = (LAMP_SHAPE.TILT_DEG * Math.PI) / 180;

/**
 * The lamp posts and the traffic lights among a tile's instances (props-mesher pushInstance) as GL
 * line pairs: a lamp's pole and its raised arm, a signal's post up to its head's top.
 */
export function propLines(inst: Float32Array): ArrayBuffer {
  const out: number[] = [];
  for (let i = 0; i + TREE_STRIDE <= inst.length; i += TREE_STRIDE) {
    const type = inst[i + 5];
    if (type !== INSTANCE.LAMP && type !== INSTANCE.SIGNAL) continue;
    const x = inst[i], y = inst[i + 1], z = inst[i + 2], yaw = inst[i + 7];
    const c = PROP_LINE_INDEX;
    if (type === INSTANCE.SIGNAL) {
      out.push(x, y, z, c, x, y + SIGNAL_SHAPE.HEAD_TOP * inst[i + 3], z, c);
      continue;
    }
    const top = y + LAMP_SHAPE.HEIGHT;
    // the mesh's +x turns towards (cos yaw, sin yaw) (TREE_VS): the arm reaches out that way, raised
    const reach = LAMP_SHAPE.ARM * Math.cos(LAMP_TILT);
    out.push(x, y, z, c, x, top, z, c);
    out.push(x, top, z, c, x + Math.cos(yaw) * reach, top + LAMP_SHAPE.ARM * Math.sin(LAMP_TILT), z + Math.sin(yaw) * reach, c);
  }
  return new Float32Array(out).buffer;
}

export class OsmManager {
  readonly chunks = new Map<string, OsmChunk>();
  readonly turbineTiles = new Map<string, TurbineTile>();
  renderList: OsmChunk[] = [];

  /** Use the densest nearby building core, independent of camera yaw and draw LOD. */
  nearbyBuildingIndices(eye: vec3): number {
    let peak = 0;
    for (const c of this.chunks.values()) {
      if (!c.bcore || c.bcore.vertexCount <= peak) continue;
      const dx = Math.max(0, Math.abs(eye[0] - c.offset[0]) - c.radius * 0.5);
      const dz = Math.max(0, Math.abs(eye[2] - c.offset[2]) - c.radius * 0.5);
      if (dx * dx + dz * dz + eye[1] * eye[1] < 1250 ** 2) peak = c.bcore.vertexCount;
    }
    return peak;
  }

  /** the lamps of the tiles shown, for the street light map (street-light.ts) */
  lampSets(): LampSet[] {
    const out: LampSet[] = [];
    for (const c of this.shownList) {
      if (c.lampData) out.push({ offset: c.offset, lamps: c.lampData });
      if (this.layers.trees && c.christmasLamps) out.push({ offset: c.offset, lamps: c.christmasLamps });
    }
    return out;
  }
  /** every tile shown this frame, in view or not: the shadow casters */
  private shownList: OsmChunk[] = [];
  /** fired once per tile when its mesh first becomes ready (Q40 rebuild trigger) */
  /** a tile's OSM arrived: `runways` and `coast` reshape its terrain, which then needs a rebuild */
  onTileReady?: (tile: Tile, runways: number, coast: boolean, roads: boolean) => void;
  /** Landsat colour correction for tiles built from now on (relief inspector; invalidate() to rebuild) */
  grade: ColourGrade = NEUTRAL_GRADE;
  /** Keep editable area colours for the editor's shader. */
  liveAreaColours = false;
  grassEnabled = false;
  /** Density of scattered trees in woods, forests and parks. */
  private treeDensity = 1;
  private treeRange = 0;
  /** Multiplier for the simulated demand on each road. */
  trafficDensity = 1;
  /** the layers drawn (relief inspector); the game draws them all */
  layers: OsmLayers = { ...ALL_OSM_LAYERS };
  /** the structure kinds drawn, a bit per kind (structure-kinds STRUCTURE); the game draws them all */
  structures = ALL_STRUCTURES;
  /** the sim clock, epoch seconds, and the local mean solar hour (palette solarHour): the traffic lights' cycle */
  simSeconds = 0;
  localHour = 12;
  private readyFired = new Set<string>();
  private origin: LatLon;
  /** one tile in flight per worker */
  private queue: RequestQueue;
  private workers: TileWorker<OsmRequest, Partial<MeshPayload>>[] = [];
  private vp = mat4.create();
  private planes: Float32Array[] = [];
  private treeGeometry: WebGLBuffer;
  private readonly treeBatch = new TreeBatch();
  private airfieldLightGeometry?: WebGLBuffer;
  private traffic = new TrafficScene();
  private trafficTiles: TrafficTile[] = [];
  private trafficRebased = false;
  private nearCars: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer };
  private farCars: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer };

  /** by the cores with our own tiles; 2 against a public API (Overpass, the OSM API: their rate limits) */
  constructor(private gl: WebGL2RenderingContext, origin: LatLon, workerCount = osmSourceMode() === 'pmtiles' ? tileWorkerCount() : 2) {
    this.origin = origin;
    this.queue = new RequestQueue(workerCount);
    const carGeometry = must(gl.createBuffer(), 'car geometry');
    gl.bindBuffer(gl.ARRAY_BUFFER, carGeometry);
    gl.bufferData(gl.ARRAY_BUFFER, CAR_GEOMETRY, gl.STATIC_DRAW);
    this.nearCars = this.carInstances(carGeometry);
    this.farCars = this.carInstances(carGeometry);
    this.treeGeometry = must(gl.createBuffer(), 'tree geometry');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeGeometry);
    gl.bufferData(gl.ARRAY_BUFFER, TREE_GEOMETRY, gl.STATIC_DRAW);
    for (let i = 0; i < workerCount; i++) {
      this.workers.push(new TileWorker(() => new Worker(new URL('../workers/osm.worker.ts', import.meta.url), { type: 'module' })));
    }
  }

  set uploads(queue: UploadQueue) {
    this.queue.uploads = queue;
  }

  get stats(): { chunks: number; pending: number; drawCalls: number; errors: number } {
    let pending = 0;
    let errors = 0;
    let draws = 0;
    for (const c of this.chunks.values()) {
      if (c.status === 'pending') pending++;
      if (c.status === 'error') errors++;
    }
    for (const c of this.renderList) {
      draws += (c.mesh ? 1 : 0) + (c.rmesh || c.roadLines ? 1 : 0) + (c.lamps ? 1 : 0) + (c.bmesh || c.silhouettes ? 1 : 0) + (c.trees?.length ?? 0) + (c.lights ? 1 : 0) +
        (c.roofLights || c.nightDots ? 1 : 0) + (c.beacons ? 1 : 0) + (c.bridgeBeacons ? 1 : 0) + (c.mastLines ? 1 : 0) + (c.wires ? 1 : 0) + (c.sleepers ? 1 : 0) + (c.rails ? 1 : 0) +
        (c.apronPaint ? 1 : 0) + (c.railWires ? 1 : 0) + (detail.simpleProps ? (c.poleLines ? 1 : 0) + (c.propLines ? 1 : 0) : 0);
    }
    return { chunks: this.chunks.size, pending, drawCalls: draws, errors };
  }

  /** the OSM of tile `key` (z/x/y) is loaded and uploaded */
  ready(key: string): boolean {
    return this.chunks.get(key)?.status === 'ready';
  }

  terrainSource(key: string): OsmTerrainSource | undefined {
    return this.chunks.get(key)?.terrainSource;
  }

  private refreshOffset(c: OsmChunk): void {
    const center = tileCenter(c.tile);
    const [e, n] = latLonToEnu(this.origin, center.lat, center.lon, 0);
    vec3.set(c.centerEnu, e, 0, -n);
    vec4.set(c.offset, e, 0, -n, frameYaw(this.origin, center));
  }

  /** `tiles`: the detailed tiles the terrain wants; `shown`: those it draws this frame */
  update(cam: CameraWorld, view: mat4, proj: mat4, now: number, origin: LatLon, tiles: Tile[], shown: Set<string>, pointSize: number, eye = cam.pos): void {
    this.treeRange = treeFadeRadius(detail, cam.alt);
    if (origin !== this.origin) {
      this.origin = origin;
      this.trafficRebased = true;
      for (const c of this.chunks.values()) this.refreshOffset(c);
    }
    mat4.multiply(this.vp, proj, view);
    // The roof dot may be shifted upwards by its stack height in framebuffer pixels.
    this.planes = frustumPlanes(this.vp, 2 * farLightSize(pointSize) / Math.max(1, this.gl.drawingBufferHeight));
    const orthographic = proj[15] === 1;

    this.queue.updateTileBudget(tiles.length, (key) => tilePriority(this.chunks.get(key)!.centerEnu, cam.pos));
    const needed = new Set<string>();
    this.queue.submitBatch(() => {
      for (const tile of tiles) {
        const key = `${tile.z}/${tile.x}/${tile.y}`;
        needed.add(key);
        let chunk = this.chunks.get(key);
        if (!chunk) {
          chunk = {
            tile, key,
            status: 'pending',
            buffers: [],
            vaos: [],
            offset: vec4.create(),
            centerEnu: vec3.create(),
            radius: tileSizeMeters(tile),
            lastUsed: now,
            lastAttempt: now,
          };
          this.refreshOffset(chunk);
          this.chunks.set(key, chunk);
          this.request(chunk, cam);
        } else if (chunk.status === 'error' && now - chunk.lastAttempt > RETRY_DELAY_MS) {
          chunk.status = 'pending';
          chunk.lastAttempt = now;
          this.request(chunk, cam);
        }
        chunk.lastUsed = now;
      }
    });

    this.renderList = [];
    this.shownList = [];
    for (const key of shown) {
      const c = this.chunks.get(key);
      if (!c || c.status !== 'ready') continue;
      c.lastUsed = now;
      this.shownList.push(c);
      const pull = orthographic && c.pitchLines ? PITCH_LINE_PULL : undefined;
      if (c.bounds?.intersects(this.planes, c.offset, eye, pull)) this.renderList.push(c);
    }

    for (const [key, c] of this.chunks) {
      if (!needed.has(key) && !shown.has(key) && now - c.lastUsed > UNLOAD_DELAY_MS) {
        this.queue.cancel(key);
        this.dispose(c);
        this.chunks.delete(key);
      }
    }
  }

  private request(chunk: OsmChunk, cam: CameraWorld): void {
    void this.queue
      .submit(chunk.key, tilePriority(chunk.centerEnu, cam.pos), () => this.buildInWorker(chunk), (data) => this.upload(chunk, data))
      .catch((err: unknown) => {
        if (this.chunks.get(chunk.key) !== chunk) return;
        if (err instanceof QueueEvictedError) {
          this.chunks.delete(chunk.key);
          return;
        }
        chunk.status = 'error';
        chunk.lastAttempt = performance.now();
      });
  }

  private async buildInWorker(chunk: OsmChunk): Promise<MeshPayload> {
    // The queue admits one request per worker. A dense tile can outlive several neighbours.
    const slot = this.workers.find((w) => w.pendingCount === 0)!;
    const msg = await slot.request({ type: 'osm', drawLayout: true, tile: chunk.tile, detail: 'full', grade: this.grade, liveAreaColours: this.liveAreaColours, treeDensity: this.treeDensity });
    const buf = (b?: ArrayBuffer) => b ?? new ArrayBuffer(0);
    return {
      sound: msg.sound, layout: msg.layout, vertices: buf(msg.vertices), ramps: buf(msg.ramps), vegetation: msg.vegetation, slopeAspect: msg.slopeAspect, rSlopeAspect: msg.rSlopeAspect, cropRows: msg.cropRows, cropEdges: msg.cropEdges,
      index: buf(msg.index), bIndex: buf(msg.bIndex), gIndex: buf(msg.gIndex), rIndex: buf(msg.rIndex), wIndex: buf(msg.wIndex),
      midIndex: buf(msg.midIndex), rMidIndex: buf(msg.rMidIndex),
      levels: buf(msg.levels), rLevels: buf(msg.rLevels), wLevels: buf(msg.wLevels),
      bVertices: buf(msg.bVertices), bRamps: buf(msg.bRamps), bWindows: buf(msg.bWindows), bTextures: buf(msg.bTextures), bEaveShade: buf(msg.bEaveShade),
      bWindowLight: buf(msg.bWindowLight),
      bCore: msg.bCore ?? (buf(msg.bIndex).byteLength || buf(msg.bRamps).byteLength) / 4, bKinds: buf(msg.bKinds), silhouettes: buf(msg.silhouettes),
      gVertices: buf(msg.gVertices), gRamps: buf(msg.gRamps),
      trees: buf(msg.trees), treeSlopeAspect: msg.treeSlopeAspect, lights: buf(msg.lights),
      roofLights: buf(msg.roofLights), nightDots: buf(msg.nightDots),
      bridgeBeacons: buf(msg.bridgeBeacons),
      beacons: buf(msg.beacons), mastLines: buf(msg.mastLines), poleLines: buf(msg.poleLines), wires: buf(msg.wires), railWires: buf(msg.railWires), flashes: buf(msg.flashes), signals: buf(msg.signals), signs: buf(msg.signs),
      rVertices: buf(msg.rVertices), rRamps: buf(msg.rRamps), rAttrs: buf(msg.rAttrs), roadLines: buf(msg.roadLines), pitchLines: buf(msg.pitchLines),
      railGround: buf(msg.railGround),
      transitions: msg.transitions, roadTransitions: msg.roadTransitions, poolTransitions: msg.poolTransitions,
      landDistances: msg.landDistances, roadDistances: msg.roadDistances,
      waterDistances: msg.waterDistances, wVertices: buf(msg.wVertices), wRamps: buf(msg.wRamps),
      lamps: buf(msg.lamps), trafficWays: buf(msg.trafficWays), trafficCars: buf(msg.trafficCars),
      terrainSource: msg.terrainSource, runways: msg.runways ?? 0, coast: msg.coast ?? false, roads: msg.roads ?? false,
    };
  }

  /**
   * interleaved pos+normal (stride 24) with Uint32 face colours, as the world shader expects; for
   * buildings also the facade and texture attributes (WORLD_VS aWinUV, aWinEdge, aSurfaceTexture), for the ribbons on the
   * ground's own faces their depth levels (WORLD_VS aDepthLevel; without them the shader reads 0)
   */
  private worldMesh(chunk: OsmChunk, vertices: ArrayBuffer, ramps?: ArrayBuffer, windows?: ArrayBuffer, levels?: ArrayBuffer, index?: ArrayBuffer, midIndex?: ArrayBuffer, textures?: ArrayBuffer, eaveShade?: ArrayBuffer, windowLight?: ArrayBuffer, cropRows?: ArrayBuffer, vegetation?: ArrayBuffer, slopeAspect?: ArrayBuffer, distances?: ArrayBuffer, transitions?: ArrayBuffer): SurfaceMesh | undefined {
    if (!vertices.byteLength || ramps?.byteLength === 0) return undefined;
    const vertexCount = vertices.byteLength / 24;
    chunk.bounds?.includeVertices(vertices, 6);
    const gl = this.gl;
    const vao = must(gl.createVertexArray(), 'osm VAO');
    gl.bindVertexArray(vao);
    const vb = must(gl.createBuffer(), 'osm vertices');
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    chunk.buffers.push(vb);
    if (ramps) {
      const rb = must(gl.createBuffer(), 'osm ramps');
      gl.bindBuffer(gl.ARRAY_BUFFER, rb);
      gl.bufferData(gl.ARRAY_BUFFER, ramps, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, 4, 0); // Uint32 face colours (palette.ts)
      chunk.buffers.push(rb);
    }
    if (windows && windows.byteLength / (WINDOW_ATTR_FLOATS * 4) === vertexCount) {
      const wb = must(gl.createBuffer(), 'osm windows');
      gl.bindBuffer(gl.ARRAY_BUFFER, wb);
      gl.bufferData(gl.ARRAY_BUFFER, windows, gl.STATIC_DRAW);
      const stride = WINDOW_ATTR_FLOATS * 4;
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 3, gl.FLOAT, false, stride, 8);
      chunk.buffers.push(wb);
    }
    for (const [location, data, label, stride] of [
      [6, levels, 'depth levels', 4], [7, textures, 'surface textures', 4], [8, eaveShade, 'eave shade', 4],
      [VEGETATION_ATTR, vegetation, 'ground vegetation', 1],
      [SLOPE_ASPECT_ATTR, slopeAspect, 'slope aspect', 1],
      [9, windowLight, 'window spill', 4], [CROP_ROWS_ATTR, cropRows, 'crop rows', CROP_ROWS_SIZE * 4],
    ] as const) {
      if (data?.byteLength !== vertexCount * stride) continue;
      const buffer = must(gl.createBuffer(), `osm ${label}`);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(location);
      if (location === VEGETATION_ATTR) gl.vertexAttribPointer(location, 1, gl.UNSIGNED_BYTE, false, 1, 0);
      else if (location === SLOPE_ASPECT_ATTR) gl.vertexAttribPointer(location, 1, gl.BYTE, true, 1, 0);
      else if (location === 9) gl.vertexAttribPointer(location, 2, gl.UNSIGNED_SHORT, true, 4, 0);
      else gl.vertexAttribPointer(location, stride / 4, gl.FLOAT, false, stride, 0);
      chunk.buffers.push(buffer);
    }
    // a welded mesh: drawn by its index (the counts of its ranges are the index's), its element buffer the VAO's
    const count = index?.byteLength ? index.byteLength / 4 : vertexCount;
    if (transitions) chunk.buffers.push(bindGroundTransitions(gl, transitions));
    if (distances) chunk.buffers.push(bindWaterDistances(gl, distances));
    let medium: Mesh | undefined;
    if (index?.byteLength && midIndex?.byteLength) {
      const combined = new Uint32Array(count + midIndex.byteLength / 4);
      combined.set(new Uint32Array(index));
      combined.set(new Uint32Array(midIndex), count);
      index = combined.buffer;
      medium = { vao, first: count, vertexCount: midIndex.byteLength / 4 };
    }
    const ib = bindIndex(gl, vao, index);
    if (ib) chunk.buffers.push(ib);
    gl.bindVertexArray(null);
    chunk.vaos.push(vao);
    return { vao, vertexCount: count, medium, hasGroundCovers: !!levels?.byteLength };
  }

  private uploadRoadSurfaces(chunk: OsmChunk, data: MeshPayload): void {
    const mesh = this.worldMesh(chunk, data.rVertices, data.rRamps, data.rAttrs, data.rLevels, data.rIndex, data.rMidIndex, undefined, undefined, undefined, undefined, undefined, data.rSlopeAspect, data.roadDistances, data.roadTransitions);
    if (!mesh) return;
    if (!data.layout) { chunk.rmesh = mesh; return; }
    const { roads, midRoads } = data.layout;
    const range = (pass: number): SurfaceMesh | undefined => {
      const first = roads.starts[pass], vertexCount = roads.starts[pass + 1] - first;
      if (!vertexCount) return;
      const base = mesh.medium?.first ?? 0;
      return {
        vao: mesh.vao, first, vertexCount, cells: pass === 0 ? roads.cells : undefined,
        medium: mesh.medium && midRoads ? {
          vao: mesh.vao, first: base + midRoads.starts[pass], vertexCount: midRoads.starts[pass + 1] - midRoads.starts[pass],
          cells: pass === 0 ? midRoads.cells : undefined, cellBase: base,
        } : undefined,
      };
    };
    chunk.rmesh = range(0);
    // The separate coverage passes and thawing ice roads still need fragment discard.
    if (chunk.rmesh && !new Uint32Array(data.rRamps).includes(ICE_ROAD_RAMP)) {
      chunk.rmesh.opaque = 'roads';
      if (chunk.rmesh.medium) chunk.rmesh.medium.opaque = 'roads';
    }
    chunk.sleepers = range(1);
    chunk.rails = range(2);
    chunk.apronPaint = range(3);
  }

  /**
   * A world mesh of room for `vertexCount` vertices, none drawn yet, its buffers written while drawn
   * (the traffic lights' lit lenses)
   */
  private dynamicWorldMesh(chunk: OsmChunk, vertexCount: number): LensSet {
    const gl = this.gl;
    const vao = must(gl.createVertexArray(), 'osm dynamic VAO');
    gl.bindVertexArray(vao);
    const vb = must(gl.createBuffer(), 'osm dynamic vertices');
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vertexCount * 24, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    const rb = must(gl.createBuffer(), 'osm dynamic ramps');
    gl.bindBuffer(gl.ARRAY_BUFFER, rb);
    gl.bufferData(gl.ARRAY_BUFFER, vertexCount * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, 4, 0);
    gl.bindVertexArray(null);
    chunk.buffers.push(vb, rb);
    chunk.vaos.push(vao);
    return { mesh: { vao, vertexCount: 0 }, vertices: vb, ramps: rb };
  }

  /** the lit lenses of a chunk, written when they change (litLenses) */
  private lensVerts = new Float32Array(0);
  private lensRamps = new Uint32Array(0);

  /**
   * A chunk's road signs within SIGN_DETAIL_M of the camera (less with smaller props: detail
   * propScale): their faces written anew once the camera has moved SIGN_REFRESH_M since they were
   * picked; none while the whole tile is farther than that
   */
  private placeSigns(c: OsmChunk, camPos: vec3): void {
    if (!c.signData || !c.signs) return;
    const reach = SIGN_DETAIL_M * Math.min(1, detail.propScale);
    if (slantTo(c, camPos) - c.radius > reach) {
      c.signs.mesh.vertexCount = 0;
      c.signCam = undefined;
      return;
    }
    // the camera in the tile's frame (PLACE_VS toWorld, undone)
    const dx = camPos[0] - c.offset[0], dy = camPos[1] - c.offset[1], dz = camPos[2] - c.offset[2];
    const cs = Math.cos(c.offset[3]), sn = Math.sin(c.offset[3]);
    const x = dx * cs + dz * sn, z = dz * cs - dx * sn;
    if (c.signCam && Math.hypot(x - c.signCam[0], dy - c.signCam[1], z - c.signCam[2]) < SIGN_REFRESH_M) return;
    c.signCam = [x, dy, z];
    const room = (c.signData.length / SIGN_STRIDE) * SIGN_MAX_VERTICES;
    if (this.signRamps.length < room) {
      this.signVerts = new Float32Array(room * 6);
      this.signRamps = new Uint32Array(room);
    }
    // the refresh step short of the reach: none farther than it until the next pick
    const n = signFaces(c.signData, x, dy, z, reach - SIGN_REFRESH_M, this.signVerts, this.signRamps);
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, c.signs.vertices);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.signVerts.subarray(0, n * 6));
    gl.bindBuffer(gl.ARRAY_BUFFER, c.signs.ramps);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.signRamps.subarray(0, n));
    c.signs.mesh.vertexCount = n;
  }
  private signVerts = new Float32Array(0);
  private signRamps = new Uint32Array(0);

  /** a chunk's traffic lights by the clock: their lit lenses rewritten when any light changed */
  private lightSignals(c: OsmChunk): void {
    if (!c.signalData || !c.signalLit || !c.lenses) return;
    if (!signalAspects(c.signalData, this.simSeconds, this.localHour, performance.now() / 1000, c.signalLit)) return;
    const room = c.signalLit.length * MAX_LIT * LENS_VERTICES;
    if (this.lensRamps.length < room) {
      this.lensVerts = new Float32Array(room * 6);
      this.lensRamps = new Uint32Array(room);
    }
    const n = litLenses(c.signalData, c.signalLit, this.lensVerts, this.lensRamps);
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, c.lenses.vertices);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.lensVerts.subarray(0, n * 6));
    gl.bindBuffer(gl.ARRAY_BUFFER, c.lenses.ramps);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.lensRamps.subarray(0, n));
    c.lenses.mesh.vertexCount = n;
  }

  /** the lit flashes of a chunk, written each frame (litFlashes) */
  private flashOut = new Float32Array(0);
  private lighthouseBeamOut = new Float32Array(0);

  /** Position and colour per point, or two packed endpoints per wire instance. */
  private points(chunk: OsmChunk, data: ArrayBuffer, kind: 'points' | 'dynamic' | 'wires' = 'points'): PropSet | undefined {
    if (data.byteLength === 0) return undefined;
    const dynamic = kind === 'dynamic';
    if (!dynamic) chunk.bounds?.includeVertices(data, 4);
    const gl = this.gl;
    const vao = must(gl.createVertexArray(), 'point VAO');
    gl.bindVertexArray(vao);
    const buffer = must(gl.createBuffer(), 'points');
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const stride = kind === 'wires' ? 32 : 16;
    if (kind === 'wires') {
      for (let i = 0; i < 2; i++) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, stride, i * 16);
        gl.vertexAttribDivisor(i, 1);
      }
    } else {
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 1, gl.FLOAT, false, stride, 12);
    }
    gl.bindVertexArray(null);
    chunk.buffers.push(buffer);
    chunk.vaos.push(vao);
    return { vao, buffer, count: data.byteLength / stride };
  }

  private airfieldLights(chunk: OsmChunk, data: ArrayBuffer): OsmChunk['lights'] {
    const points = this.points(chunk, data);
    if (!points) return undefined;
    const gl = this.gl;
    if (!this.airfieldLightGeometry) {
      this.airfieldLightGeometry = must(gl.createBuffer(), 'airfield light geometry');
      gl.bindBuffer(gl.ARRAY_BUFFER, this.airfieldLightGeometry);
      gl.bufferData(gl.ARRAY_BUFFER, AIRFIELD_LIGHT_GEOMETRY, gl.STATIC_DRAW);
    }
    const fixtureVao = must(gl.createVertexArray(), 'airfield light fixtures');
    gl.bindVertexArray(fixtureVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, points.buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);
    gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.airfieldLightGeometry);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 16, 0);
    gl.bindVertexArray(null);
    chunk.vaos.push(fixtureVao);

    const bounds = new GeometryBounds(), lights = new Float32Array(data);
    for (let i = 0; i < lights.length; i += 4) {
      bounds.include(lights[i], lights[i + 1], lights[i + 2], AIRFIELD_LIGHT_RADIUS_M, AIRFIELD_LIGHT_HEIGHT_M, AIRFIELD_LIGHT_TOP_M);
    }
    chunk.bounds?.include(bounds.minX, bounds.minY, bounds.minZ);
    chunk.bounds?.include(bounds.maxX, bounds.maxY, bounds.maxZ);
    return { ...points, fixtureVao, bounds };
  }

  private upload(chunk: OsmChunk, data: MeshPayload): void {
    if (this.chunks.get(chunk.key) !== chunk) return; // unloaded (or replaced) while in flight
    this.dispose(chunk);
    const gl = this.gl;
    const bounds = chunk.bounds = new GeometryBounds();
    const inst = new Float32Array(data.trees);
    chunk.sound = data.sound;
    let turbines: TurbineCollider[] | undefined;
    chunk.mesh = this.worldMesh(chunk, data.vertices, data.ramps, undefined, data.levels, data.index, data.midIndex, undefined, undefined, undefined, data.cropRows, data.vegetation, data.slopeAspect, data.landDistances, data.transitions);
    if (chunk.mesh && data.layout) {
      chunk.mesh.cells = data.layout.ground;
      if (chunk.mesh.medium) {
        chunk.mesh.medium.cells = data.layout.medium;
        chunk.mesh.medium.cellBase = chunk.mesh.medium.first;
      }
    }
    if (chunk.mesh && data.cropEdges) {
      const edges = uploadCropEdges(gl, new Float32Array(data.cropEdges));
      chunk.mesh.cropEdges = edges;
      if (chunk.mesh.medium) chunk.mesh.medium.cropEdges = edges;
    }
    let lampCount = 0;
    // the heights of what casts shadows here: the buildings, and the trees and props (a foot and a height each)
    {
      let [lo, hi] = data.bVertices.byteLength > 0 ? heightRange(data.bVertices) : [Infinity, -Infinity];
      for (let i = 0; i + TREE_STRIDE <= inst.length; i += TREE_STRIDE) {
        lo = Math.min(lo, inst[i + 1]);
        const type = inst[i + 5], scale = inst[i + 3];
        if (type === INSTANCE.VINE) {
          const halfRise = Math.abs(inst[i + 8]) / 2;
          const below = halfRise + 0.2, above = halfRise + VINE.height + 0.25;
          bounds.include(inst[i], inst[i + 1], inst[i + 2], Math.hypot(scale * VINE.span / 2, VINE.halfWidth), below, above);
          lo = Math.min(lo, inst[i + 1] - below);
          hi = Math.max(hi, inst[i + 1] + above);
          continue;
        }
        if (type === INSTANCE.TURBINE) {
          const rotor = scale * inst[i + 8];
          (turbines ??= []).push({ x: inst[i], y: inst[i + 1], z: inst[i + 2], hub: scale, radius: rotor, phase: inst[i + 7] });
          const above = scale + rotor;
          const below = scale * TURBINE_TOWER.FOOT_DEPTH;
          bounds.include(inst[i], inst[i + 1], inst[i + 2], Math.max(scale * TURBINE_TOWER.FOOT_RADIUS, rotor * 1.02), below, above);
          lo = Math.min(lo, inst[i + 1] - below);
          hi = Math.max(hi, inst[i + 1] + above);
          continue;
        }
        hi = Math.max(hi, inst[i + 1] + Math.max(scale * 1.4, PROP_TOP_M));
        if (type === INSTANCE.LAMP) lampCount++;
        const prop = PROP_BOUNDS[Math.min(PROP_BOUNDS.length - 1, Math.max(0, type | 0))];
        const width = Math.max(0, Math.min(inst[i + 8], type < TREE_TYPES ? 1 / Math.sqrt(TREE_THIN.KEEP) : 1));
        bounds.include(inst[i], inst[i + 1], inst[i + 2], prop.radius * scale * width, prop.below * scale, prop.above * scale);
      }
      chunk.yMin = lo <= hi ? lo : undefined;
      chunk.yMax = lo <= hi ? hi : undefined;
    }
    chunk.bmesh = this.worldMesh(chunk, data.bVertices, data.bRamps, data.bWindows, undefined, data.bIndex, undefined, data.bTextures, data.bEaveShade, data.bWindowLight);
    if (chunk.bmesh) chunk.bmesh.cells = data.layout?.buildings;
    chunk.gmesh = this.worldMesh(chunk, data.gVertices, data.gRamps, undefined, undefined, data.gIndex);
    chunk.bcore = chunk.bmesh && { vao: chunk.bmesh.vao, cells: chunk.bmesh.cells, vertexCount: Math.min(data.bCore, chunk.bmesh.vertexCount) };
    chunk.bKinds = new Uint32Array(data.bKinds);
    chunk.bParts = undefined;
    const silhouettes = uploadBuildingSilhouettes(gl, data.silhouettes, bounds);
    if (silhouettes) {
      chunk.buffers.push(silhouettes.buffer);
      chunk.vaos.push(silhouettes.vao);
    }
    chunk.silhouettes = silhouettes;
    chunk.lights = this.airfieldLights(chunk, data.lights);
    chunk.roofLights = this.points(chunk, data.roofLights);
    chunk.nightDots = this.points(chunk, data.nightDots);
    chunk.beacons = this.points(chunk, data.beacons);
    chunk.bridgeBeacons = this.points(chunk, data.bridgeBeacons);
    chunk.mastLines = this.points(chunk, data.mastLines);
    chunk.poleLines = this.points(chunk, data.poleLines);
    chunk.propLines = this.points(chunk, propLines(inst));
    chunk.wires = this.points(chunk, data.wires, 'wires');
    chunk.railWires = this.points(chunk, data.railWires, 'wires');
    if (data.flashes.byteLength > 0) {
      chunk.flashData = new Float32Array(data.flashes);
      // room for every light at once; litFlashes writes the lit ones each frame
      chunk.flashes = this.points(chunk, new ArrayBuffer((chunk.flashData.length / FLASH_STRIDE) * 16), 'dynamic');
      const radius = LANTERN_SURFACE_M + LIGHTHOUSE_BEAM_RADIUS_M;
      const halo = LIGHTHOUSE_HALO_RADIUS_M * Math.SQRT2;
      for (let i = 0; i < chunk.flashData.length; i += FLASH_STRIDE) {
        bounds.include(chunk.flashData[i], chunk.flashData[i + 1], chunk.flashData[i + 2], radius, halo, halo);
      }
    }
    if (data.signals.byteLength > 0) {
      chunk.signalData = new Float32Array(data.signals);
      const radius = Math.hypot(SIGNAL_SHAPE.HEAD_FRONT + LENS_OUT.LIT, SIGNAL_SHAPE.LENS_HALF);
      for (let i = 0; i < chunk.signalData.length; i += SIGNAL_STRIDE) {
        bounds.include(chunk.signalData[i], chunk.signalData[i + 1], chunk.signalData[i + 2],
          radius, 0, SIGNAL_SHAPE.HEAD_TOP + SIGNAL_SHAPE.LENS_HALF);
      }
      const lights = chunk.signalData.length / SIGNAL_STRIDE;
      // none written yet: the first frame writes them all
      chunk.signalLit = new Uint8Array(lights).fill(255);
      // room for the most lit at once (red and yellow) of every light
      chunk.lenses = this.dynamicWorldMesh(chunk, lights * MAX_LIT * LENS_VERTICES);
    }
    if (data.signs.byteLength > 0) {
      chunk.signData = new Float32Array(data.signs);
      // Every sign plate and its artwork fit within 0.6 m of the plate centre.
      for (let i = 0; i < chunk.signData.length; i += SIGN_STRIDE) {
        bounds.include(chunk.signData[i], chunk.signData[i + 1], chunk.signData[i + 2], 0.6, 0, SIGN_SHAPE.CENTRE_Y + 0.6);
      }
      chunk.signCam = undefined;
      chunk.signs = this.dynamicWorldMesh(chunk, (chunk.signData.length / SIGN_STRIDE) * SIGN_MAX_VERTICES);
    }
    this.uploadRoadSurfaces(chunk, data);
    chunk.railGround = this.worldMesh(chunk, data.railGround);
    chunk.wmesh = this.worldMesh(chunk, data.wVertices, data.wRamps, undefined, data.wLevels, data.wIndex);
    if (chunk.wmesh) {
      chunk.wmesh.opaque = 'ground';
      chunk.wmesh.cells = data.layout?.water;
      if (data.waterDistances || data.poolTransitions) {
        gl.bindVertexArray(chunk.wmesh.vao);
        if (data.poolTransitions) chunk.buffers.push(bindGroundTransitions(gl, data.poolTransitions));
        if (data.waterDistances) chunk.buffers.push(bindWaterDistances(gl, data.waterDistances));
        gl.bindVertexArray(null);
      }
    }
    const pools = new GeometryBounds();
    chunk.waterBounds = waterBounds(data.wVertices, data.wRamps, pools);
    chunk.poolBounds = pools.minX <= pools.maxX ? pools : undefined;
    chunk.roadLines = this.points(chunk, data.roadLines);
    chunk.pitchLines = this.points(chunk, data.pitchLines);
    // Only the points with physical fixtures get drawn. The full list lights the streets.
    const visibleLampBytes = lampCount * 16;
    chunk.lamps = this.points(chunk, visibleLampBytes < data.lamps.byteLength ? data.lamps.slice(0, visibleLampBytes) : data.lamps);
    chunk.lampData = data.lamps.byteLength > 0 ? new Float32Array(data.lamps) : undefined;
    if (chunk.lamps && chunk.lampData) {
      const lenses = lampLenses(inst, chunk.lampData);
      chunk.lampLenses = this.worldMesh(chunk, lenses.vertices.buffer as ArrayBuffer, lenses.ramps.buffer as ArrayBuffer);
      if (chunk.lampLenses) chunk.lampLenses.lampLens = true;
    }
    if (data.trafficWays.byteLength && data.trafficCars.byteLength) {
      chunk.cars = new TrafficTile(new Float32Array(data.trafficWays), new Float32Array(data.trafficCars), chunk.offset);
      bounds.includeVertices(data.trafficWays, 4);
    }
    if (data.trees.byteLength > 0) {
      // instances come sorted by type: one VAO per type, its instance attributes starting at the type's run
      const total = inst.length / TREE_STRIDE;
      const ib = must(gl.createBuffer(), 'tree instances');
      gl.bindBuffer(gl.ARRAY_BUFFER, ib);
      gl.bufferData(gl.ARRAY_BUFFER, inst, gl.STATIC_DRAW);
      chunk.buffers.push(ib);
      let sb: WebGLBuffer | undefined;
      if (data.treeSlopeAspect?.byteLength === total) {
        sb = must(gl.createBuffer(), 'tree slope aspect');
        gl.bindBuffer(gl.ARRAY_BUFFER, sb);
        gl.bufferData(gl.ARRAY_BUFFER, data.treeSlopeAspect, gl.STATIC_DRAW);
        chunk.buffers.push(sb);
      }
      const sets: TreeSet[] = [];
      const vStride = TREE_VERTEX_FLOATS * 4, iStride = TREE_STRIDE * 4;
      for (let start = 0; start < total;) {
        const instance = inst[start * TREE_STRIDE + 5];
        // Hedges use every shrub LOD and the same seasonal lighting, but keep the whole row.
        const type = instance === INSTANCE.HEDGE ? TREE.SHRUB : instance;
        let end = start + 1;
        while (end < total && inst[end * TREE_STRIDE + 5] === instance) end++;
        const mesh = TREE_MESHES[Math.min(TREE_MESHES.length - 1, Math.max(0, type | 0))];
        const vao = must(gl.createVertexArray(), 'tree VAO');
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.treeGeometry);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, vStride, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, vStride, 12);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 1, gl.FLOAT, false, vStride, 24);
        gl.bindBuffer(gl.ARRAY_BUFFER, ib);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 3, gl.FLOAT, false, iStride, start * iStride);
        gl.vertexAttribDivisor(3, 1);
        gl.enableVertexAttribArray(4);
        gl.vertexAttribPointer(4, 2, gl.FLOAT, false, iStride, start * iStride + 12);
        gl.vertexAttribDivisor(4, 1);
        gl.enableVertexAttribArray(5);
        gl.vertexAttribPointer(5, 1, gl.FLOAT, false, iStride, start * iStride + 24);
        gl.vertexAttribDivisor(5, 1);
        gl.enableVertexAttribArray(6);
        gl.vertexAttribPointer(6, 1, gl.FLOAT, false, iStride, start * iStride + 28);
        gl.vertexAttribDivisor(6, 1);
        gl.enableVertexAttribArray(7);
        gl.vertexAttribPointer(7, 1, gl.FLOAT, false, iStride, start * iStride + 32);
        gl.vertexAttribDivisor(7, 1);
        if (sb) {
          gl.bindBuffer(gl.ARRAY_BUFFER, sb);
          gl.enableVertexAttribArray(SLOPE_ASPECT_ATTR);
          gl.vertexAttribPointer(SLOPE_ASPECT_ATTR, 1, gl.BYTE, true, 1, start);
          gl.vertexAttribDivisor(SLOPE_ASPECT_ATTR, 1);
        }
        gl.bindVertexArray(null);
        chunk.vaos.push(vao);
        const detail = type < TREE_TYPES || type === INSTANCE.CHRISTMAS_TREE || type === INSTANCE.VINE ? {
          rows: inst.subarray(start * TREE_STRIDE, end * TREE_STRIDE),
          slopes: sb ? new Int8Array(data.treeSlopeAspect!, start, end - start) : undefined,
          type,
        } : undefined;
        if (type === INSTANCE.CHRISTMAS_TREE && detail) chunk.christmasLamps = christmasTreeLamps(detail.rows);
        sets.push({ vao, buffer: ib, detail, thin: instance < TREE_TYPES, type: type | 0, first: mesh.first, count: end - start, vertexCount: mesh.count });
        start = end;
      }
      chunk.trees = sets;
    }
    if (turbines) this.turbineTiles.set(chunk.key, { offset: chunk.offset, turbines });
    chunk.terrainSource = data.terrainSource;
    chunk.status = 'ready';
    if (!this.readyFired.has(chunk.key)) {
      this.readyFired.add(chunk.key);
      this.onTileReady?.(chunk.tile, data.runways, data.coast, data.roads);
    }
  }

  private carInstances(carGeometry: WebGLBuffer) {
    const gl = this.gl;
    const ib = must(gl.createBuffer(), 'car instances');
    const vao = must(gl.createVertexArray(), 'car VAO');
    gl.bindVertexArray(vao);
    const vStride = CAR_VERTEX_FLOATS * 4, iStride = CAR_STRIDE * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, carGeometry);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, vStride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, vStride, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, vStride, 24);
    gl.bindBuffer(gl.ARRAY_BUFFER, ib);
    for (const [loc, size, at] of [[3, 4, 0], [4, 4, 4], [5, 4, 8], [6, 3, 12], [7, 4, 15], [8, 1, 19]]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, iStride, at * 4);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);
    return { vao, buffer: ib };
  }

  private uploadCars(buffer: WebGLBuffer, batch: CarBatch): void {
    if (!batch.count) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, batch.rows, gl.STREAM_DRAW, 0, batch.count * CAR_STRIDE);
  }

  get audibleCars(): CarBatch | undefined {
    return this.layers.roads && this.trafficDensity > 0 ? this.traffic.near : undefined;
  }

  trafficNeedsFrame(seconds: number): boolean {
    return this.layers.roads && this.trafficDensity > 0 && this.trafficTiles.length > 0 && this.traffic.needsFrame(seconds);
  }

  private drawTraffic(renderer: Renderer, view: mat4, proj: mat4, eye: vec3, sun: vec3, fogStart: number, fogEnd: number, lights: boolean, pointSize: number): void {
    const near = TRAFFIC_DETAIL_M * detail.propScale;
    const far = Math.min(TRAFFIC_FAR_M * detail.propScale, fogEnd);
    const tiles = this.trafficTiles;
    tiles.length = 0;
    // Include adjacent approaches behind the camera so turning around preserves queues.
    const density = this.trafficDensity;
    if (density > 0) {
      for (const c of this.shownList) {
        if (!c.cars || !c.bounds) continue;
        const dx = eye[0] - c.offset[0], dz = eye[2] - c.offset[2];
        const dy = Math.max(0, eye[1] - c.bounds.maxY, c.bounds.minY - eye[1]);
        if (dy <= far && dx * dx + dz * dz <= (far + c.radius * 0.72) ** 2) tiles.push(c.cars);
      }
    }
    const scene = this.traffic;
    scene.streamTiles(tiles, eye);
    if (scene.update(tiles, this.simSeconds, this.localHour, eye, near, far, this.trafficRebased, this.planes, density)) {
      this.trafficRebased = false;
      this.uploadCars(this.nearCars.buffer, scene.near);
      this.uploadCars(this.farCars.buffer, scene.far);
    }
    const t = this.simSeconds * TRAFFIC_HZ;
    const size = lights ? lampSize(pointSize) : -farLightSize(pointSize);
    if (scene.near.count) renderer.drawCars(this.nearCars.vao, scene.near.count, t - Math.floor(t), true, size, view, proj, eye, sun, fogStart, fogEnd);
    if (scene.far.count) renderer.drawCars(this.farCars.vao, scene.far.count, t - Math.floor(t), false, size, view, proj, eye, sun, fogStart, fogEnd);
  }

  private dispose(chunk: OsmChunk): void {
    this.turbineTiles.delete(chunk.key);
    const gl = this.gl;
    for (const b of chunk.buffers) gl.deleteBuffer(b);
    for (const v of chunk.vaos) gl.deleteVertexArray(v);
    if (chunk.mesh?.cropEdges) gl.deleteTexture(chunk.mesh.cropEdges);
    chunk.buffers = [];
    chunk.vaos = [];
    chunk.mesh = chunk.bmesh = chunk.bcore = undefined;
    chunk.bKinds = chunk.bParts = chunk.rocks = undefined;
    chunk.silhouettes = chunk.trees = chunk.lights = undefined;
    chunk.roofLights = chunk.nightDots = chunk.beacons = chunk.mastLines = chunk.poleLines = chunk.propLines = chunk.wires = chunk.flashes = chunk.flashData = undefined;
    chunk.bridgeBeacons = undefined;
    chunk.railWires = undefined;
    chunk.signalData = chunk.signalLit = chunk.lenses = undefined;
    chunk.signData = chunk.signs = chunk.signCam = undefined;
    chunk.rmesh = chunk.wmesh = chunk.railGround = chunk.sleepers = chunk.rails = chunk.apronPaint = undefined;
    chunk.roadLines = chunk.pitchLines = chunk.lamps = chunk.lampLenses = undefined;
    chunk.lampData = undefined;
    chunk.christmasLamps = undefined;
    chunk.bounds = undefined;
    chunk.mediumSurfaces = undefined;
    chunk.cars = undefined;
    chunk.sound = undefined;
  }

  /** a structure kind is drawn */
  private shows(kind: number): boolean {
    return (this.structures & (1 << kind)) !== 0;
  }

  /** a tile's buildings (near: with their small parts; far: the core) cut to the shown structure kinds */
  private houseParts(c: OsmChunk, near: boolean, airborne = false): Mesh[] {
    const mesh = c.bmesh;
    if (!mesh) return [];
    // simple props (detail.ts): the masts and the power supports are drawn as lines instead
    let mask = detail.simpleProps ? this.structures & ~((1 << STRUCTURE.MAST) | (1 << STRUCTURE.POWER)) : this.structures;
    if (!this.layers.roads) mask &= ~(1 << STRUCTURE.RAIL_INFRASTRUCTURE);
    if (!this.layers.props) mask &= ~((1 << STRUCTURE.BILLBOARD) | (1 << STRUCTURE.WASTE_CONTAINER) | (1 << STRUCTURE.BUS_SHELTER));
    if (airborne) mask &= ~((1 << STRUCTURE.WALL) | (1 << STRUCTURE.BILLBOARD) | (1 << STRUCTURE.WASTE_CONTAINER) | (1 << STRUCTURE.BUS_SHELTER));
    const range = detail.buildingDetailM;
    if (c.bParts?.mask !== mask || c.bParts.range !== range) {
      const core = c.bcore?.vertexCount ?? mesh.vertexCount;
      const batches = structureBatches(c.bKinds ?? [], mesh.vertexCount, core, mask);
      const parts = batches.map(({ first, vertexCount, cutout, detail }): Mesh => ({
        vao: mesh.vao, cells: mesh.cells, first, vertexCount,
        opaque: cutout ? undefined : 'solid', detailRange: detail ? range : undefined,
      }));
      c.bParts = { mask, range, near: parts, far: parts.filter(p => p.detailRange === undefined) };
    }
    return near ? c.bParts.near : c.bParts.far;
  }

  /** a prop drawn as lines (propLines) instead of its mesh: lamp posts and traffic lights with simple props */
  private lined(type: number): boolean {
    return detail.simpleProps && (type === INSTANCE.LAMP || type === INSTANCE.SIGNAL);
  }

  /** a prop type (props-mesher: tree types, then INSTANCE) is drawn */
  private showsProp(type: number): boolean {
    if (type === INSTANCE.TURBINE) return this.shows(STRUCTURE.WIND_TURBINE);
    return type === INSTANCE.AC || type === INSTANCE.LAMP || type === INSTANCE.SIGNAL ? this.layers.props : this.layers.trees;
  }

  private *nearbyGrassChunks(eye: vec3): IterableIterator<OsmChunk> {
    for (const c of this.renderList) {
      if (Math.hypot(eye[0] - c.centerEnu[0], eye[2] - c.centerEnu[2]) <= c.radius + GRASS_RANGE_M) yield c;
    }
  }

  /** Clipped areas can plant grass or mask the terrain under a paved surface. */
  *grassDrapes(eye: vec3): IterableIterator<GrassSurface> {
    if (!this.layers.areas) return;
    for (const c of this.nearbyGrassChunks(eye)) {
      if (c.mesh?.hasGroundCovers) {
        yield { mesh: { ...c.mesh, groundDrape: true }, offset: c.offset };
      }
    }
  }

  /** Road and water meshes also cover ribbons the terrain triangulation left out. */
  *grassMasks(eye: vec3): IterableIterator<GrassSurface> {
    for (const c of this.nearbyGrassChunks(eye)) {
      if (c.rmesh && this.layers.roads) yield { mesh: c.rmesh, offset: c.offset };
      if (c.wmesh && this.layers.water) yield { mesh: c.wmesh, offset: c.offset };
    }
  }

  draw(
    renderer: Renderer,
    view: mat4,
    proj: mat4,
    camPos: vec3,
    sunDir: vec3,
    fogStart: number,
    fogEnd: number,
    lightsOn: boolean,
    pointSize: number,
    /** some windows of the near facades are lit though it is day (a thunderstorm's gloom, the dusk) */
    dayWindows = false,
    /** and of the far ones too: the dusk and the dawn (palette.ts windowsOn), as lit facades as by night */
    farDayWindows = false,
  ): void {
    const L = this.layers;
    const lights = lightsOn && L.lights;
    const buildingsOn = this.shows(STRUCTURE.BUILDING);
    const mastsOn = this.shows(STRUCTURE.MAST);
    const fog = [fogStart, fogEnd] as const;
    const airfieldLighting = { fog };
    const buildingLights = { fog, roofLights: true };
    const lampLights = { fog, lampRangeM: detail.detailRadiusM };
    const farLampLights = { ...lampLights, lampFreePathM: FAR_LAMP_FREE_PATH_M };
    for (const c of this.renderList) {
      if (!c.bounds || (!c.mesh?.medium && !c.rmesh?.medium && !c.sleepers?.medium && !c.rails?.medium && !c.apronPaint?.medium)) continue;
      c.mediumSurfaces = !renderer.wire && useMediumSurface(c.bounds, c.offset, camPos, view, proj, renderer.height, c.mediumSurfaces ?? false);
    }
    // the rim light (rim.ts) on buildings only: the weight the caller set goes to the houses, the
    // areas, water and roads take none, and only the houses take the silhouette band
    const houseRim = renderer.rimWeight;
    renderer.rimWeight = 0;
    for (const c of this.renderList) {
      if (!L.areas) break;
      // near only, as the roads: farther the terrain's own faces carry the covers (coloured by them,
      // roads and water among them) and the drape adds only what the TIN's budget left out (its loose
      // shapes). The frame is bound by vertices over a town: central Moscow 27 → 23.4 ms, 0.1 % of
      // the pixels changed, by the horizon
      if (!drawsOsmDetail(c, camPos, detail.drapeRadiusM)) continue;
      renderer.speckle = true;
      if (c.mesh) {
        const mesh = ((renderer.cityFlight || c.mediumSurfaces) && c.mesh.medium) || c.mesh;
        renderer.drawWorld({ ...mesh, groundDrape: true }, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd);
      }
      // the road signs near the camera
      if (c.signs && L.props) {
        this.placeSigns(c, camPos);
        if (c.signs.mesh.vertexCount > 0) renderer.drawWorld(c.signs.mesh, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd);
      }
      // the traffic lights' lit lenses over their dark ones in the drape, as the drape draws them
      if (c.mesh && c.lenses) {
        this.lightSignals(c);
        if (c.lenses.mesh.vertexCount > 0) renderer.drawWorld(c.lenses.mesh, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd);
      }
      renderer.speckle = false;
    }
    if (L.roads && this.renderList.some((c) => c.railGround && drawsOsmDetail(c, camPos, detail.houseRadiusM))) {
      renderer.drawRailGround(view, proj, camPos, fogStart, fogEnd, (draw) => {
        for (const c of this.renderList) {
          if (c.railGround && drawsOsmDetail(c, camPos, detail.houseRadiusM)) draw(c.railGround, c.offset);
        }
      });
    }
    // water over every tile's drape; nothing overlaps it any more (the ground leaves it out), so it writes depth
    for (const c of this.renderList) {
      if (!c.wmesh || !L.water) continue;
      if (!renderer.waterInView && c.waterBounds?.intersects(this.planes, c.offset, camPos, undefined, WATER_REFLECTION_M)) {
        renderer.waterLevel = c.offset[1] + c.waterBounds.level;
      }
      if (c.poolBounds?.intersects(this.planes, c.offset, camPos, undefined, POOL_DETAIL_M)) {
        renderer.waterLevel ??= c.offset[1] + c.poolBounds.maxY;
      }
      renderer.drawWorld(c.wmesh, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd);
    }
    // The main frustum may miss buildings and lamp lenses whose reflections are still in view.
    if (renderer.waterInView && !renderer.cityFlight) renderer.drawSkyline(view, camPos, sunDir, fogStart, fogEnd, (planes, draw) => {
      renderer.rimWeight = houseRim;
      for (const c of this.shownList) {
        const lens = lights ? c.lampLenses : undefined;
        if (!c.bcore && !c.bmesh && !lens) continue;
        if (!c.bounds?.intersects(planes, c.offset, camPos, undefined, 2 * WATER_REFLECTION_M)) continue;
        renderer.windows = lightsOn || dayWindows ? 'lit' : 'glass';
        for (const h of this.houseParts(c, !c.bcore)) draw(h, c.offset);
        renderer.windows = 'off';
        if (lens) {
          renderer.selfLit = true;
          renderer.selfLitGain = renderer.emission('cityLights');
          draw(lens, c.offset);
          renderer.selfLit = false;
          renderer.selfLitGain = 1;
        }
      }
      renderer.rimWeight = 0;
    });
    for (const c of this.renderList) {
      const dx = camPos[0] - c.centerEnu[0];
      const dz = camPos[2] - c.centerEnu[2];
      const slant = slantTo(c, camPos);
      const ribbons = drawsOsmDetail(c, camPos, detail.houseRadiusM);
      // Keep the true roof outlines of the next city blocks. In particular a
      // bounding box over a courtyard would fill the entire courtyard.
      const housesDrawn = ribbons || (renderer.cityFlight && !lightsOn && slant < CITY_CORE_RADIUS_M);
      if (housesDrawn) {
        if (ribbons && c.rmesh && L.roads) {
          renderer.roads = true; // the season on their ramps (renderer.roadShift)
          const mesh = ((renderer.cityFlight || c.mediumSurfaces) && c.rmesh.medium) || c.rmesh;
          renderer.drawWorld({ ...mesh, groundDrape: true }, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd);
          renderer.roads = false;
        }
        // pitch markings: 1 px white paint, pulled a hair toward the eye off the pitch under them
        if (ribbons && c.pitchLines && L.roads) renderer.drawLights(c.pitchLines.vao, c.pitchLines.count, c.offset, view, proj, camPos, 1, true, 'lines', PITCH_LINE_PULL);
        const near = !renderer.cityFlight && slant - c.radius * 0.71 < detail.buildingDetailM;
        const houses = this.houseParts(c, near, renderer.cityFlight);
        if (houses.length) {
          // windows on the facades: glass by day, about a third of them lit at night (no window points near)
          renderer.windows = lightsOn || dayWindows ? 'lit' : 'glass';
          renderer.rimWeight = houseRim;
          renderer.outlined = true;
          renderer.eaveShading = near;
          for (const h of houses) renderer.drawWorld(ribbons ? h : { ...h, citySurface: true }, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd);
          renderer.outlined = false;
          renderer.eaveShading = false;
          renderer.rimWeight = 0;
          renderer.windows = 'off';
        }
        if (c.lamps && c.lampLenses && lights) {
          // The point pass hides a lamp's dot where its lens is larger on screen.
          renderer.selfLit = true;
          renderer.selfLitGain = renderer.emission('cityLights');
          renderer.drawWorld(c.lampLenses, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd);
          renderer.selfLit = false;
          renderer.selfLitGain = 1;
        }
        if (c.roofLights && lights && buildingsOn) {
          renderer.drawLights(c.roofLights.vao, c.roofLights.count, c.offset, view, proj, camPos, Math.max(2, pointSize * 0.67), true, 'points', undefined, buildingLights);
        }
        if (detail.simpleProps && slant - c.radius * 0.71 < detail.lineRadiusM) {
          // a phone (detail.ts): masts, pylons and poles, lamp posts and traffic lights as 1 px lines,
          // near only; farther they are not drawn
          if (c.mastLines && (mastsOn || this.shows(STRUCTURE.MINARET))) renderer.drawLights(c.mastLines.vao, c.mastLines.count, c.offset, view, proj, camPos, 1, true, 'lines');
          if (c.poleLines && this.shows(STRUCTURE.POWER)) renderer.drawLights(c.poleLines.vao, c.poleLines.count, c.offset, view, proj, camPos, 1, true, 'lines');
          if (c.propLines && L.props && slant - c.radius * 0.71 < (PROP_DETAIL_M[INSTANCE.LAMP] ?? 0) * detail.propScale) {
            renderer.drawLights(c.propLines.vao, c.propLines.count, c.offset, view, proj, camPos, 1, true, 'lines');
          }
        }
      } else {
        if (this.shows(STRUCTURE.ROCK) && c.bcore) {
          const { vao, vertexCount } = c.bcore;
          c.rocks ??= shownRanges(c.bKinds ?? [], vertexCount, 1 << STRUCTURE.ROCK)
            .map(([first, vertexCount]) => ({ vao, first, vertexCount }));
          for (const rock of c.rocks) renderer.drawWorld(rock, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd);
        }
        // Far buildings use silhouettes by day and lit facade cells by night. At dusk and dawn,
        // both passes can be visible as the windows come on or go off.
        if (!lightsOn && c.silhouettes && buildingsOn) {
          const above = camPos[1] - ((c.yMin ?? 0) + (c.yMax ?? 0)) * 0.5;
          const lod = buildingLod(Math.hypot(dx, dz), c.radius * 0.71, above, renderer.orthoFar > 0);
          renderer.drawBuildingSilhouettes(c.silhouettes, c.offset, view, proj, camPos, fogStart, fogEnd, undefined, lod);
        }
        if ((lightsOn ? lights : farDayWindows) && c.nightDots && buildingsOn) {
          renderer.drawLights(c.nightDots.vao, c.nightDots.count, c.offset, view, proj, camPos, farLightSize(pointSize), true, 'points', undefined, buildingLights);
        }
        if (!lightsOn && c.roadLines && L.roads) {
          renderer.drawLights(c.roadLines.vao, c.roadLines.count, c.offset, view, proj, camPos, 1, true, 'lines');
        }
        // far lines: the masts' and the minarets' (not on a phone: its simple props are near only)
        if (c.mastLines && !detail.simpleProps && (mastsOn || this.shows(STRUCTURE.MINARET))) {
          renderer.drawLights(c.mastLines.vao, c.mastLines.count, c.offset, view, proj, camPos, 1, true, 'lines');
        }
      }
      if (c.lamps && lights && (housesDrawn || L.roads)) {
        // Beyond the buildings' meshes, estimate how many lamps the missing buildings would hide.
        const lampLighting = housesDrawn ? lampLights : farLampLights;
        renderer.drawLights(c.lamps.vao, c.lamps.count, c.offset, view, proj, camPos, lampSize(pointSize), true, 'points', undefined, lampLighting);
      }
      if (c.beacons && lights && mastsOn) {
        renderer.drawLights(c.beacons.vao, c.beacons.count, c.offset, view, proj, camPos, pointSize, true);
      }
      if (c.bridgeBeacons && lights && this.shows(STRUCTURE.BRIDGE)) {
        renderer.drawLights(c.bridgeBeacons.vao, c.bridgeBeacons.count, c.offset, view, proj, camPos, pointSize, true, 'points', undefined, buildingLights);
      }
      // Cables fade by their own distance, so crossing a tile's LOD boundary does not cut a span.
      const wireRange = detail.wireRadiusM;
      if (slant - c.radius < wireRange) {
        if (c.wires && (this.shows(STRUCTURE.POWER) || this.shows(STRUCTURE.LIFT))) {
          renderer.drawWires(c.wires.vao, c.wires.count, c.offset, view, proj, camPos, wireRange, fogStart, fogEnd);
        }
        if (c.railWires && L.roads && this.shows(STRUCTURE.RAIL_INFRASTRUCTURE)) {
          renderer.drawWires(c.railWires.vao, c.railWires.count, c.offset, view, proj, camPos, wireRange, fogStart, fogEnd);
        }
      }
      if (c.trees) {
        const horizontal = Math.hypot(dx, dz);
        const levels = treeLevels(c, camPos, horizontal);
        const detailed = (levels & TREE_TILE.sprays) && !renderer.orthoFar && !renderer.wire;
        const nearest = horizontal - c.radius * 0.71;
        for (const t of c.trees) {
          if (t.type !== INSTANCE.TURBINE && nearest >= (t.detail ? this.treeRange : detail.treeRadiusM)) continue;
          if (renderer.cityFlight && t.type === INSTANCE.AC) continue;
          if (slant - c.radius * 0.71 > (PROP_DETAIL_M[t.type] ?? Infinity) * detail.propScale || !this.showsProp(t.type) || this.lined(t.type)) continue;
          const n = thinned(t, c, camPos);
          const meshes = t.detail && detailed
            ? this.treeBatch.prepare(this.gl, t.detail, n, c.offset, camPos, this.planes, detail.treeDetailScale) : undefined;
          const proxy = levels & TREE_TILE.proxy ? TREE_PROXY_MESHES[t.type] : undefined;
          const vertices = proxy && !(levels & TREE_TILE.low) ? 0 : t.vertexCount;
          renderer.drawTrees(t.vao, n, t.first, vertices, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd, t.type, thinRun(t),
            meshes, detail.treeDetailScale, proxy, t.detail ? this.treeRange : undefined);
        }
      }
      if (c.lights && L.lights) {
        if (c.lights.bounds.intersects(this.planes, c.offset, camPos, undefined, AIRFIELD_LIGHT_DETAIL_M)) {
          renderer.drawLights(c.lights.fixtureVao, c.lights.count, c.offset, view, proj, camPos, pointSize, lights, 'airfieldFixtures', undefined, airfieldLighting);
        }
        if (lights) {
          renderer.drawLights(c.lights.vao, c.lights.count, c.offset, view, proj, camPos, pointSize, true, 'airfieldPoints', undefined, airfieldLighting);
        }
      }
    }
    // Blend both sleeper patterns through a turnout without either one writing depth.
    // Steel follows the sleepers and blends against their colour.
    if (L.roads) {
      renderer.roads = true;
      for (const c of this.renderList) {
        if (!c.sleepers || !drawsOsmDetail(c, camPos, detail.houseRadiusM)) continue;
        renderer.drawWorld((c.mediumSurfaces && c.sleepers.medium) || c.sleepers, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd, 0, false, true);
      }
      for (const c of this.renderList) {
        if (!c.rails || !drawsOsmDetail(c, camPos, detail.houseRadiusM)) continue;
        renderer.drawWorld((c.mediumSurfaces && c.rails.medium) || c.rails, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd, 0, false, true);
      }
      renderer.roads = false;
      for (const c of this.renderList) {
        if (!c.apronPaint || !drawsOsmDetail(c, camPos, detail.houseRadiusM)) continue;
        renderer.drawWorld((c.mediumSurfaces && c.apronPaint.medium) || c.apronPaint, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd, 0, false, true);
      }
    }
    if (L.roads) this.drawTraffic(renderer, view, proj, camPos, sunDir, fogStart, fogEnd, lights, pointSize);
    // greenhouse glass, last: see-through over the ground, the frame and the plants behind it, the
    // sun glinting off it (WORLD_FS uGloss); near tiles only, like the buildings it belongs to
    renderer.opacity = GREENHOUSE.OPACITY;
    renderer.gloss = 1;
    for (const c of this.renderList) {
      if (!c.gmesh || !buildingsOn) continue;
      if (drawsOsmDetail(c, camPos, detail.houseRadiusM)) renderer.drawWorld(c.gmesh, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd);
    }
    renderer.opacity = 1;
    renderer.gloss = 0;
    renderer.rimWeight = houseRim;
  }

  /** Draw after opaque scenery, including clouds, so the lights can test against its depth. */
  drawLighthouseLights(
    renderer: Renderer, view: mat4, proj: mat4, camPos: vec3, pointSize: number, seconds: number,
  ): void {
    if (!this.layers.lights || !this.shows(STRUCTURE.LIGHTHOUSE)) return;
    for (const c of this.renderList) {
      if (!c.flashes || !c.flashData) continue;
      // Use the same clock and tile-local eye for the beam and its distant flash.
      const ex = camPos[0] - c.offset[0], ez = camPos[2] - c.offset[2];
      const cy = Math.cos(c.offset[3]), sy = Math.sin(c.offset[3]);
      const x = ex * cy + ez * sy, z = -ex * sy + ez * cy;
      const room = c.flashData.length / FLASH_STRIDE;
      if (this.flashOut.length < room * 4) this.flashOut = new Float32Array(room * 4);
      if (renderer.orthoFar === 0) {
        const beamRoom = room * LIGHTHOUSE.MAX_FLASHES * LIGHTHOUSE_BEAM_STRIDE;
        if (this.lighthouseBeamOut.length < beamRoom) this.lighthouseBeamOut = new Float32Array(beamRoom);
        const beams = lighthouseBeams(c.flashData, seconds, [x, camPos[1] - c.offset[1], z], this.lighthouseBeamOut);
        if (beams > 0) renderer.drawLighthouseBeams(this.lighthouseBeamOut, beams, c.offset, view, proj, camPos);
      }
      const lit = litFlashes(c.flashData, seconds, this.flashOut, [x, z]);
      if (lit > 0) {
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, c.flashes.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.flashOut, 0, lit * 4);
        renderer.drawLights(c.flashes.vao, lit, c.offset, view, proj, camPos, pointSize * FLASH_SIZE, true);
      }
    }
  }

  /**
   * The buildings and, near the ground, the trees into the sun's shadow map (renderer.beginShadows):
   * every tile shown over the box, not only those in view. The buildings' core (no doors, parapets
   * or roof details) is enough for their shadows.
   */
  drawShadows(renderer: Renderer, camPos: vec3): void {
    const smallProps = renderer.shadowTexel <= SHADOW_PROP_TEXEL_M;
    for (const c of this.shownList) {
      // what stands in the tile, from its lowest foot to its highest top
      if (c.yMin === undefined || c.yMax === undefined) continue;
      if (!renderer.shadowSees(c.centerEnu[0], c.centerEnu[2], c.radius * 0.71, c.yMin - curvatureDrop(c, camPos), c.yMax)) continue;
      for (const h of this.houseParts(c, !c.bcore, renderer.cityFlight)) renderer.shadowMesh(h, c.offset);
      if (!c.trees) continue;
      const horizontal = Math.hypot(camPos[0] - c.centerEnu[0], camPos[2] - c.centerEnu[2]);
      const levels = treeLevels(c, camPos, horizontal);
      const detailed = (levels & TREE_TILE.sprays) && !renderer.orthoFar && !renderer.wire;
      const slant = slantTo(c, camPos) - c.radius * 0.71;
      for (const t of c.trees) {
        if (t.detail && horizontal - c.radius * 0.71 >= this.treeRange) continue;
        if (!t.detail && !smallProps && t.type !== INSTANCE.TURBINE) continue;
        if (renderer.cityFlight && t.type === INSTANCE.AC) continue;
        if (slant > (PROP_DETAIL_M[t.type] ?? Infinity) * detail.propScale || !this.showsProp(t.type) || this.lined(t.type)) continue;
        const n = thinned(t, c, camPos);
        const meshes = t.detail && detailed
          ? this.treeBatch.prepare(this.gl, t.detail, n, c.offset, camPos, renderer.shadowFrustum, detail.treeDetailScale) : undefined;
        const proxy = levels & TREE_TILE.proxy ? TREE_PROXY_MESHES[t.type] : undefined;
        const vertices = proxy && !(levels & TREE_TILE.low) ? 0 : t.vertexCount;
        renderer.shadowTrees(t.vao, n, t.first, vertices, c.offset, t.type, thinRun(t), meshes, detail.treeDetailScale, proxy,
          t.detail ? this.treeRange : undefined);
      }
    }
  }

  setTreeDensity(density: number): void {
    if (this.treeDensity === density) return;
    this.treeDensity = density;
    if (this.chunks.size) this.invalidate();
  }

  /** Drop one tile (or all with no argument): it is requested again when the terrain wants it. */
  invalidate(tile?: Tile): void {
    for (const [key, c] of this.chunks) {
      if (tile && key !== `${tile.z}/${tile.x}/${tile.y}`) continue;
      this.queue.cancel(key);
      this.dispose(c);
      this.chunks.delete(key);
      this.readyFired.delete(key);
    }
    if (!tile) {
      this.readyFired.clear();
      for (const worker of this.workers) worker.reset();
    }
  }

  disposeAll(): void {
    this.invalidate();
  }
}
