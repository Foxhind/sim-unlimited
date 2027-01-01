import { bindWaterDistances } from './water-vertices';
import { mat4, vec3, vec4 } from 'gl-matrix';
import { type UploadQueue, QueueEvictedError, RequestQueue, tileWorkerCount } from '../engine/queue';
import type { GrassSurface, Mesh, Renderer } from '../engine/renderer';
import { GRASS_BLADE_REACH_M, GRASS_MAX_HEIGHT_M, GRASS_RANGE_M, VEGETATION_ATTR } from '../engine/grass';
import { SLOPE_ASPECT_ATTR } from '../engine/palette';
import { bindIndex } from '../engine/indexed';
import { must } from '../engine/gl';
import { NEUTRAL_GRADE, type ColourGrade } from './landsat-process';
import { CROP_ROWS_ATTR, CROP_ROWS_SIZE } from './crop-rows';
import { uploadCropEdges } from './crop-edges';
import { bindGroundTransitions } from './ground-vertices';
import type { MeshResponse, TileRequest } from '../workers/terrain.worker';
import type { OsmTerrainSource } from './osm-source';
import type { PlantSoundMaps } from './sound-map';
import { TileWorker } from './tile-worker';
import { SHADOW_TERRAIN_TOL_M } from './far-lod';
import { frustumPlanes, GeometryBounds, type WaterBounds, waterBounds, WATER_REFLECTION_M } from './geometry-bounds';
import {
  enuToLatLon,
  frameYaw,
  latLonToEnu,
  tileBounds,
  tileCenter,
  tileForLatLon,
  tileSizeMeters,
  type LatLon,
  type Tile,
} from './geodesy';
import { DETAIL_Z, detail as detailProfile, FULL_DETAIL, MIN_DETAIL_RADIUS_M } from './detail';

export { frustumPlanes } from './geometry-bounds';

export const MIN_Z = 8;
export const MAX_Z = 14;
export const VIEW_RADIUS_M = 90000;
export const REBASE_DISTANCE_M = 5000;
const LOD_FACTOR = 1.7;
const ALT_WEIGHT = 1.5;
const UNLOAD_DELAY_MS = 10000;
const RETRY_DELAY_MS = 5000;
const REBUILD_SUFFIX = '#rebuild';
/**
 * Two tile variants: coarse terrain without OSM (z8–z13 by distance) and detailed z14 terrain
 * with OSM, used within this slant distance of the camera (the full profile's: detail.ts sets it at
 * run time, shorter with reduced detail).
 */
export const DETAIL_RADIUS_M = FULL_DETAIL.detailRadiusM;
export { DETAIL_Z } from './detail';

/** Work-lattice resolution on which terrain contours are traced (not the mesh density). */
export const TERRAIN_GRID = 64;

/** the same lattice at every zoom (tuned in the terrain inspector) */
export function gridForZoom(_z: number): number {
  return TERRAIN_GRID;
}

function horizontalDistance(a: LatLon, b: LatLon): number {
  const [e, n] = latLonToEnu(a, b.lat, b.lon, 0);
  return Math.hypot(e, n);
}

export function tilePriority(center: vec3, camera: vec3): number {
  const dx = center[0] - camera[0];
  const dz = center[2] - camera[2];
  return dx * dx + dz * dz;
}

/**
 * Quadtree chunked LOD. Coarse levels (up to z13) subdivide while the distance metric (horizontal
 * distance plus weighted altitude, minimized over camera and velocity lookahead) is below
 * LOD_FACTOR × tile size; detailed z14 tiles (with OSM) are used exactly where a tile comes
 * within DETAIL_RADIUS_M slant distance (nearest point of the tile, altitude included).
 */
