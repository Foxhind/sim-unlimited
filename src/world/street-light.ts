import { STREET_LAMP } from '../engine/palette';
import { lampHead, TREE_STRIDE } from './props-mesher';

/**
 * A camera-local grid of fixtures shared by all receivers. Four RGBA16UI entries per cell
 * cost 2 MiB. Store the lamp temperature and deck flag together in W (zero for empty).
 * The shader evaluates distances from the actual fragment, not the centre of the cell.
 */
export const STREET_LIGHT = {
  SIZE: 256,
  CELL_M: 16,
  SLOTS: 4,
  RADIUS_M: 26,
  HEAD_M: lampHead(0, 0, 0, 0).y,
  RECENTRE_M: 256,
  // Local X/Z include a border for lamps outside the grid. Y covers -1024..15359 m.
  XZ_SCALE: 8,
  Y_SCALE: 4,
  Y_BIAS: 1024,
  RGB: [0.8, 0.52, 0.22] as [number, number, number],
  MAX_GAIN: 8,
  WHITE_RGB: 0.55,
  WHITE_MAX_GAIN: 20,
} as const;

/** the lamps of one tile: its placement in the world (x, y, z, yaw: renderer setPlacement) and its lamp points (x, y, z, value a lamp, tile frame) */
export interface LampSet {
  offset: ArrayLike<number>;
  lamps: Float32Array;
}

const LAMP_STRIDE = 4;

/** White spill from a decorated tree, at ordinary lamp height above the tree's foot. */
export function christmasTreeLamps(rows: Float32Array): Float32Array {
  const out = new Float32Array(rows.length / TREE_STRIDE * LAMP_STRIDE);
  for (let i = 0, k = 0; i < rows.length; i += TREE_STRIDE, k += LAMP_STRIDE) {
    out[k] = rows[i];
    out[k + 1] = rows[i + 1] + STREET_LIGHT.HEAD_M;
    out[k + 2] = rows[i + 2];
    out[k + 3] = STREET_LAMP.WHITE;
  }
  return out;
}

/** the map's centre for a camera at x, z: snapped, so it holds still while the camera moves less than RECENTRE_M / 2 */
export function mapCentre(x: number, z: number): [number, number] {
  const s = STREET_LIGHT.RECENTRE_M;
  return [Math.round(x / s) * s + 0, Math.round(z / s) * s + 0]; // + 0: no minus zero
}

const LAYER_STRIDE = STREET_LIGHT.SIZE ** 2 * 4;

function sameLevel(y: number, code: number, otherY: number, otherCode: number): boolean {
  return ((code ^ otherCode) & (STREET_LAMP.ELEVATED | STREET_LAMP.WHITE)) === 0 && Math.abs(y - otherY) < 3 * STREET_LIGHT.Y_SCALE;
}

/** Keep the closest lamps, preserving at least one per road level at a stacked junction. */
function lampSlot(map: Uint16Array, first: number, px: number, pz: number, lx: number, ly: number, lz: number, code: number): number {
  const end = first + STREET_LIGHT.SLOTS * LAYER_STRIDE;
  let covered = false;
  for (let p = first; p < end; p += LAYER_STRIDE) {
    if (!map[p + 3]) return p;
    if (map[p] === lx && map[p + 1] === ly && map[p + 2] === lz && map[p + 3] === code) return -1;
    covered ||= sameLevel(map[p + 1], map[p + 3], ly, code);
  }
  // The list is sorted. Only evict a lamp if a nearer one covers its level.
  const distance = (lx - px) ** 2 + (lz - pz) ** 2;
  for (let p = end - LAYER_STRIDE; p >= first; p -= LAYER_STRIDE) {
    if (covered && distance >= (map[p] - px) ** 2 + (map[p + 2] - pz) ** 2) break;
    const y = map[p + 1], value = map[p + 3];
    if (sameLevel(y, value, ly, code)) return p;
    for (let q = first; q < p; q += LAYER_STRIDE) {
      if (sameLevel(y, value, map[q + 1], map[q + 3])) return p;
    }
  }
  return -1;
}

