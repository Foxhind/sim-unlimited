import { describe, expect, it } from 'vitest';
import { paletteAt, STREET_LAMP, streetLampRgb } from '../src/engine/palette';
import { POINTS_FS, POINTS_VS, TREE_VS, WORLD_FS, WORLD_VS } from '../src/engine/shaders';
import { STREET_LIGHT, StreetLightFeed, christmasTreeLamps, mapCentre, mapKey, streetGain, streetLightMap, type LampSet } from '../src/world/street-light';
import { INSTANCE } from '../src/world/props-mesher';

const { SIZE, CELL_M, RADIUS_M, SLOTS, XZ_SCALE, Y_SCALE, Y_BIAS } = STREET_LIGHT;
const half = SIZE * CELL_M / 2;
const lamp = (x: number, z: number, offset: number[] = [0, 0, 0, 0]): LampSet =>
  ({ offset, lamps: Float32Array.of(x, 9, z, STREET_LAMP.BASE) });

/** Decode the candidates at a point relative to the grid centre. */
function at(map: Uint16Array, x: number, z: number) {
  const i = Math.floor((x + half) / CELL_M), j = Math.floor((z + half) / CELL_M);
  const found = [];
  for (let layer = 0; layer < SLOTS; layer++) {
    const p = ((layer * SIZE + j) * SIZE + i) * 4;
    if (!map[p + 3]) break;
    found.push({
      x: map[p] / XZ_SCALE - RADIUS_M - half,
      y: map[p + 1] / Y_SCALE - Y_BIAS,
      z: map[p + 2] / XZ_SCALE - RADIUS_M - half,
      elevated: !!(map[p + 3] & STREET_LAMP.ELEVATED),
      temperature: map[p + 3] & (STREET_LAMP.LEVELS - 1),
    });
  }
  return found;
}