export function selectLeaves(
  cam: LatLon, alt: number, lookahead?: LatLon, split?: ReadonlySet<string>, standby?: Tile[],
): Tile[] {
  const leaves: Tile[] = [];
  const degLat = VIEW_RADIUS_M / 111320;
  const degLon = degLat / Math.max(0.2, Math.cos((cam.lat * Math.PI) / 180));
  const n = 2 ** MIN_Z;
  const x0 = Math.floor(((cam.lon - degLon + 180) / 360) * n);
  const x1 = Math.floor(((cam.lon + degLon + 180) / 360) * n);
  const y0 = Math.max(0, tileForLatLon(cam.lat + degLat, cam.lon, MIN_Z).y - 1);
  const y1 = Math.min(n - 1, tileForLatLon(cam.lat - degLat, cam.lon, MIN_Z).y + 1);

  const visit = (t: Tile, normal = true): void => {
    const center = tileCenter(t);
    const size = tileSizeMeters(t);
    let d = horizontalDistance(cam, center);
    if (lookahead) d = Math.min(d, horizontalDistance(lookahead, center));
    const metric = Math.hypot(d, alt * ALT_WEIGHT);
    // nearest point of the tile (camera or lookahead), slant with the altitude
    const b = tileBounds(t);
    const near = (p: LatLon) => horizontalDistance(p, {
      lat: Math.max(b.south, Math.min(b.north, p.lat)),
      lon: Math.max(b.west, Math.min(b.east, p.lon)),
    });
    const dn = lookahead ? Math.min(near(cam), near(lookahead)) : near(cam);
    const detail = Math.hypot(dn, alt) < detailProfile.detailRadiusM;
    const refine = detail ? t.z < DETAIL_Z : t.z < DETAIL_Z - 1 && metric < size * LOD_FACTOR;
    if (refine || split?.has(`${t.z}/${t.x}/${t.y}`)) {
      // Keep the ordinary LOD ready for the first frame after the departure override ends.
      if (!refine && normal) standby?.push(t);
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        visit({ z: t.z + 1, x: (t.x * 2 + dx) % (2 ** (t.z + 1)), y: t.y * 2 + dy }, normal && refine);
      }
    } else {
      leaves.push(t);
    }
  };

  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      visit({ z: MIN_Z, x: ((x % n) + n) % n, y });
    }
  }
  return leaves;
}

/**
 * Which tiles to draw for a set of leaves: each leaf, or while it is not ready its nearest ready
 * ancestor. A tile that stands in for one leaf covers its whole area, so its descendants that are
 * ready for other leaves are not drawn with it (`drawn: false`) — no overlap, no mixed variants.
 */
export function shownTiles(leaves: Tile[], ready: (t: Tile) => boolean): Array<{ tile: Tile; drawn: boolean }> {
  const shown = new Map<string, Tile>();
  for (const leaf of leaves) {
    for (let t: Tile | undefined = leaf; t; t = t.z > MIN_Z ? { z: t.z - 1, x: t.x >> 1, y: t.y >> 1 } : undefined) {
      if (ready(t)) {
        shown.set(`${t.z}/${t.x}/${t.y}`, t);
        break;
      }
    }
  }
  return [...shown.values()].map((t) => {
    let covered = false;
    for (let z = t.z - 1; z >= MIN_Z && !covered; z--) covered = shown.has(`${z}/${t.x >> (t.z - z)}/${t.y >> (t.z - z)}`);
    return { tile: t, drawn: !covered };
  });
}

/**
 * Edges of a drawn tile (bits 1 n, 2 s, 4 w, 8 e) whose neighbour is drawn coarser. Only an edge
 * on the parent's boundary can be one: across the other two lies a sibling or its descendants.
 */
export function coarseEdges(t: Tile, drawn: (key: string) => boolean): number {
  const n = 2 ** t.z;
  let mask = 0;
  [[0, -1], [0, 1], [-1, 0], [1, 0]].forEach(([dx, dy], e) => {
    if (e < 2 ? (t.y % 2 === 0) !== (e === 0) : (t.x % 2 === 0) !== (e === 2)) return;
    const y = t.y + dy;
    if (y < 0 || y >= n) return;
    const x = (t.x + dx + n) % n;
    for (let z = t.z - 1; z >= MIN_Z; z--) {
      if (drawn(`${z}/${x >> (t.z - z)}/${y >> (t.z - z)}`)) {
        mask |= 1 << e;
        return;
      }
    }
  });
  return mask;
}

export function sphereInFrustum(planes: Float32Array[], center: vec3, radius: number): boolean {
  for (const p of planes) {
    if (p[0] * center[0] + p[1] * center[1] + p[2] * center[2] + p[3] < -radius) return false;
  }
  return true;
}

export type ChunkStatus = 'pending' | 'ready' | 'error';

