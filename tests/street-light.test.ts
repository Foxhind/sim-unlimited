import { describe, expect, it } from 'vitest';
import { paletteAt } from '../src/engine/palette';
import { POINTS_FS, POINTS_VS, WORLD_FS } from '../src/engine/shaders';
import { STREET_LIGHT, lampFalloff, mapCentre, mapKey, streetGain, streetLightMap, type LampSet } from '../src/world/street-light';

const { SIZE, CELL_M, RADIUS_M } = STREET_LIGHT;
const at = (map: Uint8Array, cx: number, cz: number, x: number, z: number) => {
  const half = (SIZE * CELL_M) / 2;
  return map[2 * (Math.floor((z - cz + half) / CELL_M) * SIZE + Math.floor((x - cx + half) / CELL_M))];
};
const wideAt = (map: Uint8Array, cx: number, cz: number, x: number, z: number) => {
  const half = (SIZE * CELL_M) / 2;
  return map[2 * (Math.floor((z - cz + half) / CELL_M) * SIZE + Math.floor((x - cx + half) / CELL_M)) + 1];
};
const lamp = (x: number, z: number, offset: number[] = [0, 0, 0, 0]): LampSet => ({ offset, lamps: Float32Array.of(x, 9, z, 1 << 20) });

describe('the street lamps\' light map', () => {
  it('a lamp lights the ground under it and nothing past its radius', () => {
    const map = streetLightMap(0, 0, [lamp(4, 4)]);
    expect(at(map, 0, 0, 4, 4)).toBe(255);
    expect(at(map, 0, 0, 4 + RADIUS_M / 2, 4)).toBeGreaterThan(60);
    expect(at(map, 0, 0, 4 + RADIUS_M / 2, 4)).toBeLessThan(255);
    expect(at(map, 0, 0, 4 + RADIUS_M + 2 * CELL_M, 4)).toBe(0);
    // its wide light goes on to the houses standing back from the street, fainter
    const out = (RADIUS_M + STREET_LIGHT.WIDE_M) / 2;
    expect(wideAt(map, 0, 0, 4 + out, 4)).toBeGreaterThan(0);
    expect(wideAt(map, 0, 0, 4, 4)).toBeLessThan(255);
    expect(wideAt(map, 0, 0, 4 + STREET_LIGHT.WIDE_M + 2 * CELL_M, 4)).toBe(0);
    expect(lampFalloff(0)).toBe(1);
    expect(lampFalloff(RADIUS_M)).toBe(0);
  });

  it('the lamps of a street run together; more lamps on a spot are no brighter than one', () => {
    const one = streetLightMap(0, 0, [lamp(4, 4)]);
    const row = streetLightMap(0, 0, [lamp(4, 4), lamp(4 + RADIUS_M, 4)]);
    expect(at(row, 0, 0, 4 + RADIUS_M / 2, 4)).toBeGreaterThan(at(one, 0, 0, 4 + RADIUS_M / 2, 4));
    expect(at(streetLightMap(0, 0, [lamp(4, 4), lamp(4, 4), lamp(4, 4)]), 0, 0, 4, 4)).toBe(255);
  });

  it('a tile\'s lamps are placed as the tile is: moved and turned about the vertical', () => {
    // a quarter turn takes the tile's +x to the world's +z (renderer toWorld)
    const map = streetLightMap(0, 0, [lamp(100, 0, [500, 0, -300, Math.PI / 2])]);
    expect(at(map, 0, 0, 500, -200)).toBeGreaterThan(200);
    expect(at(map, 0, 0, 600, -300)).toBe(0);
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
    expect(mapKey(0, 0, sets)).not.toBe(mapKey(0, 0, [lamp(1, 2, [50, 0, 0, 0])]));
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

  it('the shader reads it smoothly, up a wall to the lamps\' height, in steps; no pool sprites', () => {
    expect(WORLD_FS).toContain('vec2 lamps = textureLod(uStreetMap, uv, 0.0).rg;');
    // the ground takes the pools, a wall the wide light
    expect(WORLD_FS).toContain(`uStreetGain.w > 1e8 ? max(lamps.r, ${STREET_LIGHT.GROUND_WIDE.toFixed(2)} * lamps.g) : lamps.g`);
    expect(WORLD_FS).toContain('clamp(1.0 - vWinUV.y / uStreetGain.w, 0.0, 1.0)');
    expect(WORLD_FS).toContain(`street = floor(street * ${STREET_LIGHT.STEPS}.0 + 0.5) / ${STREET_LIGHT.STEPS}.0;`);
    expect(WORLD_FS).toContain('c *= 1.0 + street * uStreetGain.rgb;');
    expect(POINTS_VS).not.toContain('uPool');
    expect(POINTS_FS).not.toContain('vPool');
  });
});
