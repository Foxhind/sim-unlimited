import { mat3, vec3, type mat4 } from 'gl-matrix';
import { must } from '../engine/gl';
import { pointValue } from '../engine/palette';
import type { Mesh, Renderer } from '../engine/renderer';
import { CLOUD_RGB } from '../world/clouds';
import { latLonToEnu, type LatLon } from '../world/geodesy';
import { AIRCRAFT, aircraftMesh, type AircraftConfig, type AircraftId } from './aircraft';
import {
  lightOn,
  newPoses,
  poseJoints,
  signal,
  signals,
  type ControlInputs,
  type LightDef,
} from './articulation';
import {
  CONTRAIL_CAPACITY,
  CONTRAIL_MAX_AGE_S,
  type TrafficAircraft,
} from './air-traffic-types';

const MESH_RANGE_M = 18000;
const DISTANT_RANGE_M = 60000;
const SHADOW_RANGE_M = 2500;
const LIGHT_POINT_SIZE_PX = 1.5;
const LIGHT_MESH_FADE_M = 3500;
const DISTANT_BODY_COLOUR = pointValue(0xb8bdc2);
const DISTANT_STROBE_RGB = 0xf4f8ff;
const DISTANT_POINT_SIZE_PX = 3;
const DISTANT_STROBE_PERIOD_S = 1.4;
const DISTANT_STROBE_FLASH_S = 0.14;

const ZERO_OFFSET = vec3.create();
const CONTRAIL_RAMP = CLOUD_RGB;

export function castsTrafficShadow(ac: TrafficAircraft): boolean {
  return !ac.destroyed && ac.distM <= SHADOW_RANGE_M;
}

interface BakedLight {
  pos: vec3;
  def: LightDef;
}

interface BakedPose {
  mesh: Mesh;
  lights: BakedLight[];
  radiusM: number;
}

interface BakedAircraft {
  clean: BakedPose;
  landing: BakedPose;
  bodyThicknessM: number;
}

interface DynamicBatch {
  mesh: Mesh;
  vbo: WebGLBuffer;
  rbo: WebGLBuffer;
  verts: Float32Array;
  ramps: Uint32Array;
  gpuCap: number;
}

interface PointBatch {
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  data: Float32Array;
}

function createPointBatch(gl: WebGL2RenderingContext, label: string): PointBatch {
  const vao = must(gl.createVertexArray(), `${label} VAO`);
  const buffer = must(gl.createBuffer(), `${label} buffer`);
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 32, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16);
  gl.bindVertexArray(null);
  return { vao, buffer, data: new Float32Array(0) };
}

function reservePointBatch(gl: WebGL2RenderingContext, batch: PointBatch, size: number): void {
  if (size <= batch.data.length) return;
  const data = new Float32Array(Math.max(size, batch.data.length * 2));
  data.set(batch.data);
  batch.data = data;
  gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
}

function createDynamicBatch(gl: WebGL2RenderingContext, label: string, initialVerts = 256): DynamicBatch {
  const vao = must(gl.createVertexArray(), `${label} VAO`);
  gl.bindVertexArray(vao);
  const vbo = must(gl.createBuffer(), `${label} VBO`);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, initialVerts * 6 * 4, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
  const rbo = must(gl.createBuffer(), `${label} RBO`);
  gl.bindBuffer(gl.ARRAY_BUFFER, rbo);
  gl.bufferData(gl.ARRAY_BUFFER, initialVerts * 4, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, 4, 0);
  gl.bindVertexArray(null);
  return {
    mesh: { vao, vertexCount: 0 },
    vbo,
    rbo,
    verts: new Float32Array(initialVerts * 6),
    ramps: new Uint32Array(initialVerts),
    gpuCap: initialVerts,
  };
}