/** a tile's heights are taken this much wider for its shadow, m: its stitched edges (the morph) and skirts (drawShadows) */
const SHADOW_HEIGHT_PAD_M = 30;
const EARTH_R_M = 6371000;

export interface Chunk {
  tile: Tile;
  key: string;
  grid: number;
  status: ChunkStatus;
  terrainSource?: OsmTerrainSource;
  mesh?: Mesh;
  /** vertices drawn near (ground and skirts) and far (also road and rail faces); undefined: all of the mesh */
  nearCount?: number;
  farCount?: number;
  /** the far ring's thinned faces (far-lod.ts): a run of the index after the mesh's own, drawn far in place of the first farCount */
  lodFirst?: number;
  lodCount?: number;
  shadowMesh?: Mesh;
  plants?: PlantSoundMaps;
  grass?: { mesh: Mesh; bounds: GeometryBounds };
  bounds?: GeometryBounds;
  water?: WaterBounds;
  buffers: WebGLBuffer[];
  vao?: WebGLVertexArrayObject;
  /** xyz: tile centre in the world; w: yaw of the tile frame (see frameYaw) */
  offset: vec4;
  centerEnu: vec3;
  /** edges stitched to a coarser neighbour this frame (see coarseEdges) */
  coarse: number;
  radius: number;
  /** the lowest and highest vertex of its mesh, m (the tile's frame: world heights before the curvature drop) */
  yMin?: number;
  yMax?: number;
  lastUsed: number;
  lastAttempt: number;
  /**
   * a newer mesh is being built (rebuild): the old one stays drawn where the tile is already shown,
   * so its family does not fall back to the coarse parent for the build
   */
  stale?: number;
  /**
   * a z14 tile whose OSM is not ready yet: not built until it is (update's detailReady). It is not
   * drawn without its OSM anyway (its parent stands in), and once that is in, the OSM worker has left
   * this mesh, built on its own surface, in the cache (osm.worker): built meanwhile it was built twice
   */
  awaitingDetail?: boolean;
}

/** the lowest and highest y of a mesh's vertices (pos + normal, 24 bytes each); [0, 0] of an empty one */
export function heightRange(vertices: ArrayBuffer): [number, number] {
  const v = new Float32Array(vertices);
  if (v.length < 6) return [0, 0];
  let lo = Infinity, hi = -Infinity;
  for (let i = 1; i < v.length; i += 6) {
    if (v[i] < lo) lo = v[i];
    if (v[i] > hi) hi = v[i];
  }
  return [lo, hi];
}

/** how far the Earth's curve lowers the farthest point of a tile as the shaders draw it (wp.y −= r² / 2R), m */
export function curvatureDrop(c: { centerEnu: vec3; radius: number }, camPos: vec3): number {
  const d = Math.hypot(camPos[0] - c.centerEnu[0], camPos[2] - c.centerEnu[2]) + c.radius;
  return (d * d) / (2 * EARTH_R_M);
}

export function slantTo(c: { centerEnu: vec3 }, camPos: vec3): number {
  return Math.hypot(camPos[0] - c.centerEnu[0], camPos[2] - c.centerEnu[2], camPos[1]);
}

type TilePlacement = Pick<Chunk, 'tile' | 'centerEnu' | 'offset' | 'radius'>;

/** Keep ribbons and structures on loaded tiles intersecting the nearby detail radius.
 * Beyond that inner radius, keep the centre-based cutoff to bound geometry in the outer rings. */
export function drawsOsmDetail(c: TilePlacement, camPos: vec3, radius: number): boolean {
  const dx = camPos[0] - c.centerEnu[0], dz = camPos[2] - c.centerEnu[2];
  const y2 = camPos[1] ** 2;
  if (dx * dx + dz * dz + y2 < radius ** 2) return true;
  const inner2 = Math.min(radius, MIN_DETAIL_RADIUS_M) ** 2;
  if (c.tile.z !== DETAIL_Z || y2 >= inner2) return false;
  const cos = Math.cos(c.offset[3]), sin = Math.sin(c.offset[3]);
  const half = c.radius * 0.5;
  const nearX = Math.max(0, Math.abs(dx * cos + dz * sin) - half);
  const nearZ = Math.max(0, Math.abs(dz * cos - dx * sin) - half);
  return nearX * nearX + nearZ * nearZ + y2 < inner2;
}

