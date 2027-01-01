import { VEGETATION } from '../engine/grass';
import { GLOW_LEVEL_MASK, GLOW_SHIFT, GROUND_SURFACE_NAMES, GROUND_SURFACE_START, MAT, MATERIAL_FLAG, PAVED_PARKING_FLAG, PAVING_DIRECTION_MASK, PAYLOAD_MASK, withoutPavingDirection } from '../engine/palette';
import type { ShoreSegments } from './shore-distance';
import type { Tri } from './contours';
import { clipSegment } from './clip';
import type { CoverKind, GroundCover } from './ground-cover';
import type { P2 } from './ribbon-shapes';
import { isHardSurface, isPaving, type PavingSegment } from './surface-materials';

export const GROUND_EDGE_GRID = 192;
export const WATER_EDGE_GRID = 48;
export const GROUND_BLEND_REACH = 1.50;
// The low 24 bits address a four-word record. The top byte gives centimetres or a special band below.
export const GROUND_EDGE_INDEX_MASK = 0x00ffffff;
export const GROUND_EDGE_WIDTH_SHIFT = 24;
export const BANK_SCALE = 0.48;
/** Reserved reference width, in centimetres. It bounds the paving joint's antialiasing band. */
export const PAVING_EDGE_REF_CM = 8;
/** At 1.6 m depth even a grazing view refracts less than 2 m sideways. */
export const POOL_DEPTH_M = 1.6;
export const POOL_EDGE_REF_CM = 200;
/** A change of current inside open water. Never contributes to shore distance. */
export const FLOW_EDGE = 252;
export const DUNE_EDGE = 253;
export const COAST_EDGE = 254;
export const BEACH_EDGE = 255;
export const DUNE_WIDTH_M = 14;
export const COAST_WIDTH_M = 10;
export const SAND_LEFT = 1 << 6;

export function bandMetres(code: number): number {
  if (code >= COAST_EDGE || code === FLOW_EDGE) return COAST_WIDTH_M;
  return code === DUNE_EDGE ? DUNE_WIDTH_M : code * 0.01;
}

export const TAGGED_ASPHALT_ID = GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf('asphalt');

export interface GroundEdgeSurface {
  shape: number;
  ramp: number;
  kind?: CoverKind;
  bridge?: boolean;
  water: boolean;
  channelWidth?: number;
  sand?: boolean;
  plants: number;
  paving?: PavingSegment;
}

export const GROUND_EDGE_IGNORED_FLAGS = (GLOW_LEVEL_MASK << GLOW_SHIFT) >>> 0;

export function colourKey(ramp: number): number {
  const parking = (ramp & MATERIAL_FLAG) !== 0 ? PAVED_PARKING_FLAG : 0;
  return (ramp & ~(GROUND_EDGE_IGNORED_FLAGS | parking)) >>> 0;
}

const taggedSand = GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf('sand');

export function sandy(face: GroundEdgeSurface): boolean {
  if ((face.ramp & MATERIAL_FLAG) === 0) return !!face.sand;
  const id = face.ramp & PAYLOAD_MASK;
  return id === taggedSand || (id === MAT.SAND && face.kind !== 'zone');
}

function openGround(face: GroundEdgeSurface): boolean {
  if (face.kind && face.kind !== 'area' && face.kind !== 'belt' && face.kind !== 'zone') return false;
  return !isHardSurface(face.ramp);
}

function naturalWater(face: GroundEdgeSurface): boolean {
  if (!face.water || !(face.ramp & MATERIAL_FLAG)) return false;
  const id = withoutPavingDirection(face.ramp) & PAYLOAD_MASK;
  return id === MAT.SEA || id === MAT.WATER;
}

function blendCode(a: GroundEdgeSurface, b: GroundEdgeSurface): number {
  if (isHardSurface(a.ramp) || isHardSurface(b.ramp)) return 0;
  if (a.water || b.water) {
    if (a.water && b.water) {
      return naturalWater(a) && naturalWater(b) && !!(a.ramp & PAVING_DIRECTION_MASK) !== !!(b.ramp & PAVING_DIRECTION_MASK)
        ? FLOW_EDGE : 0;
    }
    const water = a.water ? a : b, land = a.water ? b : a;
    if (!naturalWater(water) || !openGround(land)) return 0;
    return sandy(land) ? BEACH_EDGE : COAST_EDGE;
  }
  if (colourKey(a.ramp) === colourKey(b.ramp)) return 0;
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
  heights?: [number, number];
}

/** Loose covers use their outlines and any paving cuts directly. */
export function* drapeEdges(cover: GroundCover, indices: readonly number[], grid: number, tileMetres: number,
  project: (x: number, y: number) => P2, surfaceAt: (x: number, y: number, shape: number) => GroundEdgeSurface | undefined,
  heightAt: (x: number, y: number) => number,
): IterableIterator<DrapeEdge> {
  const metre = grid / tileMetres;
  const bounds = { west: 0, east: grid, south: 0, north: grid };
  for (const index of indices) {
    const shape = cover.shapes[index];
    if (shape.overlay || shape.kind === 'pool' || shape.kind === 'zebra' || shape.kind === 'pitchPaint') continue;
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
          if (!left || !right) continue;
          const x0 = a[0] + t * dx, y0 = a[1] + t * dy;
          const x1 = a[0] + (t + step) * dx, y1 = a[1] + (t + step) * dy;
          yield {
            a: project(x0, y0), b: project(x1, y1),
            heights: left.water !== right.water ? [heightAt(x0, y0), heightAt(x1, y1)] : undefined,
            left, right, inside: leftShape === rightShape ? 3 : leftShape === index ? 1 : 2,
          };
        }
      }
    }
  }
}

