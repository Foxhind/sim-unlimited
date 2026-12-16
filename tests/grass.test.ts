import { mat4, vec3, vec4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import {
  GRASS_DRAWS, GRASS_MAP_SIZE, GRASS_PATCH_CAPACITY, GRASS_PATCH_INSTANCES, GRASS_PATCH_SIDE,
  GRASS_RANGE_M, grassPatchIndices, vegetationBlend, writeGrassPatches,
} from '../src/engine/grass';
import { GRASS_FS, GRASS_VS, WORLD_FS, WORLD_VS } from '../src/engine/shaders';
import { frustumPlanes } from '../src/world/geometry-bounds';

const proj = mat4.perspective(mat4.create(), Math.PI / 3, 4 / 3, 0.5, 200000);

it('hands off the blades smoothly to the ground at the same heights', () => {
  expect(vegetationBlend(3.4)).toBe(0);
  expect(vegetationBlend(15.5)).toBe(0.5);
  expect(vegetationBlend(24)).toBe(1);
  expect(vegetationBlend(40)).toBe(1);
});

it('batches the original blade strips without connecting stems or sampling unlit vertices', () => {
  const { vertices } = GRASS_DRAWS[1];
  const indices = grassPatchIndices();
  expect(indices.length).toBe(GRASS_PATCH_INSTANCES * (vertices - 2) * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = i / 3;
    const blade = Math.floor(triangle / (vertices - 2));
    const start = blade * vertices + triangle % (vertices - 2);
    const [a, b, last] = indices.subarray(i, i + 3);
    expect([a, Math.min(b, last), Math.max(b, last)]).toEqual([start, start + 1, start + 2]);
    expect(last % vertices).toBeGreaterThanOrEqual(2);
    expect((last % vertices) % 2).toBe(0);
  }
});

it('uses one world-space lighting model and complementary distance fades', () => {
  const shared = (source: string, name: string) => {
    const start = source.indexOf(name);
    expect(start).toBeGreaterThan(0);
    return source.slice(start, source.indexOf('\n}', start) + 2);
  };
  for (const name of ['vec3 litGrass(', 'void grassColours(']) {
    expect(shared(GRASS_VS, name)).toEqual(shared(WORLD_VS, name));
  }
  expect(shared(GRASS_VS, 'vec2 grassFade(')).toEqual(shared(WORLD_FS, 'vec2 grassFade('));
  expect(GRASS_VS).toContain('grassFade(dist)');
  expect(WORLD_FS).toContain('grassFade(length(vRay))');
  expect(WORLD_FS).toContain('shadowColour(vGrassLit, vGrassShade, visibility)');
  expect(GRASS_FS).toContain('sunShaded(sunLit())');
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
  it('rejects a patch when no single height can satisfy the frustum', () => {
    const cells = new Int32Array(GRASS_PATCH_CAPACITY * 2);
    const planes = [new Float32Array([0, 1, 0, -1]), new Float32Array([0, -1, 0, -1])];
    expect(writeGrassPatches(cells, 0, planes, 0, 0, 20, 0.14)).toBe(0);
  });

  it('captures the snapped roots of both grids while skipping terrain behind the eye', () => {
    const cells = new Int32Array(GRASS_PATCH_CAPACITY * 2);
    const capture = new Int32Array([GRASS_MAP_SIZE, GRASS_MAP_SIZE, 0, 0]);
    const eye = [-127.33, 54.81];
    const scale = GRASS_MAP_SIZE / (2 * GRASS_RANGE_M);
    let count = 0;
    for (const { range, spacing } of GRASS_DRAWS) {
      const first = count;
      count += writeGrassPatches(cells, first, frustumPlanes(proj), eye[0], eye[1], range, spacing, capture);
      expect(count).toBeGreaterThan(first);
      for (let i = first; i < count; i++) {
        for (const axis of [0, 1]) {
          const origin = Math.round(eye[axis] * scale) - GRASS_MAP_SIZE / 2;
          const cell = cells[2 * i + axis];
          expect(capture[axis]).toBeLessThanOrEqual(Math.floor(cell * spacing * scale - origin));
          expect(capture[axis + 2]).toBeGreaterThanOrEqual(Math.ceil((cell + GRASS_PATCH_SIDE) * spacing * scale - origin));
        }
      }
    }
    expect(capture[3]).toBeLessThan(0.7 * GRASS_MAP_SIZE);
  });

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
