import { describe, expect, it } from 'vitest';
import { lightUniforms, paletteAt, winterOf } from '../src/engine/palette';

const day = (m: number, d: number) => new Date(Date.UTC(2022, m - 1, d, 13));
const hue = ([r, g, b]: readonly number[]) => {
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

describe('the dusk of a winter in the high latitudes', () => {
  it('winter is the cold months from some 50° on, in either hemisphere', () => {
    expect(winterOf(day(1, 6), 55.8)).toBe(1);
    expect(winterOf(day(12, 20), 60)).toBe(1);
    expect(winterOf(day(1, 6), 36.7)).toBe(0);
    expect(winterOf(day(7, 6), 55.8)).toBe(0);
    expect(winterOf(day(4, 15), 55.8)).toBe(0);
    expect(winterOf(day(10, 15), 55.8)).toBe(0);
    expect(winterOf(day(7, 6), -54)).toBe(1);
    expect(winterOf(day(1, 6), -54)).toBe(0);
    const edge = winterOf(day(1, 6), 45);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
  });

  it('the sky is blue to the zenith and pale over the horizon, not violet and coral', () => {
    const warm = paletteAt(0), cold = paletteAt(0, 0, false, 1);
    expect(hue(warm.zenith)).toBeGreaterThan(250);
    for (const c of [cold.zenith, cold.skyMid, cold.horizon]) {
      expect(hue(c)).toBeGreaterThan(195);
      expect(hue(c)).toBeLessThan(230);
    }
    // near white over the horizon, cream toward the sun
    expect(Math.min(...cold.skyLow)).toBeGreaterThan(200);
    expect(cold.sunGlow[0]).toBeGreaterThan(cold.sunGlow[2]);
    // the haze darker than the sky over the horizon: the horizon stays a line
    expect(Math.max(...cold.horizon)).toBeLessThanOrEqual(Math.min(...cold.skyLow));
  });

  it('the light left is blue and strong: the snow is as blue as the sky', () => {
    const warm = paletteAt(0), cold = paletteAt(0, 0, false, 1);
    expect(cold.tint[2]).toBeGreaterThan(cold.tint[1]);
    expect(cold.tint[1]).toBeGreaterThan(cold.tint[0]);
    expect(cold.lightMul).toBeGreaterThan(warm.lightMul);
  });

  it('it holds on under the horizon, and ends in the same night', () => {
    const warm = paletteAt(-5), cold = paletteAt(-5, 0, false, 1);
    expect(cold.lightMul).toBeGreaterThan(1.5 * warm.lightMul);
    expect(paletteAt(-8, 0, false, 1)).toEqual(paletteAt(-8));
    expect(paletteAt(-30, 0, false, 1)).toEqual(paletteAt(-30));
    // no jump as the sun crosses the horizon
    const a = paletteAt(-0.001, 0, false, 1), b = paletteAt(0.001, 0, false, 1);
    for (let i = 0; i < 3; i++) expect(Math.abs(a.zenith[i] - b.zenith[i])).toBeLessThan(1);
  });

  it('mornings, other seasons and the day are as they were', () => {
    expect(paletteAt(0, 0, true, 1)).toEqual(paletteAt(0, 0, true));
    expect(paletteAt(-4, 0, true, 1)).toEqual(paletteAt(-4, 0, true));
    expect(paletteAt(0, 0, false, 0)).toEqual(paletteAt(0));
    expect(paletteAt(30, 1, false, 1)).toEqual(paletteAt(30, 1));
    // half a winter is half-way
    const half = paletteAt(0, 0, false, 0.5), warm = paletteAt(0), cold = paletteAt(0, 0, false, 1);
    expect(half.zenith[2]).toBeCloseTo((warm.zenith[2] + cold.zenith[2]) / 2);
  });
});

describe('clear winter low sun', () => {
  it('warms the horizon and lights the snow against cool shade at sunrise and sunset', () => {
    for (const morning of [true, false]) {
      const p = paletteAt(4, 1, morning, 1);
      const winter = lightUniforms(p);
      const plain = lightUniforms(paletteAt(4, 1, morning));
      expect(winter.winterSun).toBe(1);
      expect(p.sunGlow[0]).toBeGreaterThan(p.sunGlow[1]);
      expect(p.sunGlow[1]).toBeGreaterThan(p.sunGlow[2]);
      expect(winter.sky[2]).toBeGreaterThan(winter.sky[0]);
      expect(winter.sky[3]).toBeLessThan(plain.sky[3]);
      expect(winter.direct[3]).toBeGreaterThan(plain.direct[3]);
    }
  });

  it('fades with the season, clouds and solar elevation', () => {
    expect(paletteAt(4, 1, true, 0.5).winterSun).toBe(0.5);
    expect(paletteAt(4, 0.5, true, 1).winterSun).toBe(0.5);
    for (const el of [1, 8]) {
      expect(paletteAt(el, 1, true, 1).winterSun).toBeGreaterThan(0);
      expect(paletteAt(el, 1, true, 1).winterSun).toBeLessThan(1);
    }
    for (const el of [-4, 0, 12, 30]) expect(paletteAt(el, 1, true, 1).winterSun).toBeUndefined();
    expect(paletteAt(4, 0, true, 1).winterSun).toBeUndefined();
  });
});

import { WINTER_ROAD } from '../src/engine/palette';
import { SKY_FS, WORLD_VS } from '../src/engine/shaders';

describe('a winter dusk on the ground', () => {
  it('the far side of the sky stays dark through the dusk under the horizon, and is gone by the night', () => {
    // in full down to the sun 4.6° under (sine 0.08), none from 8° under (0.14)
    expect(SKY_FS).toContain('clamp((sun.y + 0.14) / 0.06, 0.0, 1.0)');
    expect(SKY_FS).not.toContain('clamp((sun.y + 0.1) / 0.1, 0.0, 1.0)');
  });

  it('the roads are near black beside the snow: their ramps darker, only where the roads are drawn', () => {
    for (const v of WINTER_ROAD) {
      expect(v).toBeLessThan(-0.4);
      expect(v).toBeGreaterThan(-0.6);
    }
    expect(WORLD_VS).toContain('lutColor(ramp + sa) * (1.0 + uRampShift)');
    expect(WORLD_VS).toContain('lutColor(ramp + sb) * (1.0 + uRampShift)');
  });
});
