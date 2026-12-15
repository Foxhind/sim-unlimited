import { mat4, vec3, vec4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { GRASS_DRAWS, GRASS_PATCH_CAPACITY, GRASS_PATCH_INSTANCES, GRASS_PATCH_SIDE, vegetationBlend, writeGrassPatches } from '../src/engine/grass';
import { frustumPlanes } from '../src/world/geometry-bounds';

const proj = mat4.perspective(mat4.create(), Math.PI / 3, 4 / 3, 0.5, 200000);

it('hands off the blades smoothly to the ground at the same heights', () => {
  expect(vegetationBlend(3.4)).toBe(0);
  expect(vegetationBlend(15.5)).toBe(0.5);
  expect(vegetationBlend(24)).toBe(1);
  expect(vegetationBlend(40)).toBe(1);
});

function visiblePatches(view: mat4, eyeX: number, eyeZ: number, range: number, spacing: number) {
  const vp = mat4.multiply(mat4.create(), proj, view);
  const cells = new Int32Array(GRASS_PATCH_CAPACITY * 2);
  const count = writeGrassPatches(cells, 0, frustumPlanes(vp), eyeX, eyeZ, range, spacing);
  const origins = new Set<string>();
  for (let i = 0; i < count; i++) origins.add(`${cells[i * 2]},${cells[i * 2 + 1]}`);
  return { count, origins, vp };
}

describe('grass patch culling', () => {
  it('removes most of the square grid when looking along the ground', () => {
    const { range, spacing } = GRASS_DRAWS[0];
    const { count, origins } = visiblePatches(mat4.create(), 0, 0, range, spacing);
    const fullGrid = (2 * Math.ceil(range / spacing) + 1) ** 2;
    expect(count * GRASS_PATCH_INSTANCES).toBeLessThan(fullGrid / 2);
    expect(origins.has(`0,${-GRASS_PATCH_SIDE}`)).toBe(true);
    expect(origins.has(`0,${GRASS_PATCH_SIDE * 2}`)).toBe(false);
  });

  it('keeps patches whose bent blades can enter a rotated or downward-looking camera', () => {
    const { range, spacing } = GRASS_DRAWS[1];
    const eyeX = -127.33, eyeZ = 54.81, patchWidth = GRASS_PATCH_SIDE * spacing;
    const missing: string[] = [];
    let visible = 0;
    for (const target of [vec3.fromValues(-0.8, -0.11, 0.45), vec3.fromValues(0.2, -0.98, -0.1)]) {
      const view = mat4.lookAt(mat4.create(), vec3.create(), target, vec3.fromValues(0, 1, 0));
      const { vp, origins } = visiblePatches(view, eyeX, eyeZ, range, spacing);
      const clip = vec4.create();
      for (let x = -19; x <= 19; x += 1.8) {
        for (let z = -19; z <= 19; z += 1.7) {
          for (const y of [-17, -10, -4, 0, 3, 10]) {
            if (Math.hypot(x, y, z) >= range) continue;
            for (const bend of [-0.85, 0.85]) {
              vec4.transformMat4(clip, vec4.set(clip, x + bend, y + 0.95, z + bend / 2, 1), vp);
              if (Math.abs(clip[0]) >= clip[3] || Math.abs(clip[1]) >= clip[3] || Math.abs(clip[2]) >= clip[3]) continue;
              visible++;
              const px = Math.floor((eyeX + x) / patchWidth) * GRASS_PATCH_SIDE;
              const pz = Math.floor((eyeZ + z) / patchWidth) * GRASS_PATCH_SIDE;
              if (!origins.has(`${px},${pz}`)) missing.push(`${px},${pz}`);
            }
          }
        }
      }
    }
    expect(visible).toBeGreaterThan(500);
    expect(missing).toEqual([]);
  });
});