/** How many vertices of a tile to draw: `nearCount` with detailed OSM, `farCount` beyond. */
export function drawnCount(c: TilePlacement & Pick<Chunk, 'mesh' | 'nearCount' | 'farCount'>, camPos: vec3, osmRadius: number): number {
  const all = c.mesh?.vertexCount ?? 0;
  return (drawsOsmDetail(c, camPos, osmRadius) ? c.nearCount : c.farCount) ?? all;
}

/**
 * The run of a tile's mesh to draw: its first `nearCount` within `osmRadius` of the camera; beyond,
 * the far ring's thinned faces (lodFirst, lodCount) where it has them, else its first `farCount`
 */
export function drawnRun(c: TilePlacement & Pick<Chunk, 'mesh' | 'nearCount' | 'farCount' | 'lodFirst' | 'lodCount'>, camPos: vec3, osmRadius: number): Mesh {
  const mesh = c.mesh!;
  if (drawsOsmDetail(c, camPos, osmRadius)) return { ...mesh, vertexCount: c.nearCount ?? mesh.vertexCount };
  if (c.lodFirst !== undefined && c.lodCount) return { ...mesh, first: c.lodFirst, vertexCount: c.lodCount };
  return { ...mesh, vertexCount: c.farCount ?? mesh.vertexCount };
}

export interface CameraWorld {
  /** ENU meters relative to manager origin: [east, up, -north] */
  pos: vec3;
  latLon: LatLon;
  alt: number;
  velocity: vec3;
}

export class ChunkManager {
  readonly chunks = new Map<string, Chunk>();
  origin: LatLon;
  renderList: Chunk[] = [];
  /** every tile shown this frame, in view or not (one level of detail per place): the shadow casters */
  private shownList: Chunk[] = [];
  /** stitch the edges of tiles to coarser neighbours (off in the overview tool to see the raw seams) */
  stitch = true;
  /** Landsat colour correction for tiles built from now on (relief inspector; invalidate() to rebuild) */
  grade: ColourGrade = NEUTRAL_GRADE;
  /** Keep editable area colours for the editor's shader. */
  liveAreaColours = false;
  /** Source snapshot of the OSM mesh paired with a detailed terrain tile. */
  osmTerrainSource?: (key: string) => OsmTerrainSource | undefined;
  grassEnabled = false;
  /** z14 leaves wanted this frame: the detailed tiles whose OSM must load */
  detailTiles: Tile[] = [];
  /** z14 tiles drawn this frame (terrain and OSM both ready): only these show their OSM */
  shownDetail = new Set<string>();
  /** two tiles in flight per worker */
  private queue: RequestQueue;
  private workers: TileWorker<TileRequest, MeshResponse>[] = [];
  private rr = 0;
  private vp = mat4.create();
  private planes: Float32Array[] = [];
  private requestFrom = vec3.create();

  constructor(private gl: WebGL2RenderingContext, origin: LatLon, workerCount = tileWorkerCount()) {
    this.origin = origin;
    this.queue = new RequestQueue(2 * workerCount);
    for (let i = 0; i < workerCount; i++) {
      this.workers.push(new TileWorker(() => new Worker(new URL('../workers/terrain.worker.ts', import.meta.url), { type: 'module' })));
    }
  }

  set uploads(queue: UploadQueue) {
    this.queue.uploads = queue;
  }

  get stats(): { chunks: number; pending: number; drawCalls: number; gpuBuffers: number } {
    let pending = 0;
    let gpuBuffers = 0;
    for (const c of this.chunks.values()) {
      if (c.status === 'pending') pending++;
      gpuBuffers += c.buffers.length;
    }
    return { chunks: this.chunks.size, pending, drawCalls: this.renderList.length, gpuBuffers };
  }

  /** Rebase when the camera drifts >5 km: offsets become uniforms again, buffers untouched. */
  rebaseIfNeeded(cam: CameraWorld): boolean {
    const dist = Math.hypot(cam.pos[0], cam.pos[2]);
    if (!(dist >= REBASE_DISTANCE_M)) return false; // also guards NaN
    this.origin = cam.latLon;
    cam.pos[0] = 0;
    cam.pos[2] = 0;
    for (const c of this.chunks.values()) this.refreshOffset(c);
    return true;
  }