function uploadDynamicBatch(gl: WebGL2RenderingContext, b: DynamicBatch, vertexCount: number): void {
  b.mesh.vertexCount = vertexCount;
  if (vertexCount === 0) return;
  if (b.ramps.length > b.gpuCap) {
    gl.bindBuffer(gl.ARRAY_BUFFER, b.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, b.verts.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, b.rbo);
    gl.bufferData(gl.ARRAY_BUFFER, b.ramps.byteLength, gl.DYNAMIC_DRAW);
    b.gpuCap = b.ramps.length;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, b.vbo);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.verts.subarray(0, vertexCount * 6));
  gl.bindBuffer(gl.ARRAY_BUFFER, b.rbo);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.ramps.subarray(0, vertexCount));
}

function ensureBatchCapacity(b: DynamicBatch, neededVerts: number): void {
  if (neededVerts <= b.ramps.length) return;
  let cap = Math.max(256, b.ramps.length);
  while (cap < neededVerts) cap *= 2;
  const nextVerts = new Float32Array(cap * 6);
  nextVerts.set(b.verts);
  b.verts = nextVerts;
  const nextRamps = new Uint32Array(cap);
  nextRamps.set(b.ramps);
  b.ramps = nextRamps;
}

/**
 * Renders AI traffic efficiently:
 * - Static baked clean / landing VAOs rotated on GPU (zero per-frame mesh skinning)
 * - Batched aircraft lights and distant aircraft points
 * - Single batched draw call for high-altitude contrails
 */
