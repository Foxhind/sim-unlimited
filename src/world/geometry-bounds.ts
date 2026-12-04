import type { vec3, vec4 } from 'gl-matrix';

const EARTH_DIAMETER_M = 2 * 6371000;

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
  intersects(planes: readonly Float32Array[], offset: vec4, eye: vec3, orthoPull?: readonly [number, number]): boolean {
    if (this.minX > this.maxX) return false;
    const cos = Math.cos(offset[3]), sin = Math.sin(offset[3]);
    const dx = eye[0] - offset[0], dz = eye[2] - offset[2];
    const x = dx * cos + dz * sin, z = dz * cos - dx * sin;
    const nearX = Math.max(0, this.minX - x, x - this.maxX), nearZ = Math.max(0, this.minZ - z, z - this.maxZ);
    const farX = Math.max(Math.abs(this.minX - x), Math.abs(this.maxX - x));
    const farZ = Math.max(Math.abs(this.minZ - z), Math.abs(this.maxZ - z));
    const loY = this.minY - (farX * farX + farZ * farZ) / EARTH_DIAMETER_M;
    const hiY = this.maxY - (nearX * nearX + nearZ * nearZ) / EARTH_DIAMETER_M;
    // Orthographic pitch markings can move in world space. Perspective depth pulls stay on the eye ray.
    const pull = orthoPull ? orthoPull[0] + orthoPull[1] * Math.hypot(farX, farZ,
      Math.max(Math.abs(loY + offset[1] - eye[1]), Math.abs(hiY + offset[1] - eye[1]))) : 0;
    // Allow for Float32 rounding of the CPU and GPU transforms, including after an origin rebase.
    const tolerance = 0.01 + 1e-6 * Math.max(Math.abs(offset[0]), Math.abs(offset[1]), Math.abs(offset[2]), farX, farZ, Math.abs(loY), Math.abs(hiY));
    for (let i = 0; i < 4; i++) {
      const p = planes[i];
      const px = p[0] * cos + p[2] * sin, pz = p[2] * cos - p[0] * sin;
      const distance = p[0] * offset[0] + p[1] * offset[1] + p[2] * offset[2] + p[3]
        + px * (px < 0 ? this.minX : this.maxX) + p[1] * (p[1] < 0 ? loY : hiY) + pz * (pz < 0 ? this.minZ : this.maxZ);
      if (distance < -pull - tolerance) return false;
    }
    return true;
  }
}
