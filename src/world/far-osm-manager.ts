import { mat4, vec3, vec4 } from 'gl-matrix';
import { must } from '../engine/gl';
import { type UploadQueue, QueueEvictedError, RequestQueue } from '../engine/queue';
import type { FarOsmRequest } from '../workers/far-osm.worker';
import { TileWorker } from './tile-worker';
import type { Renderer } from '../engine/renderer';
import { curvatureDrop, frustumPlanes, tilePriority, type CameraWorld } from './chunks';
import { frameYaw, latLonToEnu, tileCenter, tileSizeMeters, type LatLon, type Tile } from './geodesy';
import { farLightSize } from './osm-manager';
import { FAR_WINDOWS } from '../engine/palette';
import { GeometryBounds } from './geometry-bounds';
import { buildingLod, uploadBuildingSilhouettes } from './building-silhouettes';

const UNLOAD_DELAY_MS = 15000;
const RETRY_DELAY_MS = 10000;
/**
 * Depth pull of the far ring (renderer.drawLights `pull`): its heights are the DEM's, and the
 * coarse terrain under it is a simplified TIN that may lie a few tens of metres above them.
 */
const FAR_PULL: readonly [number, number] = [30, 0.004];

interface PointSet {
  vao: WebGLVertexArrayObject;
  count: number;
}

interface FarChunk {
  tile: Tile;
  key: string;
  status: 'pending' | 'ready' | 'error';
  silhouettes?: PointSet;
  nightDots?: PointSet;
  roadLines?: PointSet;
  buffers: WebGLBuffer[];
  vaos: WebGLVertexArrayObject[];
  /** xyz: tile centre in the world; w: yaw of the tile frame */
  offset: vec4;
  centerEnu: vec3;
  radius: number;
  bounds?: GeometryBounds;
  lastUsed: number;
  lastAttempt: number;
}

interface Payload {
  silhouettes: ArrayBuffer;
  nightDots: ArrayBuffer;
  roadLines: ArrayBuffer;
}

/**
 * The far OSM ring (far-osm.ts): building silhouettes, night lights and road lines of the z14 tiles
 * beyond the detailed ones, out to FAR_OSM_RADIUS_M, over the coarse terrain.
 */
export class FarOsmManager {
  readonly chunks = new Map<string, FarChunk>();
  private renderList: FarChunk[] = [];
  private readonly casters: FarChunk[] = [];
  private origin: LatLon;
  private queue = new RequestQueue(4);
  private workers: TileWorker<FarOsmRequest, Partial<Payload>>[] = [];
  private rr = 0;
  private vp = mat4.create();

  constructor(private gl: WebGL2RenderingContext, origin: LatLon, workerCount = 2) {
    this.origin = origin;
    for (let i = 0; i < workerCount; i++) {
      this.workers.push(new TileWorker(() => new Worker(new URL('../workers/far-osm.worker.ts', import.meta.url), { type: 'module' })));
    }
  }

  set uploads(queue: UploadQueue) {
    this.queue.uploads = queue;
  }

  get stats(): { chunks: number; ready: number; pending: number; errors: number } {
    let ready = 0, pending = 0, errors = 0;
    for (const c of this.chunks.values()) {
      if (c.status === 'ready') ready++;
      else if (c.status === 'pending') pending++;
      else errors++;
    }
    return { chunks: this.chunks.size, ready, pending, errors };
  }

  get visibleTiles(): Tile[] {
    return this.renderList.map((chunk) => chunk.tile);
  }

  private refreshOffset(c: FarChunk): void {
    const center = tileCenter(c.tile);
    const [e, n] = latLonToEnu(this.origin, center.lat, center.lon, 0);
    vec3.set(c.centerEnu, e, 0, -n);
    vec4.set(c.offset, e, 0, -n, frameYaw(this.origin, center));
  }