  private refreshOffset(c: Chunk): void {
    const center = tileCenter(c.tile);
    const [e, n] = latLonToEnu(this.origin, center.lat, center.lon, 0);
    vec3.set(c.centerEnu, e, 0, -n);
    vec4.set(c.offset, e, 0, -n, frameYaw(this.origin, center));
  }

  /**
   * `detailReady(key)` says whether the OSM of a z14 tile is loaded: a detailed tile is shown only
   * with all its data; until then its coarse ancestor stands in, and a tile shown whole is never
   * drawn together with parts of itself. Returns whether the normal LOD can resume after departure.
   */
  update(
    cam: CameraWorld, view: mat4, proj: mat4, now: number, detailReady: (key: string) => boolean = () => true,
    eye = cam.pos, split?: ReadonlySet<string>,
  ): boolean {
    mat4.multiply(this.vp, proj, view);
    this.planes = frustumPlanes(this.vp);

    const speed = vec3.length(cam.velocity);
    const lookahead =
      speed > 20
        ? (() => {
            const ahead = vec3.scaleAndAdd(vec3.create(), cam.pos, cam.velocity, 8);
            const ll = this.enuToLatLon(ahead);
            return ll;
          })()
        : undefined;

    const standby: Tile[] = [];
    const leaves = selectLeaves(cam.latLon, cam.alt, lookahead, split, standby);
    this.detailTiles = leaves.filter((t) => t.z === DETAIL_Z);
    // every detailed tile also loads its coarse parent: it stands in until the detail is complete
    const wanted = [...leaves];
    const parents = new Set<string>();
    for (const t of this.detailTiles) {
      const p = { z: t.z - 1, x: t.x >> 1, y: t.y >> 1 };
      const k = `${p.z}/${p.x}/${p.y}`;
      if (!parents.has(k)) { parents.add(k); wanted.push(p); }
    }
    // The immediate parents were already requested above.
    for (const t of standby) if (t.z < DETAIL_Z - 1) wanted.push(t);
    vec3.copy(this.requestFrom, cam.pos);
    this.queue.updateTileBudget(wanted.length, (key) => {
      const tileKey = key.endsWith(REBUILD_SUFFIX) ? key.slice(0, -REBUILD_SUFFIX.length) : key;
      const c = this.chunks.get(tileKey)!;
      return tilePriority(c.centerEnu, this.requestFrom);
    });
    const needed = new Set<string>();
    this.queue.submitBatch(() => {
      for (const tile of wanted) {
        const key = `${tile.z}/${tile.x}/${tile.y}`;
        needed.add(key);
        let chunk = this.chunks.get(key);
        const terrainSource = tile.z === DETAIL_Z ? this.osmTerrainSource?.(key) : undefined;
        if (chunk && terrainSource !== undefined && (chunk.terrainSource === undefined || chunk.terrainSource?.ts !== terrainSource?.ts)) {
          if (chunk.awaitingDetail) chunk.terrainSource = terrainSource;
          else {
            // Keep a terrain mesh built before OSM arrived out of the detailed render pass.
            this.invalidate(tile);
            chunk = undefined;
          }
        }
        if (chunk?.status === 'error' && now - chunk.lastAttempt > RETRY_DELAY_MS) {
          // imagery or DEM was unreachable: try again
          this.chunks.delete(key);
          chunk = undefined;
        }
        if (!chunk) {
          chunk = {
            tile,
            key,
            grid: gridForZoom(tile.z),
            status: 'pending',
            terrainSource,
            buffers: [],
            offset: vec4.create(),
            centerEnu: vec3.create(),
            coarse: 0,
            radius: tileSizeMeters(tile),
            lastUsed: now,
            lastAttempt: now,
          };
          this.refreshOffset(chunk);
          this.chunks.set(key, chunk);
          if (tile.z === DETAIL_Z && !detailReady(key)) chunk.awaitingDetail = true;
          else this.request(chunk);
        } else if (chunk.awaitingDetail && detailReady(key)) {
          chunk.awaitingDetail = undefined;
          this.request(chunk);
        }
        if (chunk.status === 'ready') chunk.lastUsed = now;
      }
    });

    // render leaves, falling back to the nearest ready ancestor while children load; a z14 leaf
    // is ready only with its OSM. A tile shown whole hides any of its descendants shown too.
    const seen = new Set<string>();
    const list: Chunk[] = [];
    // a tile being rebuilt keeps its place if it was drawn last frame; one not drawn yet waits for its new mesh
    const drawnBefore = new Set(this.shownList.map((c) => c.key));
    const isReady = (t: Tile) => {
      const c = this.chunks.get(`${t.z}/${t.x}/${t.y}`);
      return c?.status === 'ready' && (!c.stale || drawnBefore.has(c.key)) && (t.z !== DETAIL_Z || detailReady(c.key));
    };
    for (const { tile: t, drawn } of shownTiles(leaves, isReady)) {
      const c = this.chunks.get(`${t.z}/${t.x}/${t.y}`)!;
      seen.add(c.key); // keep loaded either way
      c.lastUsed = now;
      if (drawn) list.push(c);
    }
    const drawnKeys = new Set(list.map((c) => c.key));
    for (const c of list) c.coarse = coarseEdges(c.tile, (k) => drawnKeys.has(k));
    this.shownDetail = new Set(list.filter((c) => c.tile.z === DETAIL_Z).map((c) => c.key));

    this.shownList = list;
    this.renderList = list.filter((c) => c.bounds?.intersects(this.planes, c.offset, eye) ?? true);

    for (const [key, c] of this.chunks) {
      if (needed.has(key) || seen.has(key)) {
        // A rebuild evicted before it started can be queued again while its mesh is still needed.
        if (c.stale && !this.queue.has(`${key}${REBUILD_SUFFIX}`)) this.rebuild(c.tile);
      } else if (now - c.lastUsed > UNLOAD_DELAY_MS) {
        this.queue.cancel(key);
        this.queue.cancel(`${key}${REBUILD_SUFFIX}`);
        this.dispose(c);
        this.chunks.delete(key);
      }
    }
    return standby.every(isReady);
  }

