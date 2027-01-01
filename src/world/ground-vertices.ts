import { must } from '../engine/gl';
import { MAT, MATERIAL_FLAG, PAYLOAD_MASK, withoutPavingDirection } from '../engine/palette';
import { bandMetres, colourKey, DUNE_EDGE, GROUND_BLEND_REACH, GROUND_EDGE_GRID, GROUND_EDGE_INDEX_MASK,
  GROUND_EDGE_WIDTH_SHIFT, PAVING_EDGE_REF_CM, POOL_EDGE_REF_CM, SAND_LEFT } from './ground-transitions';
import { isHardSurface, isPaving } from './surface-materials';

export const GROUND_ATTR = 14;
export const POOL_WALL = 32768;
export const POSITIVE_SIDE = 256;
export const ONE_SIDED = 512;
export const PLANT_SHIFT = 10;
export const COLOUR_PENALTY = 4096;

// Two independent bands per triangle. In a narrow strip, the nearest
// distance at all three corners can be zero even though the centre is dry.
export function bindGroundTransitions(gl: WebGL2RenderingContext, data: ArrayBuffer) {
  const buffer = must(gl.createBuffer(), 'ground transitions');
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  for (let i = 0; i < 2; i++) {
    gl.enableVertexAttribArray(GROUND_ATTR + i);
    gl.vertexAttribPointer(GROUND_ATTR + i, 4, gl.UNSIGNED_SHORT, false, 16, 8 * i);
  }
  return buffer;
}

// Finite metres, rounded to binary16. A fixed-point clamp at the band
// width would spread a centimetre joint over a whole long triangle.
const scratch = new Float32Array(1);
const bits = new Uint32Array(scratch.buffer);
function half(m: number) {
  scratch[0] = Math.min(Math.abs(m), 65504);
  const n = bits[0];
  return (m < 0 ? 0x8000 : 0) | (n < 0x38800000 ? Math.round(scratch[0] * 16777216) : (n - 0x38000000 + 4096) >>> 13);
}

function similar(a: number, b: number) {
  if ((a | b) & MATERIAL_FLAG) return false;
  return ((a & 255) - (b & 255)) ** 2 + (((a >> 8) & 255) - ((b >> 8) & 255)) ** 2
    + (((a >> 16) & 255) - ((b >> 16) & 255)) ** 2 <= (255 * 0.12) ** 2;
}

/** Bake before welding: the two adjacent materials belong to a face,
 * so corners may only be shared when the transition attributes match. */