export class AirTrafficRenderer {
  private readonly cache = new Map<string, BakedAircraft>();
  private readonly lightsBatch: PointBatch;
  private readonly contrailsBatch: DynamicBatch;
  private readonly distantBatch: PointBatch;
  private readonly rot = mat3.create();
  private readonly tmpP = vec3.create();

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.lightsBatch = createPointBatch(gl, 'traffic lights');
    this.contrailsBatch = createDynamicBatch(gl, 'traffic contrails', 4096);
    this.distantBatch = createPointBatch(gl, 'distant traffic');
  }

  private getBaked(aircraftId: AircraftId, insigniaId?: string): BakedAircraft {
    const key = `${aircraftId}|${insigniaId ?? ''}`;
    let entry = this.cache.get(key);
    if (!entry) {
      const base = AIRCRAFT[aircraftId];
      const cfg: AircraftConfig = insigniaId ? { ...base, insigniaId } : base;
      const src = aircraftMesh(cfg);
      entry = {
        clean: this.bakePose(cfg, src, 0, 0),
        landing: this.bakePose(cfg, src, 1, 0.7),
        bodyThicknessM: cfg.bodySide / vec3.distance(cfg.nose, cfg.tail),
      };
      this.cache.set(key, entry);
    }
    return entry;
  }

  private bakePose(cfg: AircraftConfig, src: ReturnType<typeof aircraftMesh>, gear: number, flaps: number): BakedPose {
    const ctrl: ControlInputs = {
      pitch: 0,
      roll: 0,
      yaw: 0,
      flaps,
      speedbrake: 0,
      gear,
      nav: 1,
      beacon: 1,
      landing: 1,
    };
    const sig = signals(ctrl);
    const poses = newPoses(src.joints);
    poseJoints(src.joints, sig, poses);

    const cg = cfg.cg;
    const triCount = src.ramps.length / 3;
    const verts: number[] = [];
    const ramps: number[] = [];
    const p = vec3.create();
    const n = vec3.create();
    let radiusSq = 0;

    for (let t = 0; t < triCount; t++) {
      const v0 = t * 3;
      // Skip triangles whose joint is hidden in this gear state.
      let hidden = false;
      for (let k = 0; k < 3; k++) {
        const jn = src.joint[v0 + k];
        if (jn && !poses[jn - 1].visible) {
          hidden = true;
          break;
        }
      }
      if (hidden) continue;

      for (let k = 0; k < 3; k++) {
        const v = v0 + k;
        const i = v * 6;
        vec3.set(p, src.vertices[i], src.vertices[i + 1], src.vertices[i + 2]);
        vec3.set(n, src.vertices[i + 3], src.vertices[i + 4], src.vertices[i + 5]);
        const jn = src.joint[v];
        if (jn) {
          const pose = poses[jn - 1];
          vec3.transformMat3(p, p, pose.rot);
          vec3.add(p, p, pose.off);
          vec3.transformMat3(n, n, pose.rot);
        }
        const x = p[0] - cg[0], y = p[1] - cg[1], z = p[2] - cg[2];
        radiusSq = Math.max(radiusSq, x * x + y * y + z * z);
        verts.push(x, y, z, n[0], n[1], n[2]);
        ramps.push(src.ramps[v]);
      }
    }

    const gl = this.gl;
    const vao = must(gl.createVertexArray(), `traffic ${cfg.id} VAO`);
    gl.bindVertexArray(vao);
    const vbo = must(gl.createBuffer(), `traffic ${cfg.id} VBO`);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    const rbo = must(gl.createBuffer(), `traffic ${cfg.id} RBO`);
    gl.bindBuffer(gl.ARRAY_BUFFER, rbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Uint32Array(ramps), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, 4, 0);
    gl.bindVertexArray(null);

    const lights: BakedLight[] = [];
    for (const l of src.lights) {
      const pose = l.joint ? poses[l.joint - 1] : null;
      if (pose && !pose.visible) continue;
      if (l.require && signal(sig, l.require) < 0.99) continue;
      const lp = vec3.fromValues(l.pos[0], l.pos[1], l.pos[2]);
      if (pose) {
        vec3.transformMat3(lp, lp, pose.rot);
        vec3.add(lp, lp, pose.off);
      }
      vec3.sub(lp, lp, cg);
      lights.push({ pos: lp, def: l });
    }

    return {
      mesh: { vao, vertexCount: ramps.length },
      lights,
      radiusM: Math.sqrt(radiusSq),
    };
  }

  drawShadows(renderer: Renderer, aircraft: readonly TrafficAircraft[]): void {
    for (const ac of aircraft) {
      if (!castsTrafficShadow(ac)) continue;
      if (!renderer.shadowSees(ac.pos[0], ac.pos[2], 50, ac.pos[1] - 25, ac.pos[1] + 25)) continue;
      const baked = this.getBaked(ac.aircraftId, ac.insigniaId);
      const pose = ac.gear > 0.5 ? baked.landing : baked.clean;
      mat3.fromQuat(this.rot, ac.quat);
      renderer.shadowAircraft(pose.mesh, ac.pos, this.rot);
    }
  }

  draw(
    renderer: Renderer,
    aircraft: readonly TrafficAircraft[],
    origin: LatLon,
    view: mat4,
    proj: mat4,
    camPos: vec3,
    sunDir: vec3,
    fogStart: number,
    fogEnd: number,
    time: number,
  ): void {
    if (aircraft.length === 0) return;

    // 1. Airframes (static-baked VAOs rotated/placed on GPU)
    const prevOutlined = renderer.outlined;
    renderer.outlined = true;
    for (const ac of aircraft) {
      if (ac.destroyed || ac.distM > MESH_RANGE_M) continue;
      const baked = this.getBaked(ac.aircraftId, ac.insigniaId);
      const pose = ac.gear > 0.5 ? baked.landing : baked.clean;
      mat3.fromQuat(this.rot, ac.quat);
      renderer.drawAircraft(pose.mesh, ac.pos, this.rot, view, proj, camPos, sunDir, fogStart, fogEnd);
    }
    renderer.outlined = prevOutlined;

    // 2. Contrails (single batched transparent ribbon pass)
    this.drawContrails(renderer, aircraft, origin, view, proj, camPos, sunDir, fogStart, fogEnd);

    // 3. Aircraft points behind the meshes, then the navigation, beacon and landing lights.
    this.drawAircraftPoints(renderer, aircraft, view, proj, camPos, fogStart, fogEnd, time);
    this.drawLights(renderer, aircraft, view, proj, camPos, fogStart, fogEnd, time);
  }

  private drawLights(
    renderer: Renderer,
    aircraft: readonly TrafficAircraft[],
    view: mat4,
    proj: mat4,
    camPos: vec3,
    fogStart: number,
    fogEnd: number,
    time: number,
  ): void {
    const gl = this.gl, batch = this.lightsBatch;
    let count = 0;
    for (const ac of aircraft) {
      if (ac.destroyed || ac.distM >= MESH_RANGE_M) continue;
      const meshFade = Math.min(1, (MESH_RANGE_M - ac.distM) / LIGHT_MESH_FADE_M);
      const baked = this.getBaked(ac.aircraftId, ac.insigniaId);
      const pose = ac.gear > 0.5 ? baked.landing : baked.clean;
      if (pose.lights.length === 0) continue;
      mat3.fromQuat(this.rot, ac.quat);
      const sig = signals({
        pitch: 0,
        roll: 0,
        yaw: 0,
        flaps: ac.flaps,
        speedbrake: 0,
        gear: ac.gear,
        nav: ac.lights.nav ? 1 : 0,
        beacon: ac.lights.beacon ? 1 : 0,
        landing: ac.lights.landing ? 1 : 0,
      });
      for (const l of pose.lights) {
        if (!lightOn(l.def, sig, time + ac.strobePhase)) continue;
        const i = count * 8;
        reservePointBatch(gl, batch, i + 8);
        vec3.transformMat3(this.tmpP, l.pos, this.rot);
        vec3.add(this.tmpP, this.tmpP, ac.pos);
        batch.data.set(this.tmpP, i);
        batch.data[i + 3] = l.def.rgb;
        batch.data.set(ac.pos, i + 4);
        batch.data[i + 7] = meshFade;
        count++;
      }
    }
    if (count === 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.data, 0, count * 8);
    renderer.drawLights(batch.vao, count, ZERO_OFFSET, view, proj, camPos, LIGHT_POINT_SIZE_PX, true,
      'aircraftLights', undefined, { fog: [fogStart, fogEnd] });
  }

  private drawAircraftPoints(
    renderer: Renderer,
    aircraft: readonly TrafficAircraft[],
    view: mat4,
    proj: mat4,
    camPos: vec3,
    fogStart: number,
    fogEnd: number,
    time: number,
  ): void {
    const gl = this.gl, batch = this.distantBatch;
    reservePointBatch(gl, batch, aircraft.length * 8);
    let count = 0;
    for (const ac of aircraft) {
      if (ac.destroyed || ac.distM > DISTANT_RANGE_M) continue;
      const baked = ac.distM <= MESH_RANGE_M ? this.getBaked(ac.aircraftId, ac.insigniaId) : undefined;
      const pose = baked && (ac.gear > 0.5 ? baked.landing : baked.clean);
      const cycle = (time + ac.strobePhase) % DISTANT_STROBE_PERIOD_S;
      const i = count * 8;
      batch.data.set(ac.pos, i);
      batch.data[i + 3] = !baked && ac.lights.strobe && cycle < DISTANT_STROBE_FLASH_S ? DISTANT_STROBE_RGB : DISTANT_BODY_COLOUR;
      batch.data[i + 4] = baked?.bodyThicknessM ?? 0;
      // A point fills subpixel gaps behind the mesh without covering any of its fragments.
      batch.data[i + 5] = pose ? pose.radiusM + 1 : 0;
      count++;
    }
    if (count === 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.data, 0, count * 8);
    renderer.drawLights(batch.vao, count, ZERO_OFFSET, view, proj, camPos, DISTANT_POINT_SIZE_PX, true,
      'aircraftPoints', undefined, { fog: [fogStart, fogEnd] });
  }

  private drawContrails(
    renderer: Renderer,
    aircraft: readonly TrafficAircraft[],
    origin: LatLon,
    view: mat4,
    proj: mat4,
    camPos: vec3,
    sunDir: vec3,
    fogStart: number,
    fogEnd: number,
  ): void {
    let vCount = 0;

    const pushVertex = (x: number, y: number, z: number, nx: number, ny: number, nz: number): void => {
      const off = vCount * 6;
      this.contrailsBatch.verts[off] = x;
      this.contrailsBatch.verts[off + 1] = y;
      this.contrailsBatch.verts[off + 2] = z;
      this.contrailsBatch.verts[off + 3] = nx;
      this.contrailsBatch.verts[off + 4] = ny;
      this.contrailsBatch.verts[off + 5] = nz;
      this.contrailsBatch.ramps[vCount] = CONTRAIL_RAMP;
      vCount++;
    };

    const pushQuad = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      cx: number, cy: number, cz: number,
      dx: number, dy: number, dz: number,
      nx: number, ny: number, nz: number,
    ): void => {
      ensureBatchCapacity(this.contrailsBatch, vCount + 6);
      pushVertex(ax, ay, az, nx, ny, nz);
      pushVertex(bx, by, bz, nx, ny, nz);
      pushVertex(cx, cy, cz, nx, ny, nz);
      pushVertex(ax, ay, az, nx, ny, nz);
      pushVertex(cx, cy, cz, nx, ny, nz);
      pushVertex(dx, dy, dz, nx, ny, nz);
    };

    for (const ac of aircraft) {
      if (ac.contrailCount < 2) continue;

      const n = ac.contrailCount;
      const start = (ac.contrailHead - n + CONTRAIL_CAPACITY) % CONTRAIL_CAPACITY;
      let prevX = 0, prevY = 0, prevZ = 0, prevRx = 0, prevRz = 0, prevW = 0;

      for (let i = 0; i < n; i++) {
        const s = ac.contrail[(start + i) % CONTRAIL_CAPACITY];
        const [e, north] = latLonToEnu(origin, s.lat, s.lon, 0);
        const px = e;
        const py = s.altM;
        const pz = -north;

        const life = Math.max(0, Math.min(1, s.age / CONTRAIL_MAX_AGE_S));
        // Expand from 0.8m behind the engines to 14m, then taper cleanly to 0.3m at dissipation.
        const w = (0.8 + 13.2 * Math.sin(Math.min(1, life * 1.4) * Math.PI * 0.5)) * (1 - life * 0.92);

        if (i > 0) {
          const dx = px - prevX;
          const dz = pz - prevZ;
          const len = Math.hypot(dx, dz) || 1;
          const rx = -dz / len;
          const rz = dx / len;
          if (i === 1) {
            prevRx = rx;
            prevRz = rz;
          }
          // Horizontal ribbon (visible from above/below)
          pushQuad(
            prevX - prevRx * prevW, prevY, prevZ - prevRz * prevW,
            prevX + prevRx * prevW, prevY, prevZ + prevRz * prevW,
            px + rx * w, py, pz + rz * w,
            px - rx * w, py, pz - rz * w,
            0, 1, 0,
          );
          // Vertical ribbon (visible at grazing horizon angles)
          pushQuad(
            prevX, prevY - prevW * 0.7, prevZ,
            prevX, prevY + prevW * 0.7, prevZ,
            px, py + w * 0.7, pz,
            px, py - w * 0.7, pz,
            rx, 0, rz,
          );
          prevRx = rx;
          prevRz = rz;
        }
        prevX = px;
        prevY = py;
        prevZ = pz;
        prevW = w;
      }
    }

    uploadDynamicBatch(this.gl, this.contrailsBatch, vCount);
    if (vCount === 0) return;

    const prevBare = renderer.bare;
    const prevOpacity = renderer.opacity;
    const prevRim = renderer.rimWeight;
    renderer.bare = true;
    renderer.opacity = 0.5;
    renderer.rimWeight = 0;
    renderer.drawWorld(this.contrailsBatch.mesh, ZERO_OFFSET, view, proj, camPos, sunDir, fogStart, fogEnd, 0, false);
    renderer.bare = prevBare;
    renderer.opacity = prevOpacity;
    renderer.rimWeight = prevRim;
  }
}
