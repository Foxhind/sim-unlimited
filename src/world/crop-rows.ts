import { tileRowMeters, type Tile } from './geodesy';
import type { P2 } from './ribbon-shapes';

export const CROP_ROWS_ATTR = 10;
export const CROP_ROWS_SIZE = 4;
export const CROP_ROWS_KIND = { farmland: 1, allotments: 2 } as const;
export const CROP_ROW_STYLE = {
  allotments: { pitchM: 2.6, fill: 0.57 },
  farmland: { pitchM: 5.5, fill: 0.64 },
} as const;
export const CROP_PLOT_PATH_M = 1;

export interface CropRows {
  origin: P2;
  along: P2;
  across: P2;
  kind: number;
  /** Index of this area in its tile's list of ground covers. */
  area: number;
}

const precedes = (a: P2, b: P2): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/** The whole outer ring sets the direction and phase, independent of the tile's origin and grid. */
export function cropRows(landuse: string | undefined, ring: readonly P2[], tile: Tile, grid: number): CropRows | undefined {
  if (landuse !== 'farmland' && landuse !== 'allotments') return;
  let origin = ring[0], end = origin, longest = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = precedes(ring[i], ring[j]) ? [ring[i], ring[j]] : [ring[j], ring[i]];
    const length = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
    // Use a stable tie break when opposite sides have the same length.
    const tolerance = Math.max(longest, length) * 1e-9;
    if (length > longest + tolerance || (length > 0 && Math.abs(length - longest) <= tolerance
      && (precedes(a, origin) || (a[0] === origin[0] && a[1] === origin[1] && precedes(b, end))))) {
      origin = a;
      end = b;
      longest = length;
    }
  }
  if (!longest) return;
  const metresPerCell = tileRowMeters(tile.z, tile.y + origin[1] / grid) / grid;
  const dx = (end[0] - origin[0]) * metresPerCell / Math.sqrt(longest);
  const dy = (end[1] - origin[1]) * metresPerCell / Math.sqrt(longest);
  return { origin, along: [dx, dy], across: [-dy, dx], kind: CROP_ROWS_KIND[landuse], area: 0 };
}

export function writeCropRows(target: number[] | Float32Array, offset: number, rows: CropRows, x: number, y: number): void {
  const dx = x - rows.origin[0], dy = y - rows.origin[1];
  target[offset] = dx * rows.along[0] + dy * rows.along[1];
  target[offset + 1] = dx * rows.across[0] + dy * rows.across[1];
  target[offset + 2] = rows.kind;
  target[offset + 3] = rows.area;
}