describe('street light grid', () => {
  it('covers every cell touched by a pool and keeps the same source across cell boundaries', () => {
    const map = streetLightMap(0, 0, [lamp(4, 4)]);
    const source = [{ x: 4, y: 9, z: 4, elevated: false, temperature: 0 }];
    for (let i = 0; i < 32; i++) {
      const a = i * Math.PI / 16;
      expect(at(map, 4 + (RADIUS_M - 0.01) * Math.cos(a), 4 + (RADIUS_M - 0.01) * Math.sin(a))).toEqual(source);
    }
    expect(at(map, RADIUS_M + CELL_M + 4, 4)).toEqual([]);
    expect(at(map, -CELL_M - 1, -CELL_M - 1)).toEqual([]);
    expect(at(streetLightMap(0, 0, [lamp(-half - 1, 0)]), -half, 0)[0].x).toBe(-half - 1);
  });

  it('keeps the nearest distinct fixtures in a crowded cell', () => {
    const sets = [27, 22, 18, 12, 8, 8, 8, 7].map((x) => lamp(x, 8));
    for (const order of [sets, [...sets].reverse()]) {
      const lights = at(streetLightMap(0, 0, order), 8, 8);
      expect(lights.map((p) => p.x).sort((a, b) => a - b)).toEqual([7, 8, 12, 18]);
    }
  });

  it('preserves a Christmas tree’s white pool among ordinary street lamps', () => {
    const lamps = christmasTreeLamps(Float32Array.of(16, 9 - STREET_LIGHT.HEAD_M, 8, 18, 0, INSTANCE.CHRISTMAS_TREE, 0, 0, 1));
    expect(lamps).toEqual(Float32Array.of(16, 9, 8, STREET_LAMP.WHITE));
    const ordinary = [7, 8, 9, 10, 11].map((x) => lamp(x, 8));
    const i = (half + 8) / CELL_M | 0;
    for (const sets of [[{ offset: [0, 0, 0], lamps }, ...ordinary], [...ordinary, { offset: [0, 0, 0], lamps }]]) {
      const map = streetLightMap(0, 0, sets);
      const flags = Array.from({ length: SLOTS }, (_, layer) => map[((layer * SIZE + i) * SIZE + i) * 4 + 3]);
      expect(flags.filter((f) => (f & STREET_LAMP.WHITE) !== 0)).toHaveLength(1);
    }
  });

  it('applies tile yaw, XYZ offset and grid placement, including below sea level', () => {
    const map = streetLightMap(256, -256, [lamp(100, 0, [500, -100.25, -300, Math.PI / 2])]);
    expect(at(map, 244, 56)).toEqual([{ x: 244, y: -91.25, z: 56, elevated: false, temperature: 0 }]);
    expect(at(map, 344, -44)).toEqual([]);
  });

  it('preserves ground and two elevated levels even with competing lamps on the ground', () => {
    const code = STREET_LAMP.BASE + 63, elevated = code | STREET_LAMP.ELEVATED;
    const decks = { offset: [0, 4, 0], lamps: Float32Array.of(24, 23, 4, elevated, 4, 31, 4, elevated) };
    const ground = [8, 9, 10, 11, 12].map((x) => lamp(x, 8));
    expect(streetLampRgb(elevated)).toEqual(streetLampRgb(code));
    for (const sets of [[decks, ...ground], [...ground, decks]]) {
      const lights = at(streetLightMap(0, 0, sets), 4, 4);
      expect(lights.filter((p) => !p.elevated).map((p) => p.x).sort()).toEqual([8, 9]);
      expect(lights.filter((p) => p.elevated).map((p) => [p.y, p.temperature]).sort()).toEqual([[27, 63], [35, 63]]);
    }
  });

  it('reuses the upload buffer, clears stale lamps and skips unchanged frames', () => {
    const feed = new StreetLightFeed(), maps: Uint16Array[] = [];
    const put = (map: Uint16Array) => maps.push(map);
    const sets = [lamp(0, 0)];
    feed.update(0, 0, sets, put);
    feed.update(2, 2, sets, put);
    expect(maps).toHaveLength(1);
    expect(at(maps[0], 0, 0)).toHaveLength(1);
    feed.update(2, 2, [], put);
    expect(maps[1]).toBe(maps[0]);
    expect(at(maps[1], 0, 0)).toEqual([]);
  });

  it('lamps outside the map are left out, and the map keeps still while the camera moves a little', () => {
    const far = (SIZE * CELL_M) / 2 + 100;
    expect(streetLightMap(0, 0, [lamp(far, 0)]).some((v) => v > 0)).toBe(false);
    expect(mapCentre(10, -20)).toEqual(mapCentre(100, 90));
    expect(mapCentre(10, -20)).not.toEqual(mapCentre(10 + STREET_LIGHT.RECENTRE_M, -20));
    const sets = [lamp(1, 2)];
    expect(mapKey(0, 0, sets)).toBe(mapKey(0, 0, sets));
    expect(mapKey(0, 0, sets)).not.toBe(mapKey(256, 0, sets));
    expect(mapKey(0, 0, sets)).not.toBe(mapKey(0, 0, [...sets, lamp(3, 4)]));
    for (const offset of [[50, 0, 0, 0], [0, 5, 0, 0], [0, 0, 0, 0.5]]) {
      expect(mapKey(0, 0, sets)).not.toBe(mapKey(0, 0, [lamp(1, 2, offset)]));
    }
  });

  it('the light is warm and as strong by dusk as at night: the darker the night, the more times a face is brightened', () => {
    const night = paletteAt(-20), dusk = paletteAt(-3, 0, false, 1);
    const gn = streetGain(night.lightMul, night.tint), gd = streetGain(dusk.lightMul, dusk.tint);
    for (let i = 0; i < 3; i++) expect(gn[i]).toBeGreaterThan(gd[i]);
    // warm against the night's blue light
    expect(gn[0]).toBeGreaterThan(gn[1]);
    expect(gn[1]).toBeGreaterThan(gn[2]);
    for (const v of gn) expect(v).toBeLessThanOrEqual(STREET_LIGHT.MAX_GAIN);
  });

  it('uses the same world-space lamp calculation for geometry and instanced props', () => {
    for (const source of [WORLD_VS, TREE_VS]) {
      expect(source).toContain('vRay = wp - uCamPos;');
      expect(source).toContain('vStreetNormal = n;');
      expect(source.indexOf('vStreetNormal = n;')).toBeLessThan(source.indexOf('if (uTwoSided == 1 && dot(n, toEye(wp)) < 0.0)'));
    }
    const light = WORLD_FS.slice(WORLD_FS.indexOf('vec3 streetLight('), WORLD_FS.indexOf('out vec4 oColor;'));
    expect(light).toContain('dot(vStreetNormal, toLamp)');
    expect(light).not.toContain('vWinUV');
    expect(light).toContain('if (!raised && vElevated > 0.5) continue;');
    expect(WORLD_FS).toContain('gWinRef *= 1.0 + illumination;');
    expect(POINTS_VS).not.toContain('uPool');
    expect(POINTS_FS).not.toContain('vPool');
  });
});