  /** `tiles`: the ring this frame (far-osm.ts farOsmTiles); `shownDetail`: detailed tiles drawn this frame */
  update(cam: CameraWorld, view: mat4, proj: mat4, now: number, origin: LatLon, tiles: Tile[], shownDetail: Set<string>, eye: vec3 = cam.pos, pointSize = 3): void {
    if (origin !== this.origin) {
      this.origin = origin;
      for (const c of this.chunks.values()) this.refreshOffset(c);
    }
    this.queue.updateTileBudget(tiles.length, (key) => tilePriority(this.chunks.get(key)!.centerEnu, cam.pos));
    this.queue.submitBatch(() => {
      for (const tile of tiles) {
        const key = `${tile.z}/${tile.x}/${tile.y}`;
        let c = this.chunks.get(key);
        if (!c) {
          c = {
            tile, key, status: 'pending', buffers: [], vaos: [],
            offset: vec4.create(), centerEnu: vec3.create(), radius: tileSizeMeters(tile), lastUsed: now, lastAttempt: now,
          };
          this.refreshOffset(c);
          this.chunks.set(key, c);
          this.request(c, cam);
        } else if (c.status === 'error' && now - c.lastAttempt > RETRY_DELAY_MS) {
          c.status = 'pending';
          c.lastAttempt = now;
          this.request(c, cam);
        }
        c.lastUsed = now;
      }
    });

    mat4.multiply(this.vp, proj, view);
    // Stacked window lights can move up by one point diameter in screen space.
    const planes = frustumPlanes(this.vp, 2 * farLightSize(pointSize) / Math.max(1, this.gl.drawingBufferHeight));
    const orthoPull = proj[15] === 1 ? FAR_PULL : undefined;
    this.renderList = [];
    this.casters.length = 0;
    for (const [key, c] of this.chunks) {
      // a tile that turned detailed keeps its far silhouettes until its detailed OSM is drawn
      if (c.status === 'ready' && !shownDetail.has(key) && now - c.lastUsed <= UNLOAD_DELAY_MS) {
        if (c.silhouettes) this.casters.push(c);
        if (c.bounds?.intersects(planes, c.offset, eye, orthoPull)) this.renderList.push(c);
      }
      if (now - c.lastUsed > UNLOAD_DELAY_MS) {
        this.queue.cancel(key);
        this.dispose(c);
        this.chunks.delete(key);
      }
    }
  }

  private request(c: FarChunk, cam: CameraWorld): void {
    void this.queue
      .submit(c.key, tilePriority(c.centerEnu, cam.pos), () => this.build(c.tile), (p) => this.upload(c, p))
      .catch((err: unknown) => {
        if (this.chunks.get(c.key) !== c) return;
        if (err instanceof QueueEvictedError) {
          this.chunks.delete(c.key);
          return;
        }
        c.status = 'error';
        c.lastAttempt = performance.now();
      });
  }

  private async build(tile: Tile): Promise<Payload> {
    const worker = this.workers[this.rr++ % this.workers.length];
    const msg = await worker.request({ tile });
    const buf = (b?: ArrayBuffer) => b ?? new ArrayBuffer(0);
    return { silhouettes: buf(msg.silhouettes), nightDots: buf(msg.nightDots), roadLines: buf(msg.roadLines) };
  }

