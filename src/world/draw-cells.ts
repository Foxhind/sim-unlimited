import { GeometryBounds } from './geometry-bounds';
import { APRON_ROAD_PAINT, TRACK_EDGE } from '../engine/palette';
import { WINDOW_ATTR_FLOATS } from './building-mesher';

/** [first index, count, min xyz, max xyz] per contiguous draw range. */
export const CELL_STRIDE = 8;
export type DrawCells = Float32Array<ArrayBuffer>;

const MIN_INDICES = 12_000;

/**
 * Partition the transferred index in place in the worker, after the cache read/write.
 * Never split a triangle or cross a material pass, structure kind or LOD boundary.
 * The centroid selects the bucket only. Bounds include all corners and both
 * stitched heights, so long triangles can safely cross any number of cells.
 */
export function partitionIndex(
  vertices: ArrayBuffer, index: ArrayBuffer, width: number, cuts: number[] = [], morph?: ArrayBuffer, count = index.byteLength / 4,
): DrawCells | undefined {
  const indices = new Uint32Array(index, 0, count);
  if (indices.length < MIN_INDICES) return;
  const v = new Float32Array(vertices), m = morph && new Float32Array(morph);
  const out: number[] = [];
  const keys = new Uint8Array(indices.length / 3);
  const scratch = new Uint32Array(indices.length);
  const counts = new Uint32Array(256);
  const box = new GeometryBounds();
  let start = 0;
  for (const end of [...cuts, indices.length]) {
    if (end <= start || end > indices.length || end % 3 !== 0) continue;
    const side = Math.min(16, Math.floor(Math.sqrt((end - start) / 3000)));
    const bins = Math.max(1, side * side);
    if (bins > 1) {
      counts.fill(0, 0, bins);
      const k = side / (3 * width);
      for (let i = start; i < end; i += 3) {
        const a = 6 * indices[i], b = 6 * indices[i + 1], c = 6 * indices[i + 2];
        const x = Math.floor((v[a] + v[b] + v[c]) * k + side / 2);
        const z = Math.floor((v[a + 2] + v[b + 2] + v[c + 2]) * k + side / 2);
        const key = Math.max(0, Math.min(side - 1, x)) + side * Math.max(0, Math.min(side - 1, z));
        keys[i / 3] = key;
        counts[key] += 3;
      }
      let next = start;
      for (let i = 0; i < bins; i++) {
        const n = counts[i];
        counts[i] = next;
        next += n;
      }
      for (let i = start; i < end; i += 3) {
        const key = keys[i / 3], target = counts[key];
        counts[key] += 3;
        scratch[target] = indices[i];
        scratch[target + 1] = indices[i + 1];
        scratch[target + 2] = indices[i + 2];
      }
      indices.set(scratch.subarray(start, end), start);
    } else counts[0] = end;

    for (let bin = 0; bin < bins; bin++) {
      const stop = counts[bin];
      if (stop === start) continue;
      box.minX = box.minY = box.minZ = Infinity;
      box.maxX = box.maxY = box.maxZ = -Infinity;
      for (let i = start; i < stop; i++) {
        const j = indices[i], dy = m?.[2 * j] ?? 0;
        box.include(v[6 * j], v[6 * j + 1], v[6 * j + 2], 0, Math.max(0, -dy), Math.max(0, dy));
      }
      out.push(start, stop - start, box.minX, box.minY, box.minZ, box.maxX, box.maxY, box.maxZ);
      start = stop;
    }
  }
  return new Float32Array(out);
}

export interface RoadPasses {
  index: ArrayBuffer;
  starts: number[];
  cells?: DrawCells;
}

/** Opaque roads, sleepers, rails and apron paint share a VAO. Only the opaque pass can be reordered. */
export function roadPasses(vertices: ArrayBuffer, attrs: Float32Array, buffer: ArrayBuffer, width: number): RoadPasses {
  const passOf = (v: number) => {
    const a = v * WINDOW_ATTR_FLOATS;
    if (attrs[a + 2] === APRON_ROAD_PAINT.EDGE) return 3;
    if (attrs[a + 2] !== TRACK_EDGE) return 0;
    if (attrs[a + 3] === 1) return 2;
    return attrs[a + 4] === 1 ? 1 : 0;
  };
  const source = new Uint32Array(buffer);
  const n = source.length || vertices.byteLength / 24;
  const lengths = [0, 0, 0, 0];
  for (let i = 0; i < n; i += 3) lengths[passOf(source[i] ?? i)] += 3;
  const starts = [0, lengths[0], lengths[0] + lengths[1], n - lengths[3], n];
  if (starts[1] === n) return { index: buffer, starts, cells: partitionIndex(vertices, buffer, width) };
  const next = starts.slice();
  const index = new Uint32Array(n);
  for (let i = 0; i < n; i += 3) {
    const a = source[i] ?? i, pass = passOf(a), at = next[pass];
    next[pass] += 3;
    index[at] = a;
    index[at + 1] = source[i + 1] ?? i + 1;
    index[at + 2] = source[i + 2] ?? i + 2;
  }
  const cells = partitionIndex(vertices, index.buffer, width, [], undefined, starts[1]);
  return { index: index.buffer, starts, cells };
}

export interface OsmDrawLayout {
  ground?: DrawCells;
  water?: DrawCells;
  medium?: DrawCells;
  buildings?: DrawCells;
  roads: Omit<RoadPasses, 'index'>;
  midRoads?: Omit<RoadPasses, 'index'>;
}