export function groundVertexTransitions(edges: Uint32Array | undefined, vertices: Float32Array, ramps: Uint32Array,
  drape: boolean, count = ramps.length, skipFrom = count, skipTo = count,
): Uint32Array<ArrayBuffer> | undefined {
  if (!edges) return;
  const f = new Float32Array(edges.buffer, edges.byteOffset, edges.length);
  const base = edges[1] * 4, grid = GROUND_EDGE_GRID;
  const cell = (v: number) => Math.max(0, Math.min(grid - 1, Math.floor((v / f[0] + 1) * grid * 0.5)));
  const seen = new Uint32Array(edges[1]);
  const cells = new Uint32Array(3);
  const x = new Float64Array(3), z = new Float64Array(3);
  const dist = new Float64Array(3), along = new Float64Array(3);
  let result: Uint16Array<ArrayBuffer> | undefined;
  for (let i = 0; i < count; i += 3) {
    if (i >= skipFrom && i < skipTo) continue;
    const ramp = withoutPavingDirection(ramps[i + 2]);
    const material = ramp & (MATERIAL_FLAG | PAYLOAD_MASK);
    if (material === (MATERIAL_FLAG | MAT.WATER) || material === (MATERIAL_FLAG | MAT.SEA)) continue;
    const pool = material === (MATERIAL_FLAG | MAT.POOL);
    const hard = isHardSurface(ramp), paving = isPaving(ramp), current = colourKey(ramp);
    for (let j = 0; j < 3; j++) {
      x[j] = vertices[(i + j) * 6];
      z[j] = vertices[(i + j) * 6 + 2];
    }
    const x0 = Math.min(x[0], x[1], x[2]), x1 = Math.max(x[0], x[1], x[2]);
    const z0 = Math.min(z[0], z[1], z[2]), z1 = Math.max(z[0], z[1], z[2]);
    const cx = (x[0] + x[1] + x[2]) / 3, cz = (z[0] + z[1] + z[2]) / 3;
    let first = Infinity, second = Infinity;
    for (let corner = 0; corner < 3; corner++) {
      const h = cells[corner] = 4 * (1 + cell(x[corner]) + grid * cell(z[corner]));
      if ((corner > 0 && cells[0] === h) || (corner === 2 && cells[1] === h)) continue;
      for (let r = edges[h]; r < edges[h + 1]; r++) {
        const ref = edges[base + r], code = ref >>> GROUND_EDGE_WIDTH_SHIFT, id = ref & GROUND_EDGE_INDEX_MASK;
        if (seen[id] === i + 1) continue;
        seen[id] = i + 1;
        const wall = code === POOL_EDGE_REF_CM, joint = code === PAVING_EDGE_REF_CM;
        if (!wall && (pool || (joint ? !paving : hard))) continue;
        const k = id * 4, ax = f[k], az = f[k + 1], dx = f[k + 2] - ax, dz = f[k + 3] - az;
        const width = bandMetres(code), reach = width * GROUND_BLEND_REACH;
        if (x0 > Math.max(ax, f[k + 2]) + reach || x1 < Math.min(ax, f[k + 2]) - reach
          || z0 > Math.max(az, f[k + 3]) + reach || z1 < Math.min(az, f[k + 3]) - reach) continue;
        const len = Math.sqrt(dx * dx + dz * dz);
        if (len < 1e-6) continue;
        const ux = dx / len, uz = dz / len;
        const left = dx * (cz - az) > dz * (cx - ax);
        const side = left ? 1 : 2, flags = edges[k + 6], inside = flags & 3;
        if (inside && (!drape || (joint ? !(inside & side) : inside !== side))) continue;
        let meta = code, other = 0;
        if (wall) {
          meta = POOL_WALL | (Math.round(Math.atan2(uz, ux) * 32768 / (2 * Math.PI)) & 32767);
          other = half(len);
        } else if (joint) {
          if (!(edges[k + 7] & side)) continue;
          if (edges[k + 7] !== 3) meta |= ONE_SIDED;
          other = half(ux) | (half(uz) << 16);
        } else {
          const source = colourKey(edges[k + (left ? 4 : 5)]);
          if (source !== current) {
            if (!similar(source, current)) continue;
            meta |= COLOUR_PENALTY;
          }
          other = edges[k + (left ? 5 : 4)];
          if (code === DUNE_EDGE ? left === !!(flags & SAND_LEFT) : left) meta |= POSITIVE_SIDE;
          if (inside) meta |= ONE_SIDED;
          meta |= ((flags >> (left ? 4 : 2)) & 3) << PLANT_SHIFT;
        }
        let lo = Infinity, hi = 0, sum = 0;
        for (let j = 0; j < 3; j++) {
          const a = x[j] - ax, b = z[j] - az;
          const t = along[j] = a * ux + b * uz, normal = b * ux - a * uz;
          const over = Math.max(-t, t - len, 0);
          const d = Math.sqrt(normal * normal + over * over);
          dist[j] = wall ? normal : d;
          lo = Math.min(lo, d);
          hi = Math.max(hi, d);
          sum += d;
        }
        if (lo >= reach) continue;
        // Prefer a shared side over a point contact. Use the remaining
        // distance to break ties at collinear splits and tight corners.
        const middle = Math.max(0, sum - lo - hi);
        const rank = (lo + 0.5 * middle + 0.001 * hi) / width + (wall ? -1 : (meta & COLOUR_PENALTY) ? 0.16 : 0);
        if (rank >= second) continue;
        result ??= new Uint16Array(count * 8);
        const slot = rank < first ? 0 : 4;
        if (!slot) { second = first; first = rank; } else second = rank;
        for (let j = 0; j < 3; j++) {
          const at = 8 * (i + j) + slot;
          if (!slot && second < Infinity) result.copyWithin(at + 4, at, at + 4);
          result[at] = half(dist[j]);
          result[at + 1] = meta;
          result[at + 2] = other;
          result[at + 3] = wall ? half(along[j]) : other >>> 16;
        }
      }
    }
  }
  return result && new Uint32Array(result.buffer);
}
