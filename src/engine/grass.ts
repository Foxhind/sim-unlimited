export const GRASS_RANGE_M = 50;
export const GRASS_MAP_SIZE = 1024;
export const CROP_BLADE_HEIGHT_SCALE = 1.35;
export const WOODLAND_BLADE_HEIGHT_SCALE = 0.78;
export const GRASS_MAX_HEIGHT_M = CROP_BLADE_HEIGHT_SCALE;
export const GRASS_BLADE_REACH_M = 1.25 * GRASS_MAX_HEIGHT_M;
export const GRASS_PATCH_SIDE = 16;
export const GRASS_PATCH_INSTANCES = GRASS_PATCH_SIDE ** 2;
export const VEGETATION_ATTR = 11;
export const VEGETATION = { none: 0, grass: 1, crop: 2, woodland: 3 } as const;
export type Vegetation = typeof VEGETATION[keyof typeof VEGETATION];
export const GRASS_CAPTURE = { terrain: 0, crops: 1, mask: 2 } as const;

const VEGETATION_FADE_START_M = 7;
const VEGETATION_FADE_END_M = 24;

/** Share the same above-ground transition between the blades and the ground material. */
export function vegetationBlend(heightAboveGround: number): number {
  const t = Math.min(1, Math.max(0, (heightAboveGround - VEGETATION_FADE_START_M) /
    (VEGETATION_FADE_END_M - VEGETATION_FADE_START_M)));
  return t * t * (3 - 2 * t);
}

export const GRASS_DRAWS = [
  { near: false, range: GRASS_RANGE_M, spacing: 0.34, fadeFrom: 26, vertices: 3 },
  { near: true, range: 20, spacing: 0.14, fadeFrom: 8, vertices: 7 },
] as const;

export const GRASS_PATCH_CAPACITY = GRASS_DRAWS.reduce((total, { range, spacing }) =>
  total + (Math.ceil(2 * range / (GRASS_PATCH_SIDE * spacing)) + 1) ** 2, 0);

/**
 * Write the world grid origin of each patch that intersects the view. The frustum planes are
 * relative to the eye, and the grass shader still checks the exact distance of each blade.
 */
export function writeGrassPatches(
  out: Int32Array, firstPatch: number, planes: readonly Float32Array[],
  eyeX: number, eyeZ: number, range: number, spacing: number,
): number {
  const size = GRASS_PATCH_SIDE * spacing;
  const minX = Math.floor((eyeX - range) / size), maxX = Math.floor((eyeX + range) / size);
  const minZ = Math.floor((eyeZ - range) / size), maxZ = Math.floor((eyeZ + range) / size);
  const range2 = range ** 2;
  let count = firstPatch;
  for (let z = minZ; z <= maxZ; z++) {
    const z0 = z * size - eyeZ, z1 = z0 + size;
    const dz2 = Math.max(0, z0, -z1) ** 2;
    for (let x = minX; x <= maxX; x++) {
      const x0 = x * size - eyeX, x1 = x0 + size;
      const dx = Math.max(0, x0, -x1);
      const y2 = range2 - dz2 - dx * dx;
      if (y2 < 0) continue;

      // Distance gives a conservative height interval even before the GPU samples the terrain.
      // Expand it for the buried blade root and curvature, and allow the tip to bend past the patch.
      const y = Math.sqrt(y2);
      const reach = GRASS_BLADE_REACH_M;
      let outside = false;
      for (const p of planes) {
        const px = p[0] * (p[0] >= 0 ? x1 + reach : x0 - reach);
        const py = p[1] * (p[1] >= 0 ? y + GRASS_MAX_HEIGHT_M : -y - 0.06);
        const pz = p[2] * (p[2] >= 0 ? z1 + reach : z0 - reach);
        if (px + py + pz + p[3] < -0.02) {
          outside = true;
          break;
        }
      }
      if (outside) continue;
      out[count * 2] = x * GRASS_PATCH_SIDE;
      out[count * 2 + 1] = z * GRASS_PATCH_SIDE;
      count++;
    }
  }
  return count - firstPatch;
}
