import { describe, expect, it } from 'vitest';
import {
  buildLUT, canopyColour, colour, FLASH_LIGHT, glowParams, greenColour, GROUND_SURFACE_NAMES, GROUND_SURFACE_START, imageryShade, isGreen, isMaterial, isWater, lightUniforms, LUT_ENTRIES, LUT_SIZE, LUT_TOTAL, MAT,
  material, OVERLAY_LUT_BASE, overcastSky, paletteAt, saturate, sunColour, sunlight, sunniness, pointValue, RAMP, RAMP_STEPS, rampGlowLevel, rampIndex, rgbOf, shadeColour, snowy, SNOW_FLAG, withGlow,
} from '../src/engine/palette';
import { RESOLVE_FS } from '../src/engine/shaders';

function entry(lut: Uint8Array, index: number): [number, number, number] {
  return [lut[index * 4], lut[index * 4 + 1], lut[index * 4 + 2]];
}

function luminance(c: readonly [number, number, number]): number {
  return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
}

describe('buildLUT', () => {
  const lut = buildLUT(paletteAt(45));

  it('matches tagged asphalt to adjoining generic asphalt across light and fog levels', () => {
    const tagged = GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf('asphalt');
    for (const table of [lut, buildLUT(paletteAt(-18))]) {
      for (let base = 0; base < LUT_TOTAL; base += LUT_SIZE) {
        for (let step = 0; step < RAMP_STEPS; step++) {
          expect(entry(table, base + tagged * RAMP_STEPS + step))
            .toEqual(entry(table, base + MAT.ASPHALT * RAMP_STEPS + step));
        }
      }
    }
  });

  it('retains differences between bright paints in full sun and preserves midtones', () => {
    const [white, cream, grey] = imageryShade([255, 235, 120], 11);
    expect(white).toBeLessThan(255);
    expect(white).toBeGreaterThan(cream);
    expect(cream).toBeGreaterThan(grey);
    expect(grey).toBeCloseTo(144);
  });

  it('holds the material ramps, plain and per glow level, in whole 256-entry rows', () => {
    expect(LUT_TOTAL % LUT_SIZE).toBe(0);
    expect(LUT_SIZE % 256).toBe(0);
    expect(LUT_ENTRIES % 256).toBe(0);
    expect(lut.length).toBe(LUT_ENTRIES * 4);
    expect(MAT.SEA * RAMP_STEPS).toBeLessThan(LUT_SIZE);
    for (let i = 0; i <= MAT.SEA * RAMP_STEPS + 15; i++) expect(lut[i * 4 + 3]).toBe(255);
  });

  it('is not limited to 6-bit DAC levels any more', () => {
    const levels = new Set<number>();
    for (let i = 0; i < LUT_SIZE * 4; i++) if (i % 4 !== 3) levels.add(lut[i]);
    const sixBit = new Set(Array.from({ length: 64 }, (_, q) => Math.round((q * 255) / 63)));
    expect([...levels].some((v) => !sixBit.has(v))).toBe(true);
  });

  it('material lighting ramps are monotonic in brightness (steps 0..11)', () => {
    for (const ramp of [RAMP.GRASS, RAMP.WATER, RAMP.CONCRETE, RAMP.BRICK]) {
      let prev = -1;
      for (let s = 0; s < 12; s++) {
        const l = luminance(entry(lut, rampIndex(ramp, s)));
        expect(l).toBeGreaterThan(prev);
        prev = l;
      }
    }
  });

  it('fog end of every material ramp equals the sky horizon color', () => {
    const horizon = entry(lut, rampIndex(RAMP.SKY, 15));
    for (let ramp = 0; ramp < 12; ramp++) {
      expect(entry(lut, ramp * RAMP_STEPS + 15)).toEqual(horizon);
    }
  });

  it('emissive and HUD ramps do not darken at night', () => {
    const day = buildLUT(paletteAt(45));
    const night = buildLUT(paletteAt(-20));
    for (const ramp of [RAMP.EMISSIVE, RAMP.HUD_GREEN, RAMP.HUD_AMBER]) {
      for (let s = 0; s < RAMP_STEPS; s++) {
        const i = rampIndex(ramp, s);
        expect(entry(night, i)).toEqual(entry(day, i));
      }
    }
    expect(luminance(entry(night, rampIndex(RAMP.GRASS, 8)))).toBeLessThan(
      luminance(entry(day, rampIndex(RAMP.GRASS, 8))),
    );
  });
});

