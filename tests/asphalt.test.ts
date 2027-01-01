import { expect, it } from 'vitest';
import { ASPHALT_SIZE, ASPHALT_SPAN_M, asphaltPixels } from '../src/engine/asphalt';
import { PAVED_GROUND_SURFACES, RAMP, ROAD_SURFACE_UV, withGlow } from '../src/engine/palette';
import { WORLD_FS } from '../src/engine/shaders';
import { SUPER_DETAIL_RADIUS_M } from '../src/world/detail';
import { PUDDLE_PERIOD_M } from '../src/world/precipitation';
import { roadSurfaceSegs, type P2 } from '../src/world/ribbon-shapes';
import { surfaceMaterial } from '../src/world/surface-materials';

it('packs a repeatable aggregate tile with neutral mean slopes and independent gloss', () => {
  const pixels = asphaltPixels(), copy = asphaltPixels();
  expect(pixels.byteLength).toBe(ASPHALT_SIZE ** 2 * 4);
  expect(pixels.byteLength).toBeLessThanOrEqual(1024 * 1024);
  expect(pixels.every((value, i) => value === copy[i])).toBe(true);
  expect(PUDDLE_PERIOD_M % ASPHALT_SPAN_M).toBe(0);
  const means = [0, 0, 0, 0];
  let polished = 0, rough = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    for (let j = 0; j < 4; j++) means[j] += pixels[i + j];
    if (pixels[i] > 100 && pixels[i] < 130) {
      if (pixels[i + 3] > 160) polished++;
      if (pixels[i + 3] < 80) rough++;
    }
  }
  for (const [i, expected] of [0.45, 0.5, 0.5, 0.45].entries()) {
    expect(means[i] / (255 * ASPHALT_SIZE ** 2)).toBeCloseTo(expected, 2);
  }
  expect(Math.min(polished, rough)).toBeGreaterThan(1000);
});

it('keeps the unmarked road station through a turn, independent of the tile origin', () => {
  const path: { e: P2 }[] = [{ e: [0, 0] }, { e: [0, 12] }, { e: [-8, 12] }];
  for (const ramp of [withGlow(RAMP.ASPHALT, 2), RAMP.CONCRETE, ...PAVED_GROUND_SURFACES.map(s => surfaceMaterial(s, false)!)]) {
    const segments = roadSurfaceSegs(path, ramp, 6, 0.5)!;
    const a = segments[0]({ x: 0, z: 12 });
    const b = segments[1]({ x: 0, z: 12 });
    expect(b[0]).toBeCloseTo(a[0]);
    expect(b[1]).toBeCloseTo(a[1]);
    const shifted = path.map(({ e }) => ({ e: [e[0] + 500, e[1] - 800] as P2 }));
    expect(roadSurfaceSegs(shifted, ramp, 6, 0.5)![0]({ x: 500, z: -788 })).toEqual(a);
    expect(segments[1]({ x: -3, z: 11 })).toEqual([a[0] + 3, 1, 0, 6, ROAD_SURFACE_UV]);
  }
  expect(roadSurfaceSegs(path, surfaceMaterial('gravel')!, 6, 0.5)).toBeUndefined();
  expect(roadSurfaceSegs(path, RAMP.ASPHALT, 3, 0.5, 'parking_aisle')).toBeUndefined();
  expect(roadSurfaceSegs(path, RAMP.AIRFIELD_ASPHALT, 6, 0.5)).toBeUndefined();
});

it('shares near puddles but skips asphalt texture work on other hard surfaces and beyond super detail', () => {
  expect(WORLD_FS).toContain(`const float asphaltRadius2 = ${(SUPER_DETAIL_RADIUS_M ** 2).toFixed(1)};`);
  const road = WORLD_FS.slice(WORLD_FS.indexOf('Asphalt roadSurface('));
  const cutoff = road.indexOf('if (range2 >= asphaltRadius2) return road;');
  expect(cutoff).toBeGreaterThan(0);
  for (const work of ['textureLod(uAsphalt', 'roadWater(', 'roadFracture(', 'asphaltWear(']) {
    expect(road.indexOf(work)).toBeGreaterThan(cutoff);
  }
  expect(road.indexOf('if (!asphalt) return road;')).toBeGreaterThan(road.indexOf('roadWater('));
  expect(road.indexOf('if (!asphalt) return road;')).toBeLessThan(road.indexOf('textureLod(uAsphalt'));
});