  private enuToLatLon(p: vec3): LatLon {
    return enuToLatLon(this.origin, p[0], -p[2], p[1]);
  }

  private request(chunk: Chunk): void {
    chunk.lastAttempt = performance.now();
    void this.queue
      .submit(chunk.key, tilePriority(chunk.centerEnu, this.requestFrom), () => this.buildInWorker(chunk), (data) => this.upload(chunk, data))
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

  private buildInWorker(chunk: Chunk): Promise<MeshResponse> {
    const slot = this.workers[this.rr++ % this.workers.length];
    return slot.request({ type: 'tile', drawLayout: true, tile: chunk.tile, grid: chunk.grid, grade: this.grade, liveAreaColours: this.liveAreaColours, terrainSource: chunk.terrainSource });
  }

  private upload(chunk: Chunk, data: MeshResponse): void {
    if (this.chunks.get(chunk.key) !== chunk) return; // unloaded (or replaced) while in flight
    const gl = this.gl;
    const vao = must(gl.createVertexArray(), 'chunk VAO');
    gl.bindVertexArray(vao);
    const vb = must(gl.createBuffer(), 'chunk vertices');
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    const rb = must(gl.createBuffer(), 'chunk ramps');
    gl.bindBuffer(gl.ARRAY_BUFFER, rb);
    gl.bufferData(gl.ARRAY_BUFFER, data.ramps, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, 4, 0); // Uint32 face colours (palette.ts)
    chunk.buffers = [vb, rb];
    for (const [location, size, stream, label] of [
      [5, 2, data.morph, 'morph'], [CROP_ROWS_ATTR, CROP_ROWS_SIZE, data.cropRows, 'crop rows'],
    ] as const) {
      if (!stream) continue;
      const buffer = must(gl.createBuffer(), `chunk ${label}`);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, stream, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, size * 4, 0);
      chunk.buffers.push(buffer);
    }
    if (data.vegetation) {
      const buffer = must(gl.createBuffer(), 'terrain vegetation');
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.vegetation, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(VEGETATION_ATTR);
      gl.vertexAttribPointer(VEGETATION_ATTR, 1, gl.UNSIGNED_BYTE, false, 1, 0);
      chunk.buffers.push(buffer);
    }
    if (data.slopeAspect) {
      const buffer = must(gl.createBuffer(), 'terrain slope aspect');
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.slopeAspect, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(SLOPE_ASPECT_ATTR);
      gl.vertexAttribPointer(SLOPE_ASPECT_ATTR, 1, gl.BYTE, true, 1, 0);
      chunk.buffers.push(buffer);
    }
    if (data.transitions) chunk.buffers.push(bindGroundTransitions(gl, data.transitions));
    if (data.waterDistances) chunk.buffers.push(bindWaterDistances(gl, data.waterDistances));
    const ib = bindIndex(gl, vao, data.index);
    if (ib) chunk.buffers.push(ib);
    gl.bindVertexArray(null);
    chunk.vao = vao;
    [chunk.yMin, chunk.yMax] = heightRange(data.vertices);
    const bounds = new GeometryBounds();
    bounds.includeVertices(data.vertices, 6, data.morph);
    chunk.bounds = bounds;
    chunk.water = waterBounds(data.vertices, data.ramps);
    // The full mesh comes first, then the optional far, grass and shadow runs of the same index.
    const shadowCount = data.shadowCount ?? 0;
    const grassCount = data.grassCount ?? 0;
    const shadowFirst = (ib ? data.index! : data.ramps).byteLength / 4 - shadowCount;
    const grassFirst = shadowFirst - grassCount;
    chunk.plants = data.plants;
    // The compact city shader has no shore or dune mask. Keep it for inland tiles.
    const citySurface = !data.waterDistances && !data.dunes && (!chunk.water || data.nearCount !== undefined);
    chunk.mesh = { vao, citySurface, cells: data.cells, vertexCount: data.lodFirst ?? grassFirst };
    if (data.cropEdges) chunk.mesh.cropEdges = uploadCropEdges(gl, new Float32Array(data.cropEdges));
    chunk.shadowMesh = shadowCount > 0 ? { vao, cells: data.cells, first: shadowFirst, vertexCount: shadowCount } : undefined;
    if (this.grassEnabled && grassCount && data.index) {
      const v = new Float32Array(data.vertices);
      const indices = new Uint32Array(data.index, grassFirst * 4, grassCount);
      const morph = data.morph && new Float32Array(data.morph);
      const bounds = new GeometryBounds();
      for (const j of indices) {
        const k = j * 6;
        const dy = morph?.[j * 2] ?? 0;
        bounds.include(v[k], v[k + 1], v[k + 2], GRASS_BLADE_REACH_M, 0.05 + Math.max(0, -dy), GRASS_MAX_HEIGHT_M + Math.max(0, dy));
      }
      chunk.grass = { mesh: { vao, cells: data.cells, first: grassFirst, vertexCount: grassCount, cropEdges: chunk.mesh.cropEdges }, bounds };
    }
    chunk.nearCount = data.nearCount;
    chunk.farCount = data.farCount;
    chunk.lodFirst = data.lodCount ? data.lodFirst : undefined;
    chunk.lodCount = data.lodCount || undefined;
    chunk.status = 'ready';
  }