// Separate temporary indices for the two vertex bakes.
function edgeIndex(halfSide: number, water: boolean) {
  const grid = water ? WATER_EDGE_GRID : GROUND_EDGE_GRID;
  const subdivisions = water ? 8 : 1;
  const subGrid = grid * subdivisions;
  const subSize = 2 * halfSide / subGrid;
  const cells: (number[] | undefined)[] = new Array(grid ** 2);
  const cellAt = (v: number) => Math.max(0, Math.min(subGrid - 1, Math.floor((v + halfSide) / subSize)));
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
    const first = entries;
    for (let j = minZ; j <= maxZ; j++) {
      for (let i = minX; i <= maxX; i++) {
        const px = (i + 0.5) * subSize - halfSide - ax, pz = (j + 0.5) * subSize - halfSide - az;
        const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / squared));
        if ((px - t * dx) ** 2 + (pz - t * dz) ** 2 > reachSq) continue;
        const cell = Math.floor(j / subdivisions) * grid + Math.floor(i / subdivisions);
        const refs = cells[cell] ??= [];
        if (refs[refs.length - 1] !== index) {
          refs.push(index);
          entries++;
        }
      }
    }
    if (first === entries) return;
    lines.push(ax, az, bx, bz);
    sides.push(left, right, flags, paving);
    widths.push(code);
  };

  function pack(banks?: ShoreSegments) {
    const shore = banks?.lines.length ? banks.lines : undefined;
    if (!entries && !shore) return;

    const firstEdge = 1 + cells.length;
    const firstShore = firstEdge + lines.length / 2;
    const firstRef = firstShore + (shore ? shore.length / 4 : 0);
    const data = new Uint32Array(firstRef * 4 + entries);
    const floats = new Float32Array(data.buffer);
    floats[0] = halfSide;
    data[1] = firstRef;
    data[3] = Number(water ? entries > 0 : widths.includes(DUNE_EDGE));
    if (shore) {
      data[2] = firstShore;
      floats.set(shore, firstShore * 4);
    }
    for (let i = 0; i < lines.length / 4; i++) {
      const at = (firstEdge + i * 2) * 4;
      for (let j = 0; j < 4; j++) floats[at + j] = lines[i * 4 + j];
      data[at + 4] = sides[i * 4];
      const extra = widths[i] >= COAST_EDGE ? floats : data;
      extra[at + 5] = sides[i * 4 + 1];
      extra[at + 6] = sides[i * 4 + 2];
      extra[at + 7] = sides[i * 4 + 3];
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
    });
    return data;
  }
  return { indexLine, pack };
}

/** Shared edges of the actual terrain faces, indexed by the cells their blend band reaches. */
export function surfaceEdges(tris: readonly Tri[], faces: readonly GroundEdgeSurface[], x: readonly number[], z: readonly number[], halfSide: number,
  drapes?: Iterable<DrapeEdge>, banks?: ShoreSegments, poolRings?: Iterable<P2[]>, heights?: readonly number[],
) {
  const awaiting = new Map<number, number>();
  let ground: ReturnType<typeof edgeIndex> | undefined;
  let water: ReturnType<typeof edgeIndex> | undefined;
  const add = (ax: number, az: number, bx: number, bz: number, left: GroundEdgeSurface, right: GroundEdgeSurface, inside = 0, ah = 0, bh = 0) => {
    // A bridge's paved approach ends at the deck. The terrain beyond
    // that edge lies underneath it and must not tint the paving.
    if ((left.bridge && (right.water || openGround(right))) || (right.bridge && (left.water || openGround(left)))) return;
    if (left.water !== right.water && naturalWater(left.water ? left : right)) banks?.segment(ax, az, bx, bz);
    const paving = left.shape !== right.shape || left.paving !== right.paving
      ? Number(isPaving(left.ramp)) | (Number(isPaving(right.ramp)) << 1) : 0;
    const code = paving ? PAVING_EDGE_REF_CM : blendCode(left, right);
    const isWaterEdge = code >= COAST_EDGE || code === FLOW_EDGE;
    if (!code) return;
    const { indexLine } = isWaterEdge
      ? (water ??= edgeIndex(halfSide, true))
      : (ground ??= edgeIndex(halfSide, false));
    if (code >= COAST_EDGE) {
      // Bank records hold land colour, channel width in metres (-1 sea, 0 area)
      // and the two endpoint elevations. Keep the swash inside narrow streams.
      const wet = left.water ? left : right;
      const width = (wet.ramp & PAYLOAD_MASK) === MAT.SEA ? -1 : wet.channelWidth ?? 0;
      indexLine(ax, az, bx, bz, code, left.water ? right.ramp : left.ramp, width, ah, bh);
      return;
    }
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
    add(x[a], z[a], x[b], z[b], faces[left ? face : other], faces[left ? other : face], 0, heights?.[a], heights?.[b]);
  };
  tris.forEach(({ a, b, c }, face) => {
    edge(a, b, c, face);
    edge(b, c, a, face);
    edge(c, a, b, face);
  });
  if (drapes) for (const { a, b, left, right, inside, heights: h } of drapes) add(a[0], a[1], b[0], b[1], left, right, inside, h?.[0], h?.[1]);
  // Use the mapped rings even for loose pools. Neither triangle edges nor tile cuts are walls.
  if (poolRings) for (const ring of poolRings) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      (ground ??= edgeIndex(halfSide, false)).indexLine(a[0], a[1], b[0], b[1], POOL_EDGE_REF_CM, 0, 0, 0, 0);
    }
  }
  if (banks?.lines.length) water ??= edgeIndex(halfSide, true);
  return { groundEdges: ground?.pack(), waterEdges: water?.pack(banks) };
}
