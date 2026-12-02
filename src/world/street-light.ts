/**
 * The light the street lamps throw round the camera, as a map: two bytes a cell of CELL_M, SIZE
 * cells a side, north up in the world's own frame (x east, z south), centred near the camera.
 * Every lamp adds a pool of RADIUS_M on the ground, brightest under it (the first byte), and a
 * wider, fainter light out to WIDE_M (the second): what a wall standing back from the street
 * catches, facing the lamps, and a little of it the ground (GROUND_WIDE). The lamps of a street run
 * together. The world shader (WORLD_FS uStreetMap) reads it smoothly and lights the ground by it,
 * and the houses' walls up to TOP_M — the height a street lamp's light reaches — in STEPS steps. It replaces the faces' own night glow (night-glow.ts), which lit every face of a
 * built-up place alike.
 *
 * The map is made again when the camera has moved RECENTRE_M from its centre or the lamps round it
 * have changed (tiles loaded, dropped, the world's origin moved).
 */
export const STREET_LIGHT = {
  SIZE: 512,
  CELL_M: 8,
  RADIUS_M: 18,
  WIDE_M: 64,
  /** a lamp's wide light against its pool, at the lamp */
  WIDE_SHARE: 0.6,
  /** the share of the wide light the ground takes besides the pools */
  GROUND_WIDE: 0.3,
  RECENTRE_M: 256,
  TOP_M: 12,
  STEPS: 5,
  /** the light's colour at full strength, as a share of white daylight on the same face: sodium orange */
  RGB: [0.8, 0.52, 0.22] as [number, number, number],
  /** the most a face is brightened, times its night colour */
  MAX_GAIN: 8,
} as const;

/** the lamps of one tile: its placement in the world (x, y, z, yaw: renderer setPlacement) and its lamp points (x, y, z, value a lamp, tile frame) */
export interface LampSet {
  offset: ArrayLike<number>;
  lamps: Float32Array;
}

const LAMP_STRIDE = 4;

/** the map's centre for a camera at x, z: snapped, so it holds still while the camera moves less than RECENTRE_M / 2 */
export function mapCentre(x: number, z: number): [number, number] {
  const s = STREET_LIGHT.RECENTRE_M;
  return [Math.round(x / s) * s + 0, Math.round(z / s) * s + 0]; // + 0: no minus zero
}

/** a lamp's light at `r` metres from the point under it, 0..1 */
export function lampFalloff(r: number): number {
  const q = 1 - (r * r) / (STREET_LIGHT.RADIUS_M * STREET_LIGHT.RADIUS_M);
  return q > 0 ? q * q : 0;
}

/** a lamp's wide light at `r` metres from the point under it, 0..WIDE_SHARE */
export function lampWide(r: number): number {
  const q = 1 - (r * r) / (STREET_LIGHT.WIDE_M * STREET_LIGHT.WIDE_M);
  return q > 0 ? STREET_LIGHT.WIDE_SHARE * q * q : 0;
}

/**
 * The map round a centre, two bytes a cell: the pools (255 the light right under a lamp; more lamps
 * on one spot add no more), then the wide light (255 where several lamps' add up to a pool's). Row
 * j, column i is the cell whose corner is at x0 + i·CELL_M, z0 + j·CELL_M, where x0 = cx − SIZE·CELL_M/2.
 */
export function streetLightMap(cx: number, cz: number, sets: readonly LampSet[]): Uint8Array {
  const { SIZE, CELL_M, WIDE_M } = STREET_LIGHT;
  const half = (SIZE * CELL_M) / 2;
  const x0 = cx - half, z0 = cz - half;
  const acc = new Float32Array(SIZE * SIZE), wide = new Float32Array(SIZE * SIZE);
  const reach = Math.ceil(WIDE_M / CELL_M);
  for (const s of sets) {
    const yaw = s.offset.length > 3 ? s.offset[3] : 0;
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    for (let k = 0; k + LAMP_STRIDE - 1 < s.lamps.length; k += LAMP_STRIDE) {
      const lx = s.lamps[k], lz = s.lamps[k + 2];
      const x = lx * c - lz * sn + s.offset[0], z = lx * sn + lz * c + s.offset[2];
      const fi = (x - x0) / CELL_M - 0.5, fj = (z - z0) / CELL_M - 0.5;
      const i0 = Math.round(fi), j0 = Math.round(fj);
      if (i0 < -reach || j0 < -reach || i0 >= SIZE + reach || j0 >= SIZE + reach) continue;
      for (let j = Math.max(0, j0 - reach); j <= Math.min(SIZE - 1, j0 + reach); j++) {
        for (let i = Math.max(0, i0 - reach); i <= Math.min(SIZE - 1, i0 + reach); i++) {
          const r = Math.hypot(i - fi, j - fj) * CELL_M;
          if (r >= WIDE_M) continue;
          wide[j * SIZE + i] += lampWide(r);
          const v = lampFalloff(r);
          if (v > 0) acc[j * SIZE + i] += v;
        }
      }
    }
  }
  const out = new Uint8Array(SIZE * SIZE * 2);
  for (let k = 0; k < acc.length; k++) {
    out[2 * k] = Math.round(255 * Math.min(1, acc[k]));
    out[2 * k + 1] = Math.round(255 * Math.min(1, wide[k]));
  }
  return out;
}

/** what a map was made from: its centre and the lamps' tiles, so the same again is not made twice */
export function mapKey(cx: number, cz: number, sets: readonly LampSet[]): string {
  let h = 0;
  for (const s of sets) h = (Math.imul(h, 31) + Math.round(s.offset[0]) * 7 + Math.round(s.offset[2]) * 13 + s.lamps.length) | 0;
  return `${cx},${cz},${sets.length},${h}`;
}

/**
 * Keeps a renderer's street light map (renderer.setStreetLight) up to date for a camera and the
 * lamps round it: made again only when its centre or the lamps have changed. For the game
 * (main.ts) and the relief inspector alike.
 */
export class StreetLightFeed {
  private key = '';
  update(camX: number, camZ: number, sets: readonly LampSet[], put: (map: Uint8Array, cx: number, cz: number) => void): void {
    const [cx, cz] = mapCentre(camX, camZ);
    const key = mapKey(cx, cz, sets);
    if (key === this.key) return;
    this.key = key;
    put(streetLightMap(cx, cz, sets), cx, cz);
  }
}

/**
 * How many times its night colour a face under a lamp is brightened, by channel (WORLD_FS
 * uStreetGain): the lamp's light against the light the night leaves on it (the palette's lightMul ×
 * tint), so the pool is as bright by dusk as in the dead of night while the ground round it dims.
 */
export function streetGain(lightMul: number, tint: ArrayLike<number>): [number, number, number] {
  return STREET_LIGHT.RGB.map((v, i) => Math.min(STREET_LIGHT.MAX_GAIN, v / Math.max(lightMul * tint[i], 1e-3))) as [number, number, number];
}