describe('paletteAt', () => {
  it('returns stable keyframes outside transition zones', () => {
    expect(paletteAt(-30)).toEqual(paletteAt(-8));
    expect(paletteAt(45)).toEqual(paletteAt(90));
  });
  it('interpolates continuously through dusk', () => {
    const a = paletteAt(-0.001);
    const b = paletteAt(0.001);
    expect(Math.abs(a.horizon[0] - b.horizon[0])).toBeLessThan(1);
  });
});

describe('sunset sky', () => {
  const hue = ([r, g, b]: readonly number[]) => {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };

  it('keeps a pale horizon below a blue sky at clear sunset', () => {
    for (const elevation of [-0.61, 0, 0.09]) {
      const p = paletteAt(elevation, 1);
      const lut = buildLUT(p);
      const mid = entry(lut, rampIndex(RAMP.SKY, 4));
      const low = entry(lut, rampIndex(RAMP.SKY, 8));
      expect(mid[2]).toBeGreaterThan(mid[1]);
      expect(mid[1]).toBeGreaterThan(mid[0]);
      expect(luminance(low)).toBeGreaterThan(210);
      expect(luminance(low)).toBeGreaterThan(luminance(mid) + 18);
      expect(low[0]).toBeGreaterThan(low[2]);
      expect(p.sunGlow[1] - p.sunGlow[2]).toBeGreaterThan(70);
      expect(p.tint[2]).toBeGreaterThan(p.tint[0]);
    }
  });

  it('fades clear dusk with cloud, winter and solar elevation, leaving dawn alone', () => {
    const strength = (el: number, clear = 1, morning = false, winter = 0) =>
      lightUniforms(paletteAt(el, clear, morning, winter)).clearDusk;
    expect(strength(0)).toBe(1);
    expect(strength(0, 0.5)).toBe(0.5);
    expect(strength(0, 1, false, 0.5)).toBe(0.5);
    expect(strength(0, 1, false, 1)).toBe(0);
    expect(strength(0, 1, true)).toBe(0);
    expect(lightUniforms(overcastSky(paletteAt(0, 1), 1)).clearDusk).toBe(0);
    for (const el of [-8, -4, 12, 20]) expect(strength(el)).toBe(0);
    for (const el of [-4, -1, 0, 12]) {
      const a = paletteAt(el - 0.001, 1), b = paletteAt(el + 0.001, 1);
      for (const field of ['skyMid', 'skyLow', 'horizon', 'tint'] as const) {
        a[field].forEach((c, i) => expect(Math.abs(c - b[field][i])).toBeLessThan(1));
      }
    }
  });

  it('under cloud cover runs violet at the zenith, magenta half-way down, orange above the horizon, orange toward the sun', () => {
    const lut = buildLUT(paletteAt(0));
    const zenith = hue(entry(lut, rampIndex(RAMP.SKY, 0)));
    const mid = hue(entry(lut, rampIndex(RAMP.SKY, 4)));
    const low = hue(entry(lut, rampIndex(RAMP.SKY, 8)));
    const glow = entry(lut, MAT.SKY_GLOW * RAMP_STEPS + 8);
    expect(zenith).toBeGreaterThan(250);
    expect(zenith).toBeLessThan(290);
    expect(mid).toBeGreaterThan(310);
    expect(low).toBeGreaterThan(10);
    expect(low).toBeLessThan(30);
    expect(hue(glow)).toBeGreaterThan(15);
    expect(hue(glow)).toBeLessThan(25);
    expect(lightUniforms(paletteAt(0)).sunGlow).toBe(1);
  });

  it('keeps the cool morning sky under cloud cover', () => {
    const lut = buildLUT(paletteAt(0, 0, true));
    for (const s of [0, 4, 8]) {
      const h = hue(entry(lut, rampIndex(RAMP.SKY, s)));
      expect(h).toBeGreaterThan(180);
      expect(h).toBeLessThan(240);
    }
    expect(lightUniforms(paletteAt(0, 0, true)).sunGlow).toBe(1);
    expect(paletteAt(45, 1, true)).toEqual(paletteAt(45, 1));
  });

  it('carries the low sun tint into its halo and the clear morning and winter horizons', () => {
    for (const morning of [false, true]) {
      for (const el of [-0.25, 0, 1, 2]) {
        const p = paletteAt(el, 1, morning, 1);
        const lut = buildLUT(p);
        const halo = entry(lut, MAT.SKY_GLOW * RAMP_STEPS + 8);
        expect(Math.abs(hue(halo) - hue(sunColour(el)))).toBeLessThan(4);
        expect(p.skyLow[0]).toBeGreaterThan(p.skyLow[1]);
        expect(p.skyLow[1]).toBeGreaterThan(p.skyLow[2]);
        expect(p.skyMid[2]).toBeGreaterThan(p.skyMid[0]);
        expect(p.zenith[2]).toBeGreaterThan(p.zenith[0]);
        expect(p.horizon[0]).toBeGreaterThan(paletteAt(el, 0, morning, 1).horizon[0]);
      }
    }
    const blueHour = paletteAt(-5, 1, true, 1);
    expect(blueHour.skyLow[2]).toBeGreaterThan(blueHour.skyLow[0]);
  });

  it('lays a glitter path on the water under a low sun only', () => {
    expect(lightUniforms(paletteAt(0)).glitter[0]).toBe(1);
    expect(lightUniforms(paletteAt(45)).glitter[0]).toBe(0);
  });

  it('stores distinct palette colours for the haze and the low sky', () => {
    // from civil twilight on (at night everything is dark anyway), cloudy and sunny
    for (const sunny of [0, 1]) {
      for (let el = -4; el <= 20; el += 0.5) {
        const lut = buildLUT(paletteAt(el, sunny));
        const sky = entry(lut, rampIndex(RAMP.SKY, 8)), haze = entry(lut, rampIndex(RAMP.SKY, 15));
        expect(Math.hypot(sky[0] - haze[0], sky[1] - haze[1], sky[2] - haze[2]), `sun ${el}°, sunny ${sunny}`).toBeGreaterThan(40);
      }
    }
  });

  it('keeps the cloudy day and night skies as they were: a straight line from zenith to haze, no glow', () => {
    for (const el of [45, -20]) {
      const p = paletteAt(el, 0);
      const lut = buildLUT(p);
      for (let s = 0; s < 9; s++) {
        const want = p.zenith.map((z, i) => Math.round(z + (p.horizon[i] - z) * (s / 15)));
        expect(entry(lut, rampIndex(RAMP.SKY, s))).toEqual(want);
      }
      expect(lightUniforms(p).sunGlow).toBe(0);
    }
  });

  it('water mirrors the violet-pink sky at sunset, and is plain blue by day', () => {
    const blueish = (c: readonly number[]) => c[2] > c[0] && c[2] > c[1];
    const dusk = buildLUT(paletteAt(0)), day = buildLUT(paletteAt(45));
    const w = entry(dusk, rampIndex(RAMP.WATER, 9));
    expect(w[0]).toBeGreaterThan(w[1]); // red over green: purple-pink, not blue-grey
    expect(entry(dusk, rampIndex(RAMP.SEA, 9))).toEqual(w);
    expect(blueish(entry(day, rampIndex(RAMP.WATER, 9)))).toBe(true);
  });
});

