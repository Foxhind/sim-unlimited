export const WATER_PATTERN = {
  driftM: 32768,
  bandM: 8192,
  bandStretch: 0.32,
  streakM: 1536,
  streakStretch: 0.24,
  shoalM: 384,
} as const;

/** Wrap each repeating texture in UV space, after applying its own scale and axes. */
export function waterPatternPhases(
  out: Float32Array, [x, z]: readonly [number, number], windX: number, windZ: number,
): void {
  const { driftM, bandM, bandStretch, streakM, streakStretch, shoalM } = WATER_PATTERN;
  const along = windX * x + windZ * z;
  const across = -windZ * x + windX * z;
  out[0] = (x / driftM) % 1;
  out[1] = (z / driftM) % 1;
  out[2] = (along * bandStretch / bandM) % 1;
  out[3] = (across / bandM) % 1;
  out[4] = (along * streakStretch / streakM) % 1;
  out[5] = (across / streakM) % 1;
  out[6] = (x / shoalM) % 1;
  out[7] = (z / shoalM) % 1;
}
