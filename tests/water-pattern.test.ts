import { expect, it } from 'vitest';
import { WATER_PATTERN, waterPatternPhases } from '../src/engine/water-pattern';
import { latLonToEnu, type LatLon } from '../src/world/geodesy';
import { LANDSCAPE_MASK_SCALE, PUDDLE_PERIOD_M, PuddleFrame } from '../src/world/precipitation';

it.each([[0.8, 0.6], [-0.37, Math.sqrt(1 - 0.37 ** 2)]])(
  'keeps every water colour texture on the same point across rebases (wind axis %s, %s)',
  (windX, windZ) => {
    const frame = new PuddleFrame();
    const before = { lat: 36.65320, lon: 28.91792 };
    const after = { lat: 36.62318, lon: 28.87614 };
    const point = { lat: 36.605, lon: 28.903 };
    const { driftM, bandM, bandStretch, streakM, streakStretch, shoalM } = WATER_PATTERN;
    const phase = new Float32Array(8);
    const sample = (origin: LatLon) => {
      frame.update(origin);
      waterPatternPhases(phase, frame.offset, windX, windZ);
      const [e, n] = latLonToEnu(origin, point.lat, point.lon, 0);
      const [, , c, s] = frame.transform;
      const x = c * e + s * n, z = s * e - c * n;
      const along = windX * x + windZ * z, across = -windZ * x + windX * z;
      return [x / driftM, z / driftM, along * bandStretch / bandM, across / bandM,
        along * streakStretch / streakM, across / streakM, x / shoalM, z / shoalM]
        .map((uv, i) => uv + phase[i]);
    };

    for (let i = 40; i > 0; i--) frame.update({ lat: before.lat + i * 0.03, lon: before.lon + i * 0.04 });
    const oldUv = sample(before);
    expect(Math.abs(frame.offset[0])).toBeGreaterThan(PUDDLE_PERIOD_M * LANDSCAPE_MASK_SCALE);
    const newUv = sample(after);
    for (const [i, uv] of oldUv.entries()) {
      const shift = uv - newUv[i];
      expect(shift - Math.round(shift)).toBeCloseTo(0, 4);
    }
  },
);