describe('sunny weather', () => {
  const sat = (c: readonly number[]) => (Math.max(...c) - Math.min(...c)) / Math.max(...c);
  const lum = (c: readonly number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

  it('sunniness: clear and few clouds are fully sunny, overcast not at all', () => {
    expect(sunniness(0)).toBe(1);
    expect(sunniness(30)).toBe(1);
    expect(sunniness(60)).toBeCloseTo(0.5);
    expect(sunniness(90)).toBe(0);
    expect(sunniness(100)).toBe(0);
    expect(sunniness(undefined)).toBe(1);
  });

  it('a sunny day as an aerial photograph has it: a lighter cyan-blue sky, a deep part up high, palest over the haze; plain white light, colours as they are, the aureole round the sun; a cloudy day as before', () => {
    const cloudy = paletteAt(45, 0), sunny = paletteAt(45, 1);
    expect(cloudy).toEqual(paletteAt(45));
    expect(cloudy.saturation).toBe(1);
    expect(sunny.saturation).toBe(1);
    expect(sunny.lightMul).toBe(cloudy.lightMul);
    // white light: no channel of the tint more than a few per cent off
    for (const v of sunny.tint) expect(Math.abs(v - 1)).toBeLessThan(0.05);
    // the sky: lighter and less violet than the cloudy day's deep blue, cyan (green well over red)
    expect(lum(sunny.zenith)).toBeGreaterThan(lum(cloudy.zenith));
    expect(sat(sunny.zenith)).toBeLessThan(sat(cloudy.zenith));
    expect(sunny.zenith[1] - sunny.zenith[0]).toBeGreaterThan(50);
    expect(lum(sunny.skyLow)).toBeGreaterThan(lum(sunny.skyMid));
    expect(lum(sunny.horizon)).toBeLessThan(lum(sunny.skyLow));
    // a strong aureole in clear weather, a faint one under cloud
    expect(sunny.aureole).toBe(1);
    expect(cloudy.aureole).toBeGreaterThan(0);
    expect(cloudy.aureole).toBeLessThan(0.5);
    expect(lightUniforms(sunny).aureole).toBe(1);
    // the ground is shaded as under the cloudy day's light, only harder (lightUniforms)
    const grass = [70, 110, 60] as const;
    const a = shadeColour(grass, 9, cloudy), b = shadeColour(grass, 9, sunny);
    for (let i = 0; i < 3; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(10);
    expect(lightUniforms(sunny).saturation).toBe(sunny.saturation);
  });

  it('holds on to clear twilight while the ground darkens, then reaches the same night', () => {
    expect(paletteAt(-30, 1)).toEqual(paletteAt(-30, 0));
    expect(paletteAt(-12, 1)).toEqual(paletteAt(-30, 0));
    expect(luminance(paletteAt(-6, 1).skyMid)).toBeGreaterThan(100);
    expect(luminance(paletteAt(-6, 1).skyMid)).toBeGreaterThan(luminance(paletteAt(-6, 0).skyMid));
    for (const morning of [false, true]) {
      for (let step = -120; step < 0; step++) {
        const a = paletteAt(step / 10, 1, morning);
        const b = paletteAt((step + 1) / 10, 1, morning);
        expect(b.lightMul).toBeGreaterThanOrEqual(a.lightMul);
        expect(Math.abs(luminance(a.skyMid) - luminance(b.skyMid))).toBeLessThan(5);
      }
    }
    // the sunset's livelier colours give way to the day's plain ones as the sun climbs
    const s = paletteAt(3, 1).saturation;
    expect(s).toBeGreaterThan(paletteAt(45, 1).saturation);
    expect(s).toBeLessThan(paletteAt(0, 1).saturation);
    expect(paletteAt(3, 1).aureole).toBeLessThan(paletteAt(45, 1).aureole);
    expect(paletteAt(-4, 1).aureole).toBe(0);
  });

  it('saturate keeps greys and the luminance, clamps to 0..255', () => {
    expect(saturate([100, 100, 100], 2)).toEqual([100, 100, 100]);
    const c = saturate([200, 120, 60], 1.4);
    expect(lum(c)).toBeCloseTo(lum([200, 120, 60]), 0);
    expect(Math.max(...saturate([250, 20, 20], 3))).toBe(255);
  });
});

describe('face colours', () => {
  it('pack any RGB colour exactly, apart from material ramps, glow levels and the snow flag', () => {
    const c = colour(123, 45, 67);
    expect(rgbOf(c)).toEqual([123, 45, 67]);
    expect(isMaterial(c)).toBe(false);
    expect(isMaterial(RAMP.GRASS)).toBe(true);
    expect(RAMP.SEA).toBe(material(MAT.SEA));
    const g = withGlow(snowy(c), 5);
    expect(rampGlowLevel(g)).toBe(5);
    expect(g & SNOW_FLAG).not.toBe(0);
    expect(rgbOf(g)).toEqual([123, 45, 67]);
    expect(rampGlowLevel(withGlow(g, 2))).toBe(2);
    expect(g).toBeGreaterThan(0); // unsigned: fits a Uint32Array as it is
    expect(new Uint32Array([g])[0]).toBe(g);
  });

  it('an RGB colour is lit dark → bright, fogs toward the horizon and darkens at night', () => {
    const day = paletteAt(60), night = paletteAt(-30);
    const c = [38, 58, 32] as const;
    const lum = (v: readonly number[]) => v[0] + v[1] + v[2];
    for (let s = 1; s < 12; s++) expect(lum(shadeColour(c, s, day))).toBeGreaterThan(lum(shadeColour(c, s - 1, day)));
    const full = shadeColour(c, 11, day);
    const fractional = shadeColour(c, 4.25, day);
    for (let i = 0; i < 3; i++) {
      expect(fractional[i]).toBeCloseTo(0.75 * shadeColour(c, 4, day)[i] + 0.25 * shadeColour(c, 5, day)[i]);
      expect(shadeColour(c, 11.5, day)[i]).toBeCloseTo(full[i] + (day.horizon[i] - full[i]) * 0.125);
    }
    expect(shadeColour(c, 15, day)).toEqual(day.horizon);
    expect(lum(shadeColour(c, 9, night))).toBeLessThan(lum(shadeColour(c, 9, day)));
    // a street-lit level lights it better than the night sky does
    expect(lum(shadeColour(c, 9, night, 7))).toBeGreaterThan(lum(shadeColour(c, 9, night)));
  });

  it('the shader gets the light of every glow level and the haze as uniforms', () => {
    const night = paletteAt(-30);
    const u = lightUniforms(night);
    expect(u.levels).toHaveLength(24);
    expect(u.levels[0]).toBeCloseTo(night.lightMul * night.tint[0]);
    const g7 = glowParams(night, 7);
    expect(u.levels[21 + 1]).toBeCloseTo(g7.lightMul * g7.tint[1]);
    expect([...u.haze].map((v) => Math.round(v * 255))).toEqual(night.horizon.map(Math.round));
    expect(FLASH_LIGHT.levels.every((v) => v > 1)).toBe(true);
  });

  it('points carry a LUT index, or an RGB colour as a negative float', () => {
    expect(pointValue(RAMP.EMISSIVE, 13)).toBe(rampIndex(RAMP.EMISSIVE, 13));
    const v = pointValue(colour(255, 255, 255));
    expect(v).toBe(-0x1000000);
    expect(Math.fround(v)).toBe(v);
  });
});

describe('green and water colours', () => {
  it('greenColour keeps greens and pulls other colours to the nearest green land colour', () => {
    const green = colour(0, 255, 0);
    expect(greenColour(green)).toBe(green);
    for (const c of [colour(170, 170, 170), colour(255, 0, 0), colour(170, 85, 0), colour(45, 49, 65)]) {
      const g = greenColour(withGlow(c, 3));
      expect(isGreen(rgbOf(g))).toBe(true);
      expect(rampGlowLevel(g)).toBe(3);
    }
    expect(greenColour(RAMP.FOREST)).toBe(RAMP.FOREST);
    expect(isWater([0, 0, 170])).toBe(true);
    expect(isWater([45, 49, 65])).toBe(false); // bluish grey
    expect(isWater([100, 100, 100])).toBe(false);
  });
});

describe('overlay LUT row', () => {
  it('maps keep their daytime colours at night; HUD and sky-coloured panels follow row 0', () => {
    const day = buildLUT(paletteAt(45));
    const night = buildLUT(paletteAt(-20));
    // the colours the minimap uses (water, grass, forest, rock, snow)
    for (const i of [rampIndex(RAMP.WATER, 7), rampIndex(RAMP.WATER, 11), rampIndex(RAMP.GRASS, 7), rampIndex(RAMP.FOREST, 8), rampIndex(RAMP.ROCK, 6), rampIndex(RAMP.SNOW, 10)]) {
      expect(entry(night, OVERLAY_LUT_BASE + i)).toEqual(entry(day, i));
      expect(luminance(entry(night, i))).toBeLessThan(luminance(entry(day, i))); // the world itself does darken
    }
    for (const i of [rampIndex(RAMP.HUD_GREEN, 13), rampIndex(RAMP.SKY, 2), rampIndex(RAMP.EMISSIVE, 13)]) {
      expect(entry(night, OVERLAY_LUT_BASE + i)).toEqual(entry(night, i));
    }
    expect(RESOLVE_FS).toContain(`ivec2(int(o), ${OVERLAY_LUT_BASE / 256})`);
  });
});

describe('ice ramps (climate)', () => {
  const p = paletteAt(45);
  const lut = buildLUT(p);
  const LIT_STEP = 9;
  const lit = (ramp: number) => entry(lut, rampIndex(ramp, LIT_STEP));

  it('unfrozen seas look like any other water', () => {
    for (let s = 0; s < RAMP_STEPS; s++) expect(entry(lut, rampIndex(RAMP.SEA, s))).toEqual(entry(lut, rampIndex(RAMP.WATER, s)));
  });

  it('frozen inland water is light grey ice and a frozen sea steel grey, always in the LUT', () => {
    const [ir, ig, ib] = lit(material(MAT.ICE));
    expect(Math.max(ir, ig, ib) - Math.min(ir, ig, ib)).toBeLessThan(16); // grey, not blue
    expect(ir).toBeGreaterThan(140); // light
    const [sr, sg, sb] = lit(material(MAT.SEA_ICE));
    expect(sb).toBeGreaterThan(sr); // a cool steel grey
    expect(sb - sr).toBeLessThan(40); // ...not blue water any more
    expect(sr + sg + sb).toBeLessThan(ir + ig + ib); // darker than the ice
    const [wr, , wb] = lit(RAMP.WATER);
    expect(wb - wr).toBeGreaterThan(60); // open water stays clearly blue
  });

  it('ice does not mirror the sky', () => {
    const plain = buildLUT({ ...paletteAt(0), waterSky: 0 });
    for (const m of [MAT.ICE, MAT.SEA_ICE]) {
      expect(entry(buildLUT(paletteAt(0)), rampIndex(material(m), 9))).toEqual(entry(plain, rampIndex(material(m), 9)));
    }
  });

  it('glacier and piste ramps are populated in the LUT and cool-tinted relative to snow', () => {
    const [gr, gg, gb] = lit(RAMP.GLACIER);
    const [pr, pg, pb] = lit(RAMP.PISTE);
    const [sr, sg, sb] = lit(RAMP.SNOW);
    expect(gb).toBeGreaterThan(gr);
    expect(gb - gr).toBeGreaterThan(30);
    expect(pb).toBeGreaterThan(pr);
    expect(pr + pg + pb).toBeGreaterThan(gr + gg + gb);
    expect(sr + sg + sb).toBeGreaterThan(pr + pg + pb);

    const [tr, tg, tb] = lit(RAMP.TRAIL);
    expect(tb).toBeGreaterThanOrEqual(tr); // cool compacted snow, not warm sand
    expect(tr + tg + tb).toBeLessThan(sr + sg + sb); // darker than surrounding raw snow
  });
});

describe('land palette', () => {
  it('has 240 distinct colours', async () => {
    const { LAND_PALETTE, LAND_PALETTE_SIZE } = await import('../src/engine/palette');
    const { LAND_PALETTE_6BIT } = await import('../src/engine/land-palette');
    expect(LAND_PALETTE).toHaveLength(LAND_PALETTE_SIZE);
    expect(new Set(LAND_PALETTE_6BIT.map((c) => c.join(','))).size).toBe(LAND_PALETTE_SIZE);
    for (const c of LAND_PALETTE_6BIT) for (const v of c) expect(v >= 0 && v <= 63 && Number.isInteger(v)).toBe(true);
  });

  it('keeps muted warm colours (Grand Canyon sand)', async () => {
    const { LAND_PALETTE, nearestLand } = await import('../src/engine/palette');
    const sat = ([r, g, b]: readonly number[]) => (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b);
    for (const sand of [[136, 119, 98], [151, 132, 109], [176, 157, 131]]) {
      const [r, g, b] = sand;
      const c = LAND_PALETTE[nearestLand(r, g, b)];
      expect(sat(c)).toBeGreaterThan(0.15);
      expect(Math.hypot(c[0] - sand[0], c[1] - sand[1], c[2] - sand[2])).toBeLessThan(15);
    }
  });

  it('foliage over any land colour is green', async () => {
    const { greenColour, isGreen, LAND_PALETTE, LAND_PALETTE_SIZE, colourOf, rgbOf } = await import('../src/engine/palette');
    for (let k = 0; k < LAND_PALETTE_SIZE; k++) expect(isGreen(rgbOf(greenColour(colourOf(LAND_PALETTE[k]))))).toBe(true);
  });
});

describe('land palette generator', () => {
  it('builds distinct 6-bit colours: the greys plus the imagery colours', async () => {
    const { addToHistogram, buildLandPalette } = await import('../src/tools/land-palette-gen');
    const h = new Map<number, number>();
    const px: number[] = [];
    for (let i = 0; i < 400; i++) px.push(120 + (i % 40), 100 + (i % 30), 80 + (i % 20), 255); // sand
    for (let i = 0; i < 100; i++) px.push(30 + (i % 10), 70 + (i % 20), 30, 255); // forest
    addToHistogram(h, px);
    const p = buildLandPalette(h, 40);
    expect(p).toHaveLength(40);
    expect(new Set(p.map((c) => c.join(','))).size).toBe(40);
    expect(p.filter(([r, g, b]) => r === g && g === b).length).toBeGreaterThanOrEqual(16);
    expect(p.some(([r, g, b]) => r > b + 5 && r >= g)).toBe(true); // a warm one
    expect(p.some(([r, g, b]) => g > r + 5 && g > b + 5)).toBe(true); // a green one
  });
});

describe('sunlight and skylight', () => {
  const sumOf = (c: readonly number[]) => c[0] + c[1] + c[2];
  it('the sun is white high up and turns yellow, orange, then red toward the horizon', () => {
    const at = (deg: number, h = 0) => sunlight(Math.sin((deg * Math.PI) / 180), h);
    const noon = at(60);
    expect(noon.rgb[1]).toBeGreaterThan(0.95);
    expect(noon.rgb[2]).toBeGreaterThan(0.9);
    expect(noon.strength).toBeGreaterThan(0.95);
    let prev = noon;
    for (const deg of [30, 15, 8, 4, 1]) {
      const s = at(deg);
      expect(s.rgb[0]).toBe(1);
      expect(s.rgb[2]).toBeLessThan(prev.rgb[2]);
      expect(s.rgb[1]).toBeLessThan(prev.rgb[1]);
      expect(s.rgb[2]).toBeLessThan(s.rgb[1]); // warm: blue goes first
      expect(s.strength).toBeLessThanOrEqual(prev.strength);
      prev = s;
    }
    expect(at(1).rgb[1]).toBeLessThan(0.3); // red near the horizon
    expect(at(-3).strength).toBe(0); // set
  });

  it('a raised point sees over the curve: clouds and peaks keep a set sun, and through less air', () => {
    const s = Math.sin((-1.5 * Math.PI) / 180);
    expect(sunlight(s, 0).strength).toBe(0);
    expect(sunlight(s, 5000).strength).toBeGreaterThan(0); // dip at 5 km ~2.3°
    const low = Math.sin((5 * Math.PI) / 180);
    expect(sumOf(sunlight(low, 8000).rgb)).toBeGreaterThan(sumOf(sunlight(low, 0).rgb));
  });

  it('a clear sky gives hard light, overcast soft light mostly from the sky', () => {
    const p = paletteAt(45, 1);
    const clear = lightUniforms(p, 1), overcast = lightUniforms(p, 0);
    expect(clear.sky[3]).toBeLessThan(overcast.sky[3]);
    expect(clear.direct[0]).toBe(1);
    expect(overcast.direct[0]).toBe(0);
  });

  it('shade is blue under a clear sky through sunset; the skylight hue has luminance 1', () => {
    const lum = (u: Float32Array) => 0.299 * u[0] + 0.587 * u[1] + 0.114 * u[2];
    const day = lightUniforms(paletteAt(45, 1), 1).sky, dusk = lightUniforms(paletteAt(0, 1), 1).sky;
    expect(lum(day)).toBeCloseTo(1, 5);
    expect(lum(dusk)).toBeCloseTo(1, 5);
    expect(day[2]).toBeGreaterThan(day[0]);
    expect(dusk[2]).toBeGreaterThan(dusk[1]);
    expect(dusk[0]).toBeLessThan(dusk[1]);
  });
});

describe('tree canopy', () => {
  it('is darker and cooler than the ground it grows on, as crowns are from the air', () => {
    const lum = (c: readonly number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    for (const ground of [[101, 113, 73], [90, 103, 66], [48, 62, 52]] as const) {
      const c = rgbOf(canopyColour(colour(ground[0], ground[1], ground[2])));
      expect(lum(c)).toBeLessThanOrEqual(lum(ground) + 0.5);
      expect(c[2] - c[0]).toBeGreaterThanOrEqual(ground[2] - ground[0]);
    }
    expect(canopyColour(RAMP.FOREST)).toBe(RAMP.FOREST);
  });
});
