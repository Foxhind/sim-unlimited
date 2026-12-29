import type { mat4, vec3, vec4 } from 'gl-matrix';
import { MATERIAL_FLAG, PAVING_DIRECTION_MASK, PAYLOAD_MASK, RAMP } from '../engine/palette';

const EARTH_DIAMETER_M = 2 * 6371000;

/** Limit the animated reflection pass to tiles with nearby water in the view. */
export const WATER_REFLECTION_M = 800;
/** Swimming pools only need local reflections and lining detail at close range. */
export const POOL_DETAIL_M = 90;
/** Maximum length of a water ray to a distant hill or cloud. */
export const WATER_TRACE_M = 12000;

/** Six frustum planes from a view-projection matrix (Gribble–Hartmann). */
export function frustumPlanes(vp: mat4, lowerNdcMargin = 0): Float32Array[] {
  const m = vp;
  const bottom = 1 + lowerNdcMargin;
  const planes: Float32Array[] = [];
  const rows = [
    [m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]],
    [m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]],
    [bottom * m[3] + m[1], bottom * m[7] + m[5], bottom * m[11] + m[9], bottom * m[15] + m[13]],
    [m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]],
    [m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]],
    [m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]],
  ];
  for (const r of rows) {
    const len = Math.hypot(r[0], r[1], r[2]) || 1;
    planes.push(new Float32Array([r[0] / len, r[1] / len, r[2] / len, r[3] / len]));
  }
  return planes;
}

/** Keep pools out of the river and lake mirror plane. Only the OSM draw needs their bounds. */
export function waterBounds(vertices: ArrayBuffer, ramps?: ArrayBuffer, pools?: GeometryBounds): WaterBounds | undefined {
  const v = new Float32Array(vertices), r = ramps && new Uint32Array(ramps);
  let bounds: WaterBounds | undefined;
  for (let i = 0; i < v.length; i += 6) {
    if (r) {
      const material = r[i / 6] & (MATERIAL_FLAG | (PAYLOAD_MASK & ~PAVING_DIRECTION_MASK));
      if (material === RAMP.POOL) {
        pools?.include(v[i], v[i + 1], v[i + 2]);
        continue;
      }
      if (material !== RAMP.WATER && material !== RAMP.SEA) continue;
      if (material === RAMP.SEA) (bounds ??= new WaterBounds()).sea = true;
    }
    (bounds ??= new WaterBounds()).include(v[i], v[i + 1], v[i + 2]);
  }
  return bounds;
}

/** Bounds of vertices in the tile's own frame, before the shader's placement and curvature drop. */
export class GeometryBounds {
  minX = Infinity;
  minY = Infinity;
  minZ = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  maxZ = -Infinity;

  include(x: number, y: number, z: number, radius = 0, below = 0, above = 0): void {
    this.minX = Math.min(this.minX, x - radius);
    this.minY = Math.min(this.minY, y - below);
    this.minZ = Math.min(this.minZ, z - radius);
    this.maxX = Math.max(this.maxX, x + radius);
    this.maxY = Math.max(this.maxY, y + above);
    this.maxZ = Math.max(this.maxZ, z + radius);
  }

  includeVertices(vertices: ArrayBuffer, stride: number, morph?: ArrayBuffer): void {
    const v = new Float32Array(vertices), m = morph && new Float32Array(morph);
    for (let i = 0, j = 0; i + 2 < v.length; i += stride, j += 2) {
      // A stitched vertex can be at either height, depending on which neighbours are loaded.
      const dy = m && m[j + 1] ? m[j] : 0;
      this.include(v[i], v[i + 1], v[i + 2], 0, Math.max(0, -dy), Math.max(0, dy));
    }
  }

  /** Test the rotated box against the side planes. Depth is set by the shaders and their bias. */
  intersects(planes: readonly Float32Array[], offset: vec4, eye: vec3, orthoPull?: readonly [number, number], range?: number, fullyInside = false): boolean {
    if (this.minX > this.maxX) return false;
    const cos = Math.cos(offset[3]), sin = Math.sin(offset[3]);
    const dx = eye[0] - offset[0], dz = eye[2] - offset[2];
    const x = dx * cos + dz * sin, z = dz * cos - dx * sin;
    const nearX = Math.max(0, this.minX - x, x - this.maxX), nearZ = Math.max(0, this.minZ - z, z - this.maxZ);
    const farX = Math.max(Math.abs(this.minX - x), Math.abs(this.maxX - x));
    const farZ = Math.max(Math.abs(this.minZ - z), Math.abs(this.maxZ - z));
    const loY = this.minY - (farX * farX + farZ * farZ) / EARTH_DIAMETER_M;
    const hiY = this.maxY - (nearX * nearX + nearZ * nearZ) / EARTH_DIAMETER_M;
    if (range !== undefined) {
      const y = eye[1] - offset[1];
      const nearY = Math.max(0, loY - y, y - hiY);
      if (nearX * nearX + nearY * nearY + nearZ * nearZ > range * range) return false;
    }
    // Orthographic pitch markings can move in world space. Perspective depth pulls stay on the eye ray.
    const pull = orthoPull ? orthoPull[0] + orthoPull[1] * Math.hypot(farX, farZ,
      Math.max(Math.abs(loY + offset[1] - eye[1]), Math.abs(hiY + offset[1] - eye[1]))) : 0;
    // Allow for Float32 rounding of the CPU and GPU transforms, including after an origin rebase.
    const tolerance = 0.01 + 1e-6 * Math.max(Math.abs(offset[0]), Math.abs(offset[1]), Math.abs(offset[2]), farX, farZ, Math.abs(loY), Math.abs(hiY));
    for (let i = 0; i < 4 && i < planes.length; i++) {
      const p = planes[i];
      const px = p[0] * cos + p[2] * sin, pz = p[2] * cos - p[0] * sin;
      // For complete containment test the corner nearest the outside of each plane.
      const distance = p[0] * offset[0] + p[1] * offset[1] + p[2] * offset[2] + p[3]
        + px * ((px < 0) !== fullyInside ? this.minX : this.maxX) + p[1] * ((p[1] < 0) !== fullyInside ? loY : hiY) + pz * ((pz < 0) !== fullyInside ? this.minZ : this.maxZ);
      if (distance < (fullyInside ? pull + tolerance + 1 : -pull - tolerance)) return false;
    }
    return true;
  }
}

export class WaterBounds extends GeometryBounds {
  sea = false;

  /** Reference plane for the shared mirror. Coastal tiles can include inland
   * waterways and vertical terrain skirts inherit the water material. */
  get level(): number {
    return this.sea ? 0 : this.maxY;
  }
}
