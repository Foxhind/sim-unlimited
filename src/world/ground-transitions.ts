import { VEGETATION } from '../engine/grass';
import { must } from '../engine/gl';
import { GLOW_LEVEL_MASK, GLOW_SHIFT, GROUND_SURFACE_NAMES, GROUND_SURFACE_START, MAT, MATERIAL_FLAG, PAVED_GROUND_SURFACES, PAVED_PARKING_FLAG, PAYLOAD_MASK } from '../engine/palette';
import type { Tri } from './contours';
import { clipSegment } from './clip';
import type { CoverKind, GroundCover } from './ground-cover';
import type { P2 } from './ribbon-shapes';
import { isPaving, type PavingSegment } from './surface-materials';

export const GROUND_EDGE_GRID = 48;
export const GROUND_EDGE_SUBGRID = 8;
export const EDGE_TEXTURE_WIDTH = 256;
export const GROUND_BLEND_REACH = 1.50;
// The low 24 bits address a texel. The top byte gives centimetres or a special band below.
export const GROUND_EDGE_INDEX_MASK = 0x00ffffff;
export const GROUND_EDGE_WIDTH_SHIFT = 24;
/** Reserved reference width, in centimetres. It bounds the paving joint's antialiasing band. */
export const PAVING_EDGE_REF_CM = 8;
/** At 1.6 m depth even a grazing view refracts less than 2 m sideways. */
export const POOL_DEPTH_M = 1.6;
export const POOL_EDGE_REF_CM = 200;
export const DUNE_EDGE = 253;
export const COAST_EDGE = 254;
export const BEACH_EDGE = 255;
export const DUNE_WIDTH_M = 14;
export const COAST_WIDTH_M = 10;
export const SAND_LEFT = 1 << 6;

function bandMetres(code: number): number {
  if (code >= COAST_EDGE) return COAST_WIDTH_M;
  return code === DUNE_EDGE ? DUNE_WIDTH_M : code * 0.01;
}

export const TAGGED_ASPHALT_ID = GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf('asphalt');

export interface GroundEdgeSurface {
  shape: number;
  ramp: number;
  kind?: CoverKind;
  bridge?: boolean;
  water: boolean;
  sand?: boolean;
  plants: number;
  paving?: PavingSegment;
}

export const GROUND_EDGE_IGNORED_FLAGS = (GLOW_LEVEL_MASK << GLOW_SHIFT) >>> 0;

function colourKey(ramp: number): number {
  const parking = (ramp & MATERIAL_FLAG) !== 0 ? PAVED_PARKING_FLAG : 0;
  return (ramp & ~(GROUND_EDGE_IGNORED_FLAGS | parking)) >>> 0;
}

function asphalt(ramp: number): boolean {
  const id = ramp & PAYLOAD_MASK & ~PAVED_PARKING_FLAG;
  return (ramp & MATERIAL_FLAG) !== 0 && (id === MAT.ASPHALT || id === TAGGED_ASPHALT_ID);
}

const pavingIds = new Set<number>([MAT.ASPHALT, MAT.CONCRETE,
  ...PAVED_GROUND_SURFACES.map(name => GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf(name))]);
const taggedSand = GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf('sand');

export function sandy(face: GroundEdgeSurface): boolean {
  if ((face.ramp & MATERIAL_FLAG) === 0) return !!face.sand;
  const id = face.ramp & PAYLOAD_MASK;
  return id === taggedSand || (id === MAT.SAND && face.kind !== 'zone');
}

function openGround(face: GroundEdgeSurface): boolean {
  if (face.kind && face.kind !== 'area' && face.kind !== 'belt' && face.kind !== 'zone') return false;
  return (face.ramp & MATERIAL_FLAG) === 0 || !pavingIds.has(face.ramp & PAYLOAD_MASK & ~PAVED_PARKING_FLAG);
}

