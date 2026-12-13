import { tileLattice, tileSizeMeters, type Tile } from './geodesy';
import { signedOutlineDistance } from './level-outline';
import { parseLength } from './osm-length';
import type { LonLat, OsmArea, OsmLine } from './osm-types';

const BENCH_HEIGHT_M = 14;
const MIN_GRADE = 0.24;

function cliffDistance2(lines: LonLat[][], x: number, y: number): number {
  let distance2 = Infinity;
  for (const line of lines) for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i];
    const dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
    if (!length2) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2));
    distance2 = Math.min(distance2, (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2);
  }
  return distance2;
}

/** Preserve the measured floor and rim. On steep slopes, bring out the benches between them. */
export function applyQuarryBenches(tile: Tile, grid: number, heights: Float32Array, areas: ReadonlyArray<OsmArea>, lines: ReadonlyArray<OsmLine>): void {
  const quarries = areas.filter((a) => a.tags.landuse === 'quarry' && a.rings[0]?.length >= 4);
  if (!quarries.length || grid < 3) return;
  const toGrid = tileLattice(tile, grid), side = grid + 1;
  const step = tileSizeMeters(tile) / grid;
  const source = heights.slice();
  const changed = new Set<number>();
  const cliffs = lines.filter((l) => l.tags.natural === 'cliff').map((l) => l.points.map(toGrid));
  for (const quarry of quarries) {
    const rings = quarry.rings.map((r) => r.map(toGrid));
    const outer = rings[0];
    const loX = Math.max(1, Math.ceil(outer.reduce((v, p) => Math.min(v, p[0]), Infinity)));
    const hiX = Math.min(grid - 1, Math.floor(outer.reduce((v, p) => Math.max(v, p[0]), -Infinity)));
    const loY = Math.max(1, Math.ceil(outer.reduce((v, p) => Math.min(v, p[1]), Infinity)));
    const hiY = Math.min(grid - 1, Math.floor(outer.reduce((v, p) => Math.max(v, p[1]), -Infinity)));
    const relevantCliffs = cliffs.filter((line) => line.some(([x, y]) => x >= loX - 2 && x <= hiX + 2 && y >= loY - 2 && y <= hiY + 2));
    const phase = parseLength(quarry.tags.ele) ?? 0;
    for (let y = loY; y <= hiY; y++) for (let x = loX; x <= hiX; x++) {
      const i = y * side + x;
      if (changed.has(i)) continue;
      const grade = Math.hypot(source[i + 1] - source[i - 1], source[i + side] - source[i - side]) / (2 * step);
      if (grade < MIN_GRADE) continue;
      const distance = -signedOutlineDistance(rings, x, y);
      if (distance <= 0) continue;
      const edge = Math.min(1, distance / 1.8, x / 2, y / 2, (grid - x) / 2, (grid - y) / 2);
      const mappedRim = Math.min(1, cliffDistance2(relevantCliffs, x, y) / 1.5);
      const rise = Math.min(1, (grade - MIN_GRADE) * 5);
      const h = source[i];
      const bench = phase + Math.round((h - phase) / BENCH_HEIGHT_M) * BENCH_HEIGHT_M;
      heights[i] = h + (bench - h) * edge * rise * mappedRim;
      changed.add(i);
    }
  }
}