/** Index every cell the light can reach, including lamps just beyond the grid boundary. */
export function streetLightMap(
  cx: number, cz: number, sets: readonly LampSet[],
  out: Uint16Array = new Uint16Array(LAYER_STRIDE * STREET_LIGHT.SLOTS),
): Uint16Array {
  const { SIZE, CELL_M, RADIUS_M, XZ_SCALE, Y_SCALE, Y_BIAS } = STREET_LIGHT;
  const half = SIZE * CELL_M / 2;
  out.fill(0);
  for (const { lamps, offset } of sets) {
    const yaw = offset[3] ?? 0, cos = Math.cos(yaw), sin = Math.sin(yaw);
    for (let k = 0; k + 3 < lamps.length; k += LAMP_STRIDE) {
      const x = lamps[k] * cos - lamps[k + 2] * sin + offset[0] - cx + half;
      const z = lamps[k] * sin + lamps[k + 2] * cos + offset[2] - cz + half;
      const i0 = Math.max(0, Math.floor((x - RADIUS_M) / CELL_M)), i1 = Math.min(SIZE - 1, Math.floor((x + RADIUS_M) / CELL_M));
      const j0 = Math.max(0, Math.floor((z - RADIUS_M) / CELL_M)), j1 = Math.min(SIZE - 1, Math.floor((z + RADIUS_M) / CELL_M));
      if (i0 > i1 || j0 > j1) continue;
      const lx = Math.round((x + RADIUS_M) * XZ_SCALE), lz = Math.round((z + RADIUS_M) * XZ_SCALE);
      const ly = Math.round((lamps[k + 1] + offset[1] + Y_BIAS) * Y_SCALE);
      const code = lamps[k + 3] & (STREET_LAMP.WHITE | STREET_LAMP.ELEVATED | (STREET_LAMP.LEVELS - 1));
      const packed = code | 0x8000; // Occupied, even for the warmest ground lamp.
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = ((i + 0.5) * CELL_M + RADIUS_M) * XZ_SCALE;
        const pz = ((j + 0.5) * CELL_M + RADIUS_M) * XZ_SCALE;
        // Reject the corners of the bounding square before they compete for slots.
        const dx = Math.max(0, Math.abs(lx - px) - CELL_M * XZ_SCALE / 2);
        const dz = Math.max(0, Math.abs(lz - pz) - CELL_M * XZ_SCALE / 2);
        if (dx * dx + dz * dz >= (RADIUS_M * XZ_SCALE) ** 2) continue;
        let target = lampSlot(out, (j * SIZE + i) * 4, px, pz, lx, ly, lz, packed);
        if (target < 0) continue;
        // Keep nearest first. A pole hidden by a bridge moves to the end of the source
        // list but must leave the lighting grid unchanged.
        const distance = (lx - px) ** 2 + (lz - pz) ** 2;
        while (target >= LAYER_STRIDE) {
          const prev = target - LAYER_STRIDE;
          const d = (out[prev] - px) ** 2 + (out[prev + 2] - pz) ** 2;
          if (d < distance || (d === distance && (out[prev] < lx || (out[prev] === lx && out[prev + 2] <= lz)))) break;
          out[target] = out[prev];
          out[target + 1] = out[prev + 1];
          out[target + 2] = out[prev + 2];
          out[target + 3] = out[prev + 3];
          target = prev;
        }
        out[target] = lx;
        out[target + 1] = ly;
        out[target + 2] = lz;
        out[target + 3] = packed;
      }
    }
  }
  return out;
}

/** what a map was made from: its centre and the lamps' tiles, so the same again is not made twice */
export function mapKey(cx: number, cz: number, sets: readonly LampSet[]): string {
  let h = 0;
  for (const { offset, lamps } of sets) {
    h = (Math.imul(h, 31) + Math.round(offset[0] * STREET_LIGHT.XZ_SCALE) * 7 + Math.round(offset[2] * STREET_LIGHT.XZ_SCALE) * 13 + lamps.length) | 0;
    h = (Math.imul(h, 31) + Math.round(offset[1] * STREET_LIGHT.Y_SCALE) + Math.round((offset[3] ?? 0) * 1e5)) | 0;
  }
  return `${cx},${cz},${sets.length},${h}`;
}

/**
 * Keeps a renderer's street light map (renderer.setStreetLight) up to date for a camera and the
 * lamps round it: made again only when its centre or the lamps have changed. For the game
 * (main.ts) and the relief inspector alike.
 */
export class StreetLightFeed {
  private key = '';
  private map?: Uint16Array;
  update(camX: number, camZ: number, sets: readonly LampSet[], put: (map: Uint16Array, cx: number, cz: number) => void): void {
    const [cx, cz] = mapCentre(camX, camZ);
    const key = mapKey(cx, cz, sets);
    if (key === this.key) return;
    this.key = key;
    this.map = streetLightMap(cx, cz, sets, this.map);
    put(this.map, cx, cz);
  }
}

/**
 * How many times its night colour a face under a lamp is brightened, by channel (WORLD_FS
 * uStreetGain): the lamp's light against the light the night leaves on it (the palette's lightMul ×
 * tint), so the pool is as bright by dusk as in the dead of night while the ground round it dims.
 */
export function streetGain(lightMul: number, tint: ArrayLike<number>, white = false): [number, number, number] {
  const cap = white ? STREET_LIGHT.WHITE_MAX_GAIN : STREET_LIGHT.MAX_GAIN;
  return STREET_LIGHT.RGB.map((v, i) => Math.min(cap, (white ? STREET_LIGHT.WHITE_RGB : v) / Math.max(lightMul * tint[i], 1e-3))) as [number, number, number];
}
