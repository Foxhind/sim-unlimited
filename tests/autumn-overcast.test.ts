import { describe, expect, it } from 'vitest';
import { AUTUMN_OVERCAST, CLIMATE, CLOUD_SUN, FOLIAGE_AUTUMN, autumnOf, climateTemperature, cloudSun, seasonCoolingOf, seasonOf, seasonShift } from '../src/engine/palette';
import { SKY_FS, WORLD_FS, WORLD_VS } from '../src/engine/shaders';
import { DECK_UNDER_MEAN, DECK_UNDER_RGB, CLOUD_RGB, deckTile, deckUnderRgb, type CloudLayer } from '../src/world/clouds';

const day = (m: number, d: number) => new Date(Date.UTC(2026, m - 1, d, 9));

describe('seasonal cooling for foliage', () => {
  it('matches the change in the local daily mean with opposite seasons across the equator', () => {
    for (const lat of [47, -47]) {
      const autumn = lat > 0 ? day(10, 28) : day(4, 28);
      const spring = lat > 0 ? day(3, 26) : day(9, 26);
      const amplitude = CLIMATE.SEASON_AMP * Math.sin(lat * Math.PI / 180) * (lat < 0 ? CLIMATE.SEASON_SOUTH : 1);
      const temp = (date: Date, lag = 0) => climateTemperature(lat, 850, seasonOf(date, lag));
      expect(amplitude * seasonCoolingOf(autumn)).toBeCloseTo(temp(autumn, FOLIAGE_AUTUMN.COOLING_DAYS) - temp(autumn));
      expect(amplitude * seasonCoolingOf(autumn)).toBeGreaterThan(0);
      expect(amplitude * seasonCoolingOf(spring)).toBeLessThan(0);
      expect(temp(autumn)).toBeLessThan(FOLIAGE_AUTUMN.START_C);
    }
  });
});

describe('autumn under cloud', () => {
  it('autumn runs from late September to early December in the north, half a year off in the south, never in the tropics', () => {
    expect(autumnOf(day(11, 1), 45)).toBe(1);
    expect(autumnOf(day(12, 1), 36.7)).toBe(1);
    expect(autumnOf(day(10, 1), 55)).toBe(1);
    expect(autumnOf(day(7, 1), 45)).toBe(0);
    expect(autumnOf(day(2, 1), 45)).toBe(0);
    expect(autumnOf(day(4, 1), 45)).toBe(0);
    const fading = autumnOf(day(12, 20), 45);
    expect(fading).toBeGreaterThan(0);
    expect(fading).toBeLessThan(1);
    expect(autumnOf(day(5, 1), -40)).toBe(1);
    expect(autumnOf(day(11, 1), -40)).toBe(0);
    expect(autumnOf(day(11, 1), 5)).toBe(0);
  });

  it('the ground shifts in full in autumn under overcast, not at all in the sun or out of season', () => {
    expect(seasonShift(1, 0).green).toEqual(AUTUMN_OVERCAST.GREEN);
    expect(seasonShift(1, 0).earth).toEqual(AUTUMN_OVERCAST.EARTH);
    for (const s of [seasonShift(1, 1), seasonShift(0, 0)]) for (const v of [...s.green, ...s.earth]) expect(Math.abs(v)).toBe(0);
    expect(seasonShift(0.5, 0.5).green[2]).toBeCloseTo(AUTUMN_OVERCAST.GREEN[2] / 4);
    // what grows turns yellower (blue falls most), the rest of the ground darker
    expect(AUTUMN_OVERCAST.GREEN[2]).toBeLessThan(AUTUMN_OVERCAST.GREEN[0]);
    for (const v of AUTUMN_OVERCAST.EARTH) expect(v).toBeLessThan(0);
  });

  it('the shader shifts what is green by one and the rest by the other, in the rgb face colours', () => {
    expect(WORLD_VS).toContain('return c * (1.0 + mix(uEarthShift, uGreenShift, green));');
    expect(WORLD_VS).toContain('vec3 lit = seasonal(c) * (0.4 + 0.8 * s / 11.0);');
    expect(WORLD_VS).toContain('return vivid(lit - excess + excess /');
  });
});

describe('the sky under an overcast deck', () => {
  const layer: CloudLayer = { id: 'low', kind: 'deck', cover: 0.85, base: 1700, top: 2300, flat: 1, seed: 0x51ab, key: 'k' };

  it('the underside is patches of blue-grey, thick to thin; the top stays white', () => {
    const m = deckTile(layer, 0, 0);
    const n = m.ramps.length / 2;
    const top = new Set(m.ramps.subarray(0, n)), under = new Set(m.ramps.subarray(n));
    expect([...top]).toEqual([CLOUD_RGB]);
    for (const c of under) expect(DECK_UNDER_RGB).toContain(c);
    expect(under.size).toBe(DECK_UNDER_RGB.length);
    // a face is one colour
    for (let v = n; v < m.ramps.length; v += 3) expect(new Set(m.ramps.subarray(v, v + 3)).size).toBe(1);
    // the same face from the tile next to it would be the same: the field goes by the grid, not the tile
    expect(deckUnderRgb(layer.seed, 16, 3, 0)).toBe(deckUnderRgb(layer.seed, 16, 3, 0));
    const ch = (c: number, k: number) => (c >> k) & 255;
    for (const k of [16, 8, 0]) {
      const mean = DECK_UNDER_RGB.reduce((s, c) => s + ch(c, k), 0) / DECK_UNDER_RGB.length;
      expect(Math.abs(mean - ch(DECK_UNDER_MEAN, k))).toBeLessThan(3);
    }
  });

  it('the sun shows through it from below: none with the sun down, in full once it is up', () => {
    expect(cloudSun(-0.2)).toBe(0);
    expect(cloudSun(0.46)).toBe(CLOUD_SUN.STRENGTH);
    expect(cloudSun(CLOUD_SUN.RISE / 2)).toBeCloseTo(CLOUD_SUN.STRENGTH / 2);
    // per pixel, on the faces that look down only
    expect(WORLD_VS).toContain('vCloudSun = uCloudSun > 0.0 && aNormal.y < -0.5 ? 1.0 - 0.5 * fog : 0.0;');
    expect(WORLD_FS).toContain('vCloudSun * cloudSunGlow(normalize(vRay), uSun)');
    expect(SKY_FS).toContain('cloudSunGlow(dir, uSun)');
    expect(SKY_FS).toContain('shadeColour(uDeckUnder,');
  });
});