  private points(c: FarChunk, data: ArrayBuffer): PointSet | undefined {
    if (data.byteLength === 0) return undefined;
    const gl = this.gl;
    const vao = must(gl.createVertexArray(), 'far OSM VAO');
    gl.bindVertexArray(vao);
    const buffer = must(gl.createBuffer(), 'far OSM points');
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);
    gl.bindVertexArray(null);
    c.buffers.push(buffer);
    c.vaos.push(vao);
    return { vao, count: data.byteLength / 16 };
  }

  private upload(c: FarChunk, p: Payload): void {
    if (this.chunks.get(c.key) !== c) return; // unloaded while in flight
    this.dispose(c);
    const bounds = c.bounds = new GeometryBounds();
    bounds.includeVertices(p.roadLines, 4);
    bounds.includeVertices(p.nightDots, 4);
    const silhouettes = uploadBuildingSilhouettes(this.gl, p.silhouettes, bounds);
    if (silhouettes) {
      c.buffers.push(silhouettes.buffer);
      c.vaos.push(silhouettes.vao);
    }
    c.silhouettes = silhouettes;
    c.nightDots = this.points(c, p.nightDots);
    c.roadLines = this.points(c, p.roadLines);
    c.status = 'ready';
  }

  private dispose(c: FarChunk): void {
    for (const b of c.buffers) this.gl.deleteBuffer(b);
    for (const v of c.vaos) this.gl.deleteVertexArray(v);
    c.buffers = [];
    c.vaos = [];
    c.silhouettes = c.nightDots = c.roadLines = undefined;
  }

  /**
   * as the detailed tiles' far mode (OsmManager.draw): building silhouettes and road lines by day,
   * window cell dots by night; `dayWindows`: the window dots over the day's while the windows come
   * on before the dusk or go off after the dawn (palette.ts windowsOn, the share in renderer.litShare)
   */
  draw(renderer: Renderer, view: mat4, proj: mat4, camPos: vec3, lightsOn: boolean, pointSize: number, fogStart = 1e9, fogEnd = 2e9, dayWindows = false): void {
    const px = farLightSize(pointSize);
    const lighting = {
      fog: [fogStart, fogEnd] as const,
      windowCellM: FAR_WINDOWS.CELL_M * FAR_WINDOWS.FAR_RING_SCALE,
      roofLights: true,
    };
    for (const c of this.renderList) {
      if (!lightsOn) {
        if (c.roadLines) renderer.drawLights(c.roadLines.vao, c.roadLines.count, c.offset, view, proj, camPos, 1, true, 'lines', FAR_PULL);
        if (c.silhouettes && c.bounds) {
          const run = Math.hypot(camPos[0] - c.offset[0], camPos[2] - c.offset[2]);
          const above = camPos[1] - (c.bounds.minY + c.bounds.maxY) * 0.5;
          const lod = buildingLod(run, c.radius * 0.71, above, renderer.orthoFar > 0);
          renderer.drawBuildingSilhouettes(c.silhouettes, c.offset, view, proj, camPos, fogStart, fogEnd, FAR_PULL, lod);
        }
      }
      if ((lightsOn || dayWindows) && c.nightDots) {
        renderer.drawLights(c.nightDots.vao, c.nightDots.count, c.offset, view, proj, camPos, px, true, 'points', FAR_PULL, lighting);
      }
    }
  }

  /** Off-screen buildings can cast long shadows onto visible ground at low sun angles. */
  drawShadows(renderer: Renderer, eye: vec3): void {
    for (const c of this.casters) {
      if (!c.silhouettes || !c.bounds) continue;
      const lo = c.bounds.minY - curvatureDrop(c, eye);
      if (renderer.shadowSees(c.offset[0], c.offset[2], c.radius * 0.71, lo, c.bounds.maxY)) {
        renderer.shadowBuildingSilhouettes(c.silhouettes, c.offset);
      }
    }
  }

  /** draw calls this frame (HUD) */
  get drawCalls(): number {
    return this.renderList.reduce((n, c) => n + (c.silhouettes ? 1 : 0) + (c.roadLines ? 1 : 0), 0);
  }

  /** Drop the GPU mesh so the next update requests it again. */
  invalidate(tile?: Tile): void {
    for (const [key, chunk] of this.chunks) {
      if (tile && key !== `${tile.z}/${tile.x}/${tile.y}`) continue;
      this.queue.cancel(key);
      this.dispose(chunk);
      this.chunks.delete(key);
    }
    if (!tile) for (const worker of this.workers) worker.reset();
  }

  disposeAll(): void {
    this.invalidate();
  }
}