  private dispose(chunk: Chunk): void {
    const gl = this.gl;
    for (const b of chunk.buffers) gl.deleteBuffer(b);
    if (chunk.vao) gl.deleteVertexArray(chunk.vao);
    if (chunk.mesh?.cropEdges) gl.deleteTexture(chunk.mesh.cropEdges);
    chunk.buffers = [];
    chunk.mesh = undefined;
    chunk.shadowMesh = undefined;
    chunk.grass = undefined;
    chunk.plants = undefined;
    chunk.bounds = undefined;
    chunk.water = undefined;
    chunk.vao = undefined;
  }

  /**
   * `osmRadius`: within it (slant, as osm-manager.draw measures) a tile draws only its ground,
   * beyond it also its road and rail faces; the water faces are never drawn here (the OSM
   * water mesh is). Undefined: every tile draws its whole mesh (no OSM drawn over it).
   */
  draw(renderer: Renderer, view: mat4, proj: mat4, camPos: vec3, sunDir: vec3, fogStart: number, fogEnd: number, osmRadius?: number): void {
    renderer.speckle = true;
    for (const c of this.renderList) {
      if (!c.mesh) continue;
      const mesh = osmRadius === undefined ? c.mesh : drawnRun(c, camPos, osmRadius);
      if (!renderer.waterInView && c.water?.intersects(this.planes, c.offset, camPos, undefined, WATER_REFLECTION_M)) {
        renderer.waterLevel = c.offset[1] + c.water.level;
      }
      renderer.drawWorld(mesh, c.offset, view, proj, camPos, sunDir, fogStart, fogEnd, this.stitch ? c.coarse : 0);
    }
    renderer.speckle = false;
  }

