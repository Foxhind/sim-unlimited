import type { Tri } from './contours';
import type { GroundCover } from './ground-cover';
import type { SurfaceTin } from './surface-tin';
import { isSeaFace } from './terrain-tin';

const MAX_SHORE_POINTS = 6000;
const SEARCH_M = 24;
const LARGE_RIDGE = -1;
const BANK_ROW_M = 2;
const LAND_ROW_M = 5;
const OUTER_ROW_M = 15;

// Split all incident faces in the same round. Two cuts in one triangle
// always connect, tracing the row across the old diagonal of a channel.
function splitFace({ a, b, c }: Tri, ab: number, bc: number, ca: number, emit: (t: Tri) => void) {
  if (ab >= 0 && bc >= 0 && ca >= 0) {
    emit({ a, b: ab, c: ca });
    emit({ a: b, b: bc, c: ab });
    emit({ a: c, b: ca, c: bc });
    emit({ a: ab, b: bc, c: ca });
    return;
  }
  // Rotate so ab is cut and ca is intact.
  if (ab < 0 || ca >= 0) {
    if (bc >= 0 && ab < 0) [a, b, c, ab, bc] = [b, c, a, bc, ca];
    else [a, b, c, ab, bc] = [c, a, b, ca, ab];
  }
  emit({ a, b: ab, c });
  if (bc < 0) emit({ a: ab, b, c });
  else {
    emit({ a: ab, b, c: bc });
    emit({ a: ab, b: bc, c });
  }
}

/** Refine both sides of the bank after the cover and elevations are final.
 * The waterline, tile cuts and pool walls stay fixed. */