function blendCode(a: GroundEdgeSurface, b: GroundEdgeSurface): number {
  if (a.water || b.water) {
    if (a.water === b.water) return 0;
    const sea = a.water ? a : b, land = a.water ? b : a;
    if ((sea.ramp & (MATERIAL_FLAG | PAYLOAD_MASK)) !== (MATERIAL_FLAG | MAT.SEA) || !openGround(land)) return 0;
    return sandy(land) ? BEACH_EDGE : COAST_EDGE;
  }
  if (colourKey(a.ramp) === colourKey(b.ramp) || asphalt(a.ramp) || asphalt(b.ramp)) return 0;
  if (a.shape === b.shape && (a.shape >= 0 || (a.ramp & b.ramp & MATERIAL_FLAG) === 0)) return 0;
  if (a.kind === 'zebra' || b.kind === 'zebra' || a.kind === 'pitchPaint' || b.kind === 'pitchPaint') return 0;
  if (a.kind === 'pool' || b.kind === 'pool') return 0;
  if (a.kind === 'path' || b.kind === 'path') return 34;
  if (a.kind === 'carriageway' || b.kind === 'carriageway' || a.kind === 'runway' || b.kind === 'runway') return 46;
  if (a.kind === 'shoulder' || b.kind === 'shoulder' || a.kind === 'ballast' || b.kind === 'ballast') return 78;
  if (a.kind === 'pitch' || b.kind === 'pitch' || a.kind === 'carPark' || b.kind === 'carPark') return 65;
  if (sandy(a) !== sandy(b) && openGround(a) && openGround(b)) {
    const other = sandy(a) ? b : a;
    const id = other.ramp & PAYLOAD_MASK;
    const vegetated = other.plants === VEGETATION.grass || other.plants === VEGETATION.woodland;
    const terrain = (other.ramp & MATERIAL_FLAG) !== 0 ? id === MAT.GRASS || id === MAT.FOREST : other.shape < 0;
    if (vegetated || terrain || other.kind === 'belt') return DUNE_EDGE;
  }
  return 210;
}

interface DrapeEdge {
  a: P2;
  b: P2;
  left: GroundEdgeSurface;
  right: GroundEdgeSurface;
  inside: 1 | 2 | 3;
}

/** Loose covers use their outlines and any paving cuts directly. */
export function* drapeEdges(cover: GroundCover, indices: readonly number[], grid: number, tileMetres: number,
  project: (x: number, y: number) => P2, surfaceAt: (x: number, y: number, shape: number) => GroundEdgeSurface | undefined,
): IterableIterator<DrapeEdge> {
  const metre = grid / tileMetres;
  const bounds = { west: 0, east: grid, south: 0, north: grid };
  for (const index of indices) {
    const shape = cover.shapes[index];
    if (shape.overlay || shape.kind === 'water' || shape.kind === 'pool' || shape.kind === 'zebra' || shape.kind === 'pitchPaint') continue;
    for (const path of shape.outline) {
      for (let j = 1; j < path.length; j++) {
        const a = path[j - 1], b = path[j];
        const span = clipSegment(a, b, bounds);
        if (!span) continue;
        const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
        if (length < 1e-6) continue;
        const count = Math.ceil(length * (span[1] - span[0]) / (8 * metre));
        const step = (span[1] - span[0]) / count;
        const ox = -dy / length * 0.10 * metre, oy = dx / length * 0.10 * metre;
        for (let i = 0; i < count; i++) {
          const t = span[0] + i * step, mid = t + step * 0.5;
          const mx = a[0] + dx * mid, my = a[1] + dy * mid;
          const leftShape = cover.locate(mx + ox, my + oy), rightShape = cover.locate(mx - ox, my - oy);
          if ((leftShape !== index && rightShape !== index) || (leftShape === rightShape && !shape.pavingAt)) continue;
          const left = surfaceAt(mx + ox, my + oy, leftShape), right = surfaceAt(mx - ox, my - oy, rightShape);
          if (left && right) yield {
            a: project(a[0] + t * dx, a[1] + t * dy), b: project(a[0] + (t + step) * dx, a[1] + (t + step) * dy),
            left, right, inside: leftShape === rightShape ? 3 : leftShape === index ? 1 : 2,
          };
        }
      }
    }
  }
}

export function uploadGroundEdges(gl: WebGL2RenderingContext, data: Uint32Array<ArrayBuffer>): WebGLTexture {
  const texture = must(gl.createTexture(), 'ground cover edges');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, EDGE_TEXTURE_WIDTH, data.length / (4 * EDGE_TEXTURE_WIDTH), 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return texture;
}