  *grassSurfaces(eye: vec3, drapedCovers?: Iterable<GrassSurface>): IterableIterator<GrassSurface> {
    for (const c of this.shownList) {
      if (c.grass?.bounds.intersects(this.planes, c.offset, eye, undefined, GRASS_RANGE_M)) {
        yield { mesh: c.grass.mesh, offset: c.offset, coarse: this.stitch ? c.coarse : 0 };
      }
    }
    if (drapedCovers) yield* drapedCovers;
  }

  /**
   * The terrain into the sun's shadow map (renderer.beginShadows): every tile shown whose relief,
   * between its lowest and highest vertex, may shade the map's square, in view or not
   */
  drawShadows(renderer: Renderer, camPos: vec3): void {
    const simplify = renderer.shadowHeightTolerance >= SHADOW_TERRAIN_TOL_M;
    for (const c of this.shownList) {
      if (!c.mesh || c.yMin === undefined || c.yMax === undefined) continue;
      const drop = curvatureDrop(c, camPos);
      if (renderer.shadowSees(c.centerEnu[0], c.centerEnu[2], c.radius, c.yMin - SHADOW_HEIGHT_PAD_M - drop, c.yMax + SHADOW_HEIGHT_PAD_M)) {
        const mesh = (simplify ? c.shadowMesh : undefined)
          ?? (c.farCount === undefined ? c.mesh : { vao: c.mesh.vao, cells: c.mesh.cells, vertexCount: c.farCount });
        renderer.shadowMesh(mesh, c.offset, this.stitch ? c.coarse : 0);
      }
    }
  }

  /** Q40: rebuild near chunks with runway flattening once OSM arrives (rebuild). */
  invalidateNear(center: LatLon, radiusM: number, minZ: number): void {
    for (const c of [...this.chunks.values()]) {
      if (c.tile.z < minZ) continue;
      if (horizontalDistance(center, tileCenter(c.tile)) > radiusM + tileSizeMeters(c.tile)) continue;
      this.rebuild(c.tile);
    }
  }

  /**
   * Build one tile again (its OSM arrived: the ground under the roads, the shore, a runway's pad).
   * A ready tile keeps its mesh until the new one is uploaded and stays drawn if it is drawn now
   * (update: stale); dropping it instead let its coarse parent cover its whole family for the
   * build, and the far tiles blinked as each sibling's OSM came in. A tile not ready yet is
   * dropped and requested again, its build in flight perhaps made without that OSM.
   */
  rebuild(tile: Tile): void {
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    const c = this.chunks.get(key);
    if (!c) return;
    if (c.status !== 'ready') {
      this.invalidate(tile);
      return;
    }
    const gen = (c.stale ?? 0) + 1;
    c.stale = gen;
    const qkey = `${key}${REBUILD_SUFFIX}`;
    this.queue.cancel(qkey);
    void this.queue
      .submit(qkey, tilePriority(c.centerEnu, this.requestFrom), () => this.buildInWorker(c), (data) => {
        if (this.chunks.get(key) !== c || c.stale !== gen) return; // unloaded or rebuilt again meanwhile
        this.dispose(c);
        this.upload(c, data);
        c.stale = undefined;
      })
      .catch((err: unknown) => {
        if (err instanceof QueueEvictedError) return;
        // failed (not superseded): dropped and requested again, as a tile whose build failed
        if (this.chunks.get(key) === c && c.stale === gen) this.invalidate(tile);
      });
  }

  /** Drop one tile (or all with no argument): it is requested again on the next update. */
  invalidate(tile?: Tile): void {
    for (const [key, c] of this.chunks) {
      if (tile && key !== `${tile.z}/${tile.x}/${tile.y}`) continue;
      this.queue.cancel(key);
      this.queue.cancel(`${key}${REBUILD_SUFFIX}`);
      this.dispose(c);
      this.chunks.delete(key);
    }
    if (!tile) for (const worker of this.workers) worker.reset();
  }

  disposeAll(): void {
    this.invalidate();
  }
}