export function waterRows(tin: SurfaceTin, cover: GroundCover | undefined, metresPerCell: number, budget: number): SurfaceTin {
  const { vx, vy, vh, coarse } = tin;
  const limit = Math.floor(Math.min(budget, vx.length + MAX_SHORE_POINTS));
  if (limit <= vx.length) return tin;
  const wet: number[] = [], dry: number[] = [];
  for (let f = 0; f < tin.tris.length; f++) {
    const id = (tin.groundCover ?? tin.cover)?.[f] ?? -1;
    const kind = cover?.shapes[id]?.kind;
    if (kind === 'water' || (!kind && tin.standingWater?.[f]) ||
      (isSeaFace(tin, f) && kind !== 'carriageway' && kind !== 'ballast' && kind !== 'runway' && kind !== 'pool')) wet.push(f);
    else if (!kind || kind === 'area' || kind === 'belt' || kind === 'zone') dry.push(f);
  }
  if (!wet.length) return tin;

  const key = (a: number, b: number) => Math.min(a, b) * limit + Math.max(a, b);
  const { grid } = tin;
  const size = grid * metresPerCell;
  const side = Math.ceil(size / SEARCH_M);
  const cell = (x: number) => Math.max(0, Math.min(side - 1, Math.floor(x * metresPerCell / SEARCH_M)));
  const segments: number[][] = Array.from({ length: side * side }, () => []);
  const shore = new Set<number>();
  // The unpaired water edges are banks, except for tile cuts.
  const boundary = new Map<number, [number, number]>();
  function toggle(a: number, b: number) {
    const k = key(a, b);
    if (!boundary.delete(k)) boundary.set(k, [a, b]);
  }
  for (const f of wet) {
    const { a, b, c } = tin.tris[f];
    toggle(a, b);
    toggle(b, c);
    toggle(c, a);
  }
  const tileCut = (a: number, b: number) =>
    (vx[a] === vx[b] && (vx[a] === 0 || vx[a] === grid)) ||
    (vy[a] === vy[b] && (vy[a] === 0 || vy[a] === grid));
  for (const [a, b] of boundary.values()) {
    if (tileCut(a, b)) continue;
    shore.add(a);
    shore.add(b);
    const x0 = Math.max(0, cell(Math.min(vx[a], vx[b])) - 1), x1 = Math.min(side - 1, cell(Math.max(vx[a], vx[b])) + 1);
    const y0 = Math.max(0, cell(Math.min(vy[a], vy[b])) - 1), y1 = Math.min(side - 1, cell(Math.max(vy[a], vy[b])) + 1);
    const dx = vx[b] - vx[a], dy = vy[b] - vy[a];
    if (!dx && !dy) continue;
    const inv = 1 / (dx * dx + dy * dy);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      segments[y * side + x].push(vx[a], vy[a], dx, dy, inv);
    }
  }
  if (!shore.size) return tin;
  // Only split edges shared by two ordinary ground faces. In particular
  // keep a road's calculated cross section and the walls of a pool intact.
  const fixed = new Set<number>();
  function dryEdge(a: number, b: number) {
    const k = key(a, b);
    if (!fixed.delete(k)) fixed.add(k);
  }
  for (const f of dry) {
    const { a, b, c } = tin.tris[f];
    dryEdge(a, b);
    dryEdge(b, c);
    dryEdge(c, a);
  }
  function distance(x: number, y: number): number {
    const lines = segments[cell(y) * side + cell(x)];
    let best = (SEARCH_M / metresPerCell) ** 2;
    for (let i = 0; i < lines.length; i += 5) {
      const u = x - lines[i], v = y - lines[i + 1], dx = lines[i + 2], dy = lines[i + 3];
      const t = Math.max(0, Math.min(1, (u * dx + v * dy) * lines[i + 4]));
      best = Math.min(best, (u - dx * t) ** 2 + (v - dy * t) ** 2);
    }
    return Math.sqrt(best) * metresPerCell;
  }
  const distances = new Float64Array(limit).fill(-1);
  const at = (i: number) => {
    if (distances[i] < 0) distances[i] = shore.has(i) ? 0 : distance(vx[i], vy[i]);
    return distances[i];
  };
  const tris = tin.tris.slice();
  const parents: number[] = [];
  const cuts = new Map<number, number>();
  function cut(a: number, b: number, row: number): number {
    const k = key(a, b);
    const known = cuts.get(k);
    if (known !== undefined) return known;
    if (vx.length >= limit || boundary.has(k) || fixed.has(k) || tileCut(a, b)) return -1;
    const da = at(a), db = at(b);
    const dx = vx[b] - vx[a], dy = vy[b] - vy[a];
    const along = (t: number) => distance(vx[a] + t * dx, vy[a] + t * dy);
    let t = 0.5;
    if (row <= 0) {
      // Intersect the two rising distance profiles. Existing interior
      // vertices need not be centred, so the ridge can be off the midpoint.
      if (Math.max(da, db) >= OUTER_ROW_M) return -1;
      if (row === LARGE_RIDGE && along(0.5) < (da + db) * 0.5 + 2) return -1;
      const left = (along(0.125) - da) * 8, right = (along(0.875) - db) * 8;
      if (left > 0 && right > 0) t = (db - da + right) / (left + right);
      if (left <= 0 || right <= 0 || t < 0.05 || t > 0.95 || along(t) < Math.max(da, db) + 0.3) {
        // At a bend or a stream end the nearest segment can change several
        // times. Check the actual interpolation error between the endpoints.
        t = 0.5;
        if (along(t) < (da + db) * 0.5 + 0.6) return -1;
      }
    } else {
      // Narrow streams still need a row on either side of the centre.
      if (row === BANK_ROW_M && (!da || !db)) row = Math.min(row, 0.4 * Math.max(da, db));
      // A straight bank already interpolates correctly on short land faces.
      if (row === LAND_ROW_M && Math.max(da, db) < OUTER_ROW_M) return -1;
      if (Math.min(da, db) + 0.2 >= row || Math.max(da, db) - 0.2 <= row) return -1;
      // A clipped far distance must not stretch the near row offshore.
      let lo = da < db ? 0 : 1, hi = 1 - lo;
      t = (row - da) / (db - da);
      for (let i = 0; i < 10; i++) {
        const d = along(t);
        if (Math.abs(d - row) < 0.04) break;
        if (d < row) lo = t;
        else hi = t;
        t = (lo + hi) / 2;
      }
    }
    const id = vx.length;
    vx.push(vx[a] + t * dx);
    vy.push(vy[a] + t * dy);
    // Match the plane actually drawn by both mesh builders, including
    // underwater DEM samples clamped to sea level.
    const ha = Math.max(0, vh[a]), hb = Math.max(0, vh[b]);
    vh.push(ha + t * (hb - ha));
    coarse?.dh.push(0);
    coarse?.edges.push(0);
    cuts.set(k, id);
    return id;
  }
  // Resolve ridges on both sides before spending the remaining budget on
  // parallel rows. Splitting a spit can itself create a new diagonal across it.
  for (const [faces, row] of [[dry, LARGE_RIDGE], [wet, 0], [dry, 0], [wet, BANK_ROW_M], [wet, OUTER_ROW_M], [dry, LAND_ROW_M]] as const) {
    if (vx.length >= limit) break;
    cuts.clear();
    const count = faces.length;
    for (let i = 0; i < count; i++) {
      const f = faces[i], face = tris[f];
      const ab = cut(face.a, face.b, row), bc = cut(face.b, face.c, row), ca = cut(face.c, face.a, row);
      if (ab < 0 && bc < 0 && ca < 0) continue;
      let first = true;
      splitFace(face, ab, bc, ca, t => {
        if (first) {
          tris[f] = t;
          first = false;
        } else {
          parents.push(parents[f - tin.tris.length] ?? f);
          faces.push(tris.length);
          tris.push(t);
        }
      });
    }
  }
  if (!parents.length) return tin;
  const extend = <T extends Uint8Array | Uint32Array | Int32Array>(src?: T) => {
    if (!src) return;
    const dst = new (src.constructor as new (n: number) => T)(tris.length);
    dst.set(src);
    parents.forEach((f, i) => dst[src.length + i] = src[f]);
    return dst;
  };
  return {
    ...tin, tris, sea: extend(tin.sea), standingWater: extend(tin.standingWater), riverRamps: extend(tin.riverRamps),
    cover: extend(tin.cover), groundCover: extend(tin.groundCover),
    bank: tin.bank && (f => tin.bank!(parents[f - tin.tris.length] ?? f)),
  };
}