/** Shared edges of the actual terrain faces, indexed by the cells their blend band reaches. */
export function groundEdges(tris: readonly Tri[], faces: readonly GroundEdgeSurface[], x: readonly number[], z: readonly number[], halfSide: number,
  drapes?: Iterable<DrapeEdge>, shore?: Uint8Array, poolRings?: Iterable<P2[]>,
): Uint32Array<ArrayBuffer> | undefined {
  const size = 2 * halfSide / GROUND_EDGE_GRID;
  const subSize = size / GROUND_EDGE_SUBGRID;
  const subGrid = GROUND_EDGE_GRID * GROUND_EDGE_SUBGRID;
  const cells: (number[] | undefined)[] = new Array(GROUND_EDGE_GRID ** 2);
  const masks = new Uint32Array(cells.length * 2);
  const cellAt = (v: number) => Math.max(0, Math.min(subGrid - 1, Math.floor((v + halfSide) / subSize)));
  const awaiting = new Map<number, number>();
  const lines: number[] = [], sides: number[] = [], widths: number[] = [];
  let entries = 0;
  const indexLine = (ax: number, az: number, bx: number, bz: number, code: number, left: number, right: number, flags: number, paving: number) => {
    const dx = bx - ax, dz = bz - az, squared = dx * dx + dz * dz;
    if (squared < 1e-8) return;
    const reach = bandMetres(code) * GROUND_BLEND_REACH;
    const reachSq = (reach + subSize * Math.SQRT1_2) ** 2;
    const minX = cellAt(Math.min(ax, bx) - reach), maxX = cellAt(Math.max(ax, bx) + reach);
    const minZ = cellAt(Math.min(az, bz) - reach), maxZ = cellAt(Math.max(az, bz) + reach);
    const index = lines.length / 4;
    lines.push(ax, az, bx, bz);
    sides.push(left, right, flags, paving);
    widths.push(code);
    for (let j = minZ; j <= maxZ; j++) {
      for (let i = minX; i <= maxX; i++) {
        const px = (i + 0.5) * subSize - halfSide - ax, pz = (j + 0.5) * subSize - halfSide - az;
        const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / squared));
        if ((px - t * dx) ** 2 + (pz - t * dz) ** 2 > reachSq) continue;
        const cell = Math.floor(j / GROUND_EDGE_SUBGRID) * GROUND_EDGE_GRID + Math.floor(i / GROUND_EDGE_SUBGRID);
        const bit = (j % GROUND_EDGE_SUBGRID) * GROUND_EDGE_SUBGRID + i % GROUND_EDGE_SUBGRID;
        masks[cell * 2 + (bit >>> 5)] |= 1 << (bit & 31);
        const refs = cells[cell] ??= [];
        if (refs[refs.length - 1] !== index) {
          refs.push(index);
          entries++;
        }
      }
    }
  };
  const add = (ax: number, az: number, bx: number, bz: number, left: GroundEdgeSurface, right: GroundEdgeSurface, inside = 0) => {
    // A bridge's paved approach ends at the deck. The terrain beyond
    // that edge lies underneath it and must not tint the paving.
    if ((left.bridge && (right.water || openGround(right))) || (right.bridge && (left.water || openGround(left)))) return;
    const paving = left.shape !== right.shape || left.paving !== right.paving
      ? Number(isPaving(left.ramp)) | (Number(isPaving(right.ramp)) << 1) : 0;
    const code = paving ? PAVING_EDGE_REF_CM : blendCode(left, right);
    if (!code) return;
    const sandSide = code === DUNE_EDGE && sandy(left) ? SAND_LEFT : 0;
    indexLine(ax, az, bx, bz, code, left.ramp, right.ramp, inside | (left.plants << 2) | (right.plants << 4) | sandSide, paving);
  };
  const edge = (a: number, b: number, corner: number, face: number) => {
    const key = Math.min(a, b) * x.length + Math.max(a, b);
    const other = awaiting.get(key);
    if (other === undefined) {
      awaiting.set(key, face);
      return;
    }
    awaiting.delete(key);
    const left = (x[b] - x[a]) * (z[corner] - z[a]) > (z[b] - z[a]) * (x[corner] - x[a]);
    add(x[a], z[a], x[b], z[b], faces[left ? face : other], faces[left ? other : face]);
  };
  tris.forEach(({ a, b, c }, face) => {
    edge(a, b, c, face);
    edge(b, c, a, face);
    edge(c, a, b, face);
  });
  if (drapes) for (const { a, b, left, right, inside } of drapes) add(a[0], a[1], b[0], b[1], left, right, inside);
  // Use the mapped rings even for loose pools. Neither triangle edges nor tile cuts are walls.
  if (poolRings) for (const ring of poolRings) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      indexLine(a[0], a[1], b[0], b[1], POOL_EDGE_REF_CM, 0, 0, 0, 0);
    }
  }
  if (!entries && !shore) return;

  const firstEdge = 1 + cells.length;
  const firstShore = firstEdge + lines.length / 2;
  const firstRef = firstShore + (shore ? shore.length / 16 : 0);
  const height = Math.ceil((firstRef + Math.ceil(entries / 4)) / EDGE_TEXTURE_WIDTH);
  const data = new Uint32Array(height * EDGE_TEXTURE_WIDTH * 4);
  const floats = new Float32Array(data.buffer);
  floats[0] = halfSide;
  data[1] = firstRef;
  data[3] = Number(widths.some(code => code >= DUNE_EDGE)); // Wide bands require the full ground shader.
  if (shore) {
    data[2] = firstShore;
    new Uint8Array(data.buffer, firstShore * 16, shore.length).set(shore);
  }
  for (let i = 0; i < lines.length / 4; i++) {
    const at = (firstEdge + i * 2) * 4;
    for (let j = 0; j < 4; j++) floats[at + j] = lines[i * 4 + j];
    for (let j = 0; j < 4; j++) data[at + 4 + j] = sides[i * 4 + j];
  }
  let ref = 0;
  cells.forEach((indices, cell) => {
    if (!indices) return;
    const header = (cell + 1) * 4;
    data[header] = ref;
    for (const i of indices) {
      data[firstRef * 4 + ref++] = (widths[i] << GROUND_EDGE_WIDTH_SHIFT) | (firstEdge + i * 2);
    }
    data[header + 1] = ref;
    data[header + 2] = masks[cell * 2];
    data[header + 3] = masks[cell * 2 + 1];
  });
  return data;
}

/**
 * The cache keeps a short list per cell. For rendering, split long lists by the
 * existing occupancy mask's subcells. Preserve candidate order (including ties)
 * and include the whole blend band, even at a subcell's farthest corner.
 */
export function groundEdgeTexture(buffer: ArrayBuffer): ArrayBuffer {
  const src = new Uint32Array(buffer), floats = new Float32Array(buffer);
  const n = GROUND_EDGE_SUBGRID, grid = GROUND_EDGE_GRID;
  const half = floats[0], size = 2 * half / (grid * n);
  const base = src[1] * 4;
  const refs: number[] = [];
  const headers = src.slice(0, (1 + grid * grid) * 4);
  const buckets = Array.from({ length: n * n }, (): number[] => []);
  for (let cell = 0; cell < grid * grid; cell++) {
    const h = (cell + 1) * 4, first = src[h], end = src[h + 1];
    if (end === first) continue;
    headers[h] = refs.length;
    if (end - first <= 6) {
      for (let i = first; i < end; i++) refs.push(src[base + i]);
      headers[h + 1] = refs.length;
      continue;
    }
    const x0 = (cell % grid) * n * size - half, z0 = Math.floor(cell / grid) * n * size - half;
    for (let i = first; i < end; i++) {
      const ref = src[base + i], at = (ref & GROUND_EDGE_INDEX_MASK) * 4;
      const ax = floats[at], az = floats[at + 1], dx = floats[at + 2] - ax, dz = floats[at + 3] - az;
      const length2 = dx * dx + dz * dz;
      const reach = bandMetres(ref >>> GROUND_EDGE_WIDTH_SHIFT) * GROUND_BLEND_REACH + size * Math.SQRT1_2 + 0.01;
      for (let bit = 0; bit < n * n; bit++) {
        if (!(src[h + 2 + (bit >>> 5)] & (1 << (bit & 31)))) continue;
        const x = x0 + (bit % n + 0.5) * size - ax, z = z0 + (Math.floor(bit / n) + 0.5) * size - az;
        const t = Math.max(0, Math.min(1, (x * dx + z * dz) / length2));
        if ((x - t * dx) ** 2 + (z - t * dz) ** 2 <= reach * reach) buckets[bit].push(ref);
      }
    }
    // A zero end with a set occupancy bit denotes a table of n*n+1 offsets.
    headers[h + 1] = 0;
    const table = refs.length;
    for (let i = 0; i <= buckets.length; i++) refs.push(0);
    for (let i = 0; i < buckets.length; i++) {
      refs[table + i] = refs.length;
      for (const ref of buckets[i]) refs.push(ref);
      buckets[i].length = 0;
    }
    refs[table + buckets.length] = refs.length;
  }
  const row = 4 * EDGE_TEXTURE_WIDTH;
  const out = new Uint32Array(Math.ceil((base + refs.length) / row) * row);
  out.set(headers);
  out.set(src.subarray(headers.length, base), headers.length);
  out.set(refs, base);
  return out.buffer;
}
