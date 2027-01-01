import {
  constrainedDelaunay,
  contourLevels,
  extractIsolines,
  simplifyOpen,
  type Polyline,
  type Pt,
  type Tri,
} from './contours';
import { channelFlow } from './water-flow';
import { clipPolyline } from './clip';
import { coastSeaTest, joinLines, toLatticeLine } from './coast';
import { gridLatLon, latLonToEnu, mercatorYToLat, tileLattice, tileRowMeters, type Tile } from './geodesy';
import { padDistance, padHeight, padHeightEnu, type Pad } from './aerodrome';
import { signedOutlineDistance } from './level-outline';
import type { LonLat } from './osm-types';
import type { HeightSampler, TileBorders } from './terrain-source';

/** Vertical thickness of one belt, the same at every zoom (tuned in the terrain inspector: 150 m, a smoother relief than 250 m). */
export const BELT_STEP = 150;

export function beltStepForZoom(_z: number): number {
  return BELT_STEP;
}

/**
 * budget for contour vertices per tile; the (fixed-tolerance) border comes on top. 300 keeps
 * 150 m belts and the start tolerance on every z12–14 tile measured (Matterhorn, Grand Canyon,
 * Elbrus: under 450 vertices, 13 ms); z11 and z10 tiles of high mountains thicken their belts to
 * 225–340 m (the old budget took them to 375–840 m).
 */
export const MAX_VERTS = 300;
/** isoline simplification tolerance in lattice cells: starting value and the loosest allowed */
export const EPS_START = 1;
export const EPS_MAX = 3;

/**
 * The coastline is traced just above sea level, so every node at or below 0 m lies outside it
 * (Terrarium seas are mostly exactly 0 m, with a few pixels slightly below). Its vertices get
 * height 0: the sea becomes its own region of triangles at 0 m — a flat water surface — instead
 * of sharing the lowest belt with the coastal plain.
 */
export const COAST_LEVEL = 0.5;

/** belt boundary levels: the coastline (when the tile has sea) and multiples of `step` above 0 */
function beltLevels(minH: number, maxH: number, step: number): number[] {
  const levels = contourLevels(minH, maxH, step).filter((l) => l > 0);
  if (minH <= 0 && maxH > COAST_LEVEL) levels.unshift(COAST_LEVEL);
  return levels;
}
/** height of an isoline's vertices: its level, sea level for the coastline */
const lineHeight = (level: number) => (level === COAST_LEVEL ? 0 : level);

/** Simplified isoline TIN of one tile, in lattice coordinates [0, grid]². */
export interface TerrainTin {
  grid: number;
  vx: number[];
  vy: number[];
  /** raw elevation per vertex (contour vertices sit exactly on their level) */
  vh: number[];
  tris: Tri[];
  /**
   * Per face: 1 sea, 0 land. Decided per region of faces between coastline edges, by the DEM
   * under them; heights alone cannot tell, an island lower than the first belt level is ringed
   * by coastline vertices at 0 m and has no other vertex (see seaFaces). Absent: the face is sea
   * when all three corners are at or below 0 m (isSeaFace).
   */
  sea?: Uint8Array;
  /**
   * Stitching to a coarser neighbour, per vertex (present when the borders carry `coarse`):
   * `edges` — bits of the edges the vertex lies on that are also the parent's boundary
   * (1 n, 2 s, 4 w, 8 e); `dh` — metres from the vertex to the parent's border line there (both
   * clamped to sea level). The renderer adds `dh` on the edges whose neighbour is coarser.
   * Vertices on pads and mapped sea get neither, keeping their fitted heights.
   */
  coarse?: { dh: number[]; edges: number[] };
  /** Faces inside an inland water pad, including at the terrain-only zoom. */
  standingWater?: Uint8Array;
  /** Packed river materials on profiled water pads at terrain-only zoom. */
  riverRamps?: Uint32Array;
}

/**
 * Belt TIN. The isolines every `step` meters are the belt boundaries: every vertex lies on one of
 * them (at exactly its level) or on the shared tile border. Steps:
 *   1. marching squares traces the isolines (asymptotic decider → lines of different levels
 *      never cross);
 *   2. Douglas–Peucker simplifies them, then segments that cross another line or the border are
 *      refined back towards the raw line until no two boundaries cross (topology preserved);
 *   3. constrained Delaunay with every boundary segment as a fixed edge: no triangle crosses an
 *      isoline, so each triangle lies inside one belt;
 *   4. free edges are flipped so a triangle spans its belt (touches both boundaries) instead of
 *      lying flat on one of them.
 * Pure and deterministic: the mesh, the collision probe and the OSM drape all call this with the
 * same lattice and see the same surface.
 */
export interface TinOptions {
  step?: number;
  /** contour vertex budget (default MAX_VERTS): over it the isolines are simplified harder, then the belts thickened */
  maxVerts?: number;
  eps?: number;
  /** the loosest the budget simplifies the isolines to, lattice cells (default EPS_MAX): past it the belts are thickened */
  epsMax?: number;
  /** shared edge profiles (see TileBorders); without them the lattice edge nodes are used */
  borders?: TileBorders;
  /** vertical tolerance of the simplified tile border, metres (default BORDER_TOL_M) */
  borderTol?: number;
  /**
   * After the belts: every lattice node (off the border) where the TIN is off the lattice by more
   * than this many metres becomes a vertex at the lattice's height, a few rounds, at most
   * MAX_RELIEF_POINTS. The detailed tiles use it: their roads and rivers lie on the true relief,
   * and a relief coarser than that lets them show through it in trenches. Undefined: belts only.
   */
  reliefTol?: number;
  /** filled with intermediate results when given (inspector tool); does not change the output */
  debug?: TinDebug;
  /** colour labels over the tile: free edges are also flipped toward single-colour triangles */
  colour?: ColourLabels;
  /** colour boundaries (lattice coordinates) forced in as fixed edges, longest first */
  colourLines?: { lines: Array<{ pts: Pt[]; closed: boolean }>; maxVerts?: number };
  /**
   * Inscribed isolines (default true, the game's surface): simplification keeps the same points,
   * but every simplified segment is then moved uphill (into the ground) by as much as it passed
   * downhill of the raw line it replaces, so the belts lie inside the relief instead of following
   * it both ways. false: plain Douglas–Peucker, the line kept as close to the raw one as it gets.
   */
  inscribed?: boolean;
  /**
   * OSM natural=coastline ways (lon/lat, whole, land on their left) when the tile's OSM is loaded.
   * Fixed edges at 0 m where they cross the tile, and the side of the nearest one decides sea and
   * land — for the faces, and for the lattice (sea nodes down to 0 m, land nodes up to LAND_MIN_M)
   * — wherever it can tell and the DEM is low enough (COAST_SEA_MAX_M, near the coastline COAST_SEA_NEAR_MAX_M); elsewhere the DEM's
   * shoreline still decides. An empty list means the tile's OSM is loaded and has no coastline:
   * the tile is then all sea or all land (the DEM's majority). Undefined: OSM not loaded, the DEM
   * decides alone. Every builder of a tile's TIN must pass the same.
   */
  coast?: ReadonlyArray<ReadonlyArray<LonLat>>;
  /** Retain sea lattice points within this distance of the coast for interpolated shoals. */
  shelfReachM?: number;
  /** A registered crop provides land evidence when the tile has no mapped coastline. */
  mappedLand?: boolean;
  /**
   * Aerodrome pads (see aerodrome.ts) over the tile, with the lattice already on them (applyPads).
   * Their outlines become fixed edges and every vertex on or inside one takes the pad's plane, so
   * no face inside an aerodrome bends. Every builder of a tile's TIN must pass the same.
   */
  pads?: ReadonlyArray<Pad>;
  /**
   * Lines forced in as fixed edges on the relief built so far (lattice coordinates): they subdivide
   * its faces, their vertices take its height there; a vertex where they cross another fixed edge
   * too. An end on the tile border becomes a border vertex. (The road beds, surface-tin.ts.)
   */
  fixedLines?: ReadonlyArray<ReadonlyArray<Pt>>;
  /** points added on the relief built so far the same way (on the border: border vertices) */
  extraPoints?: ReadonlyArray<Pt>;
  /**
   * The final height of every vertex from its height on the relief (lattice coordinates), but for
   * the sea (at or below 0 m), the coastline and the aerodrome pads. A vertex on the tile border
   * that is not one both neighbours have (a profile point, an extra point or a fixed line's end
   * there) then takes the height on the border line between the shared ones next to it, so the
   * two tiles draw the same border.
   */
  reshape?: (x: number, y: number, h: number) => number;
  /**
   * A surface over the relief (surface-tin.ts), planned once the relief is built: it is given the
   * relief's vertices and fixed edges, and gives the extra points, the final heights, and the
   * fixed lines — again after each build, from its vertex count, until it returns none (that build
   * stands). Takes the place of fixedLines, extraPoints and reshape.
   */
  surface?: (relief: { shelf: readonly Pt[]; vx: ReadonlyArray<number>; vy: ReadonlyArray<number>; constraints: ReadonlyArray<readonly [number, number]> }) => SurfacePlan;
}

export interface SurfacePlan {
  extraPoints: ReadonlyArray<Pt>;
  /** On a profiled channel the plan may raise a bank above the polygon's water level. */
  reshape: (x: number, y: number, h: number, channelVertex?: number) => number;
  /** the fixed lines for the first build (no argument), or for another after a build of `vertices`; undefined: that build stands */
  next(vertices?: number): ReadonlyArray<ReadonlyArray<Pt>> | undefined;
}

/** land beside an OSM coastline is lifted to at least this height (the DEM has it at or below 0) */
export const LAND_MIN_M = 1;
/**
 * The OSM coastline makes sea only where the DEM is below this: it fixes a shore the DEM blurs,
 * it never floods relief. Coastline ways come with loose ends and gaps (what does not touch the
 * tile is not downloaded), and a wrong side once laid whole mountains under the sea.
 */
export const COAST_SEA_MAX_M = 5;
/**
 * Within COAST_SEA_NEAR_M of the coastline the sea may go up to this: the DEM can hold a false
 * shore of 5–12 m hundreds of metres out to sea (Netanya, 14/9777/6635: up to 450 m past the
 * coastline), which stood in the water as a green headland. A mountain on a wrong side stays dry.
 */
export const COAST_SEA_NEAR_MAX_M = 20;
export const COAST_SEA_NEAR_M = 600;
/** a TIN vertex this close outside an aerodrome outline (metres) is on it */
const PAD_ON_M = 0.5;
/** simplification of the OSM coastline inside a tile, lattice cells */
const COAST_EPS = 0.25;

/**
 * Vertical tolerance of the tile border, metres. The border is as coarse as the interior: inside
 * a tile nothing but isolines and errors beyond REFINE_TOL of the belt step (REFINE_TOL_M at
 * most) shapes the relief, so a border that followed it more closely would put a ring of
 * vertices around a tile with an
 * empty interior (56 on one flat forest tile, fanned into 54 slivers across it instead of two
 * triangles) and rows of small pyramids along seams. Nothing next to the border disagrees with
 * it either: colour boundaries only subdivide the relief surface (see buildTerrainTin).
 */
export const BORDER_TOL_M = 40;

/**
 * A border profile (x along the edge in metres, y height) simplified for the tile edge. Sea —
 * everything below COAST_LEVEL — is set to 0 m first, as the coastline does inside the tile, and
 * the last sea point before land and the first after it are always kept: a simplified segment
 * from the shore up a hill would otherwise lift the border over open water (0.5–20 m in a bay),
 * and every face reaching that border vertex would leave the sea and take a land colour.
 * Deterministic in the profile alone, so the two tiles sharing an edge still agree on it.
 */
export function simplifyBorder(pts: Pt[], tol: number): Pt[] {
  const p = pts.map((q) => (q.y < COAST_LEVEL ? { x: q.x, y: 0 } : q));
  const n = p.length;
  if (n <= 2) return p;
  const sea = (k: number) => p[k].y === 0;
  const breaks = [0];
  for (let k = 1; k < n - 1; k++) if (sea(k) && (!sea(k - 1) || !sea(k + 1))) breaks.push(k);
  breaks.push(n - 1);
  const out: Pt[] = [p[0]];
  for (let b = 1; b < breaks.length; b++) {
    const lo = breaks[b - 1], hi = breaks[b];
    const run = p.slice(lo, hi + 1);
    // all sea: a straight line at 0 m; otherwise the land in between simplified as before
    const kept = run.every((q) => q.y === 0) ? [run[0], run[run.length - 1]] : simplifyOpen(run, tol);
    for (let k = 1; k < kept.length; k++) out.push(kept[k]);
  }
  return out;
}

/** default cap on vertices taken from colour boundaries (crossings with isolines come on top) */
export const MAX_COLOUR_VERTS = 80;

/**
 * Quantized imagery over the tile, `size`² pixels covering lattice [0, grid]² (row-major, north
 * first). The final flip pass prefers, after fewer flat triangles, the diagonal whose two
 * triangles hold fewer pixels off their own majority colour, while the lattice error under the
 * quad stays within `maxDh` metres (or does not grow where it is already larger).
 */
export interface ColourLabels {
  label: Uint8Array;
  size: number;
  /** height-error allowance for a colour flip, metres (default: step × REFINE_TOL) */
  maxDh?: number;
}

export interface TinDebug {
  /** belt step and simplification tolerance actually used (after budget escalation) */
  step?: number;
  eps?: number;
  /** raw marching-squares isolines at the final step, before simplification */
  raw?: Polyline[];
  /** fixed edges (vertex ids): border chain and simplified isolines */
  constraints?: Array<[number, number]>;
  /** constraints the triangulation could not insert */
  missing?: number;
  /** number of leading vertices on the tile border */
  borderVerts?: number;
  /** vertices added by error-driven refinement */
  refined?: number;
  /** flips made for colour purity in the last triangulation */
  colourFlips?: number;
  /** colour-boundary vertices and their crossings with isolines in the last triangulation */
  colourVerts?: number;
  colourCrossings?: number;
  /** inscribed isolines: vertices moved uphill, and vertices put back (their move crossed something) */
  inscribedMoved?: number;
  inscribedReverted?: number;
}

/** one isoline being simplified: raw points (rings repeat point 0 at the end) and a keep-mask */
interface Chain {
  level: number;
  pts: Pt[];
  keep: Uint8Array;
}

function distToSeg(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** keep the raw point of (lo, hi) farthest from the chord; false when the span is already raw */
function refine(c: Chain, lo: number, hi: number): boolean {
  let best = -1, bd = -1;
  for (let k = lo + 1; k < hi; k++) {
    const d = distToSeg(c.pts[k], c.pts[lo], c.pts[hi]);
    if (d > bd) {
      bd = d;
      best = k;
    }
  }
  if (best < 0) return false;
  c.keep[best] = 1;
  return true;
}

function dpInto(c: Chain, lo: number, hi: number, eps: number): void {
  const stack: Array<[number, number]> = [[lo, hi]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1, wd = eps;
    for (let k = a + 1; k < b; k++) {
      const d = distToSeg(c.pts[k], c.pts[a], c.pts[b]);
      if (d > wd) {
        wd = d;
        worst = k;
      }
    }
    if (worst >= 0) {
      c.keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
}

function makeChain(line: Polyline, eps: number): Chain {
  const pts = line.closed ? [...line.pts, line.pts[0]] : line.pts;
  const c: Chain = { level: line.level, pts, keep: new Uint8Array(pts.length) };
  const last = pts.length - 1;
  c.keep[0] = c.keep[last] = 1;
  if (line.closed) {
    // split the ring at the point farthest from its start, so it keeps at least a triangle
    let far = 1, fd = -1;
    for (let k = 1; k < last; k++) {
      const d = Math.hypot(pts[k].x - pts[0].x, pts[k].y - pts[0].y);
      if (d > fd) {
        fd = d;
        far = k;
      }
    }
    c.keep[far] = 1;
    dpInto(c, 0, far, eps);
    dpInto(c, far, last, eps);
    if (c.keep.reduce((s, v) => s + v, 0) < 4) refine(c, 0, far) || refine(c, far, last);
  } else {
    dpInto(c, 0, last, eps);
  }
  return c;
}

const orient2 = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
/** segments ab and cd cross or touch away from a shared endpoint */
function segsMeet(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const same = (p: Pt, q: Pt) => p.x === q.x && p.y === q.y;
  const tol = 1e-9;
  if (same(a, c) || same(a, d) || same(b, c) || same(b, d)) {
    if ((same(a, c) && same(b, d)) || (same(a, d) && same(b, c))) return false; // the same edge
    // sharing one end they can still overlap: e.g. an isoline chord running along the tile edge
    // over a border vertex. Then the far end of one lies on the other.
    const [p, q] = same(a, c) || same(a, d) ? [b, same(a, c) ? d : c] : [a, same(b, c) ? d : c];
    return distToSeg(q, a, b) < tol || distToSeg(p, c, d) < tol;
  }
  const o1 = orient2(a, b, c), o2 = orient2(a, b, d), o3 = orient2(c, d, a), o4 = orient2(c, d, b);
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  // a point (almost) on the other segment would split a fixed edge
  return distToSeg(c, a, b) < tol || distToSeg(d, a, b) < tol || distToSeg(a, c, d) < tol || distToSeg(b, c, d) < tol;
}

interface Seg {
  a: Pt;
  b: Pt;
  chain: number; // −1 for the tile border
  lo: number;
  hi: number;
}

/** last inscribe() run: vertices moved, chains reverted (read into TinDebug) */
const inscribedStats = { moved: 0, reverted: 0 };

/**
 * Inscribed isolines (TinOptions.inscribed): the simplified points of every chain, moved uphill so
 * that no simplified segment passes downhill of a raw point it replaced. Nothing is added: each
 * segment is shifted along its uphill normal by the largest such overshoot (turned about its end
 * when that end is fixed on the tile border), and a vertex between two segments goes to the
 * intersection of their shifted lines (a segment without overshoot keeps its line). Moves are
 * capped at 2·eps; the ends of a moved segment that would cross another boundary, or a point
 * that would leave the tile, go back to their raw points. Returns, per chain, the moved points
 * by raw index.
 */
function inscribe(chains: Chain[], border: Seg[], uphill: (p: Pt, q: Pt) => number, eps: number, grid: number): Array<Map<number, Pt> | undefined> {
  const onBorder = (p: Pt) => p.x <= 0 || p.y <= 0 || p.x >= grid || p.y >= grid;
  const cap = 2 * eps;
  const out: Array<Map<number, Pt> | undefined> = chains.map((c) => {
    const ks: number[] = [];
    for (let k = 0; k < c.pts.length; k++) if (c.keep[k]) ks.push(k);
    if (ks.length < 2) return undefined;
    const last = c.pts.length - 1;
    const ring = c.pts[0].x === c.pts[last].x && c.pts[0].y === c.pts[last].y;
    // per kept point: the (normal, distance) each adjacent segment needs it moved by
    const need = new Map<number, Array<{ nx: number; ny: number; d: number }>>();
    const add = (k: number, nx: number, ny: number, d: number) => {
      const key = ring && k === last ? 0 : k;
      (need.get(key) ?? need.set(key, []).get(key)!).push({ nx, ny, d });
    };
    for (let i = 0; i + 1 < ks.length; i++) {
      const ka = ks[i], kb = ks[i + 1];
      const a = c.pts[ka], b = c.pts[kb];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len === 0) continue;
      const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
      let nx = -uy, ny = ux;
      // uphill side of the segment: where the raw points it replaces rise (its middle if none)
      let rise = 0;
      for (let m = ka + 1; m < kb; m++) rise += uphill(c.pts[m], { x: c.pts[m].x + nx, y: c.pts[m].y + ny });
      if (kb === ka + 1) rise = uphill({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, { x: (a.x + b.x) / 2 + nx, y: (a.y + b.y) / 2 + ny });
      if (rise < 0) { nx = -nx; ny = -ny; }
      const fa = onBorder(a), fb = onBorder(b);
      let da = 0, db = 0;
      for (let m = ka + 1; m < kb; m++) {
        const p = c.pts[m];
        const sOff = (p.x - a.x) * nx + (p.y - a.y) * ny; // > 0: the raw point is uphill of the segment
        if (sOff <= 0) continue;
        const t = Math.max(0.1, Math.min(0.9, ((p.x - a.x) * ux + (p.y - a.y) * uy) / len));
        if (!fa && !fb) da = db = Math.max(da, sOff);
        else if (fa && !fb) db = Math.max(db, sOff / t);
        else if (!fa && fb) da = Math.max(da, sOff / (1 - t));
      }
      if (!fa) add(ka, nx, ny, da);
      if (!fb) add(kb, nx, ny, db);
    }
    const moved = new Map<number, Pt>();
    for (const [k, cs] of need) {
      if (!cs.some((q) => q.d > 0)) continue;
      let vx: number, vy: number;
      if (cs.length === 1) {
        vx = cs[0].nx * cs[0].d; vy = cs[0].ny * cs[0].d;
      } else {
        const [p, q] = cs;
        const det = p.nx * q.ny - p.ny * q.nx;
        if (Math.abs(det) < 0.2) {
          // nearly straight through the vertex: move along the mean normal by the larger need
          const mx = p.nx + q.nx, my = p.ny + q.ny, ml = Math.hypot(mx, my) || 1;
          const d = Math.max(p.d, q.d);
          vx = (mx / ml) * d; vy = (my / ml) * d;
        } else {
          vx = (p.d * q.ny - q.d * p.ny) / det;
          vy = (q.d * p.nx - p.d * q.nx) / det;
        }
      }
      const vl = Math.hypot(vx, vy);
      if (vl > cap) { vx *= cap / vl; vy *= cap / vl; }
      moved.set(k, { x: c.pts[k].x + vx, y: c.pts[k].y + vy });
      if (ring && k === 0) moved.set(last, moved.get(0)!);
    }
    return moved.size ? moved : undefined;
  });

  // a moved segment must still cross nothing and stay inside the tile; otherwise its ends go back
  // to their raw points (the rest of the chain stays moved)
  const segsOf = (ci: number): Seg[] => {
    const c = chains[ci], m = out[ci];
    const p = (k: number) => m?.get(k) ?? c.pts[k];
    const segs: Seg[] = [];
    let lo = -1;
    for (let k = 0; k < c.pts.length; k++) {
      if (!c.keep[k]) continue;
      if (lo >= 0) segs.push({ a: p(lo), b: p(k), chain: ci, lo, hi: k });
      lo = k;
    }
    return segs;
  };
  let reverted = 0;
  const back = (ci: number, k: number): boolean => {
    const m = out[ci];
    if (!m?.has(k)) return false;
    const last = chains[ci].pts.length - 1;
    m.delete(k);
    if (k === 0 || k === last) { m.delete(0); m.delete(last); }
    reverted++;
    return true;
  };
  for (let round = 0; round < 200; round++) {
    let changed = false;
    for (const [ci, m] of out.entries()) {
      for (const [k, q] of [...(m ?? [])]) if (q.x <= 0 || q.y <= 0 || q.x >= grid || q.y >= grid) changed = back(ci, k) || changed;
    }
    const segs = [...border, ...chains.flatMap((_, ci) => segsOf(ci))];
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      for (let j = i + 1; j < segs.length; j++) {
        const t = segs[j];
        if (Math.max(s.a.x, s.b.x) < Math.min(t.a.x, t.b.x) || Math.max(t.a.x, t.b.x) < Math.min(s.a.x, s.b.x)) continue;
        if (Math.max(s.a.y, s.b.y) < Math.min(t.a.y, t.b.y) || Math.max(t.a.y, t.b.y) < Math.min(s.a.y, s.b.y)) continue;
        if (!segsMeet(s.a, s.b, t.a, t.b)) continue;
        for (const g of [s, t]) {
          if (g.chain < 0) continue;
          changed = back(g.chain, g.lo) || changed;
          changed = back(g.chain, g.hi) || changed;
        }
      }
    }
    if (!changed) break;
  }
  inscribedStats.moved = out.reduce((n, m) => n + (m ? m.size : 0), 0);
  // a crossing between two raw segments cannot be undone here (untangle leaves none)
  inscribedStats.reverted = reverted;
  return out;
}

/** refine chains until no two boundary segments (isolines or border) meet; deterministic */
function untangle(chains: Chain[], border: Seg[]): void {
  for (let iter = 0; iter < 500; iter++) {
    const segs: Seg[] = [...border];
    chains.forEach((c, ci) => {
      let lo = 0;
      for (let k = 1; k < c.pts.length; k++) {
        if (!c.keep[k]) continue;
        segs.push({ a: c.pts[lo], b: c.pts[k], chain: ci, lo, hi: k });
        lo = k;
      }
    });
    const minX = (s: Seg) => Math.min(s.a.x, s.b.x);
    const order = segs.map((_, i) => i).sort((i, j) => minX(segs[i]) - minX(segs[j]) || i - j);
    const bad = new Set<number>();
    for (let oi = 0; oi < order.length; oi++) {
      const s = segs[order[oi]];
      const sx1 = Math.max(s.a.x, s.b.x), sy0 = Math.min(s.a.y, s.b.y), sy1 = Math.max(s.a.y, s.b.y);
      for (let oj = oi + 1; oj < order.length; oj++) {
        const t = segs[order[oj]];
        if (minX(t) > sx1 + 1e-9) break;
        if (Math.min(t.a.y, t.b.y) > sy1 + 1e-9 || Math.max(t.a.y, t.b.y) < sy0 - 1e-9) continue;
        if (!segsMeet(s.a, s.b, t.a, t.b)) continue;
        bad.add(order[oi]);
        bad.add(order[oj]);
      }
    }
    let changed = false;
    for (const i of [...bad].sort((x, y) => x - y)) {
      const s = segs[i];
      if (s.chain >= 0 && refine(chains[s.chain], s.lo, s.hi)) changed = true;
    }
    if (!changed) return;
  }
}

/** refinement: error threshold as a fraction of the belt step, and its limits per tile */
export const REFINE_TOL = 0.25;
/**
 * The same threshold in metres; the smaller of the two applies. A quarter of a 250 m belt let a
 * tile with less relief than one belt stay a few border triangles: a hilltop on its edge tented
 * 45 m over the slope below it (14/9518/6396). Refinement levels stay step/8 apart: finer ones
 * spent the vertex budget sooner and left mountain tiles worse.
 */
export const REFINE_TOL_M = 30;
const REFINE_ROUNDS = 4;
const REFINE_PER_ROUND = 4;
/** lattice cells between nodes refined in one round */
const REFINE_SPACING = 4;
/** vertices refinement may add to a tile (checked after each round) */
export const MAX_REFINE_VERTS = 60;
/** TinOptions.reliefTol: rounds, and lattice nodes it may add to a tile */
const RELIEF_ROUNDS = 3;
export const MAX_RELIEF_POINTS = 2500;

/**
 * signed TIN − lattice error at every lattice node (water clamped to 0 on both sides); none under
 * a face of `sea` (seaFaces): its water is at 0 m whatever the lattice has there
 */
function latticeError(t: { vx: number[]; vy: number[]; vh: number[]; tris: Tri[] }, heights: Float32Array, grid: number, sea?: Uint8Array): Float64Array {
  const side = grid + 1;
  const err = new Float64Array(side * side);
  for (const [ti, tr] of t.tris.entries()) {
    if (sea?.[ti]) continue;
    const ax = t.vx[tr.a], ay = t.vy[tr.a], bx = t.vx[tr.b], by = t.vy[tr.b], cx = t.vx[tr.c], cy = t.vy[tr.c];
    const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (d === 0) continue;
    const ha = Math.max(0, t.vh[tr.a]), hb = Math.max(0, t.vh[tr.b]), hc = Math.max(0, t.vh[tr.c]);
    for (let j = Math.max(0, Math.ceil(Math.min(ay, by, cy))); j <= Math.min(grid, Math.floor(Math.max(ay, by, cy))); j++) {
      for (let i = Math.max(0, Math.ceil(Math.min(ax, bx, cx))); i <= Math.min(grid, Math.floor(Math.max(ax, bx, cx))); i++) {
        const w1 = ((i - ax) * (cy - ay) - (cx - ax) * (j - ay)) / d;
        const w2 = ((bx - ax) * (j - ay) - (i - ax) * (by - ay)) / d;
        const w0 = 1 - w1 - w2;
        if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
        err[j * side + i] = ha * w0 + hb * w1 + hc * w2 - Math.max(0, heights[j * side + i]);
      }
    }
  }
  return err;
}

/**
 * Colour cost of triangles for the flip pass: pixels off the triangle's majority colour, and the
 * largest lattice error under it. Memoized per triangle (the same triangles recur across passes).
 */
function colourCost(
  c: ColourLabels, vx: number[], vy: number[], vh: number[], heights: Float32Array, grid: number, maxDh: number,
): { better: (u: number, v: number, p: number, q: number) => boolean } {
  const side = grid + 1;
  const k = c.size / grid; // pixels per lattice cell
  const counts = new Uint32Array(256);
  const memo = new Map<string, [number, number]>();
  const tri = (a: number, b: number, d: number): [number, number] => {
    const key = [a, b, d].sort((x, y) => x - y).join(',');
    const hit = memo.get(key);
    if (hit) return hit;
    const ax = vx[a], ay = vy[a], bx = vx[b], by = vy[b], dx = vx[d], dy = vy[d];
    const det = (bx - ax) * (dy - ay) - (dx - ax) * (by - ay);
    let off = 0, err = 0;
    if (det !== 0) {
      // off-colour pixels: pixel centres inside the triangle (one on an edge counts for both
      // sides; the flip compares sums over the same quad, so the pass still strictly descends)
      counts.fill(0);
      let n = 0;
      const i0 = Math.max(0, Math.floor(Math.min(ax, bx, dx) * k)), i1 = Math.min(c.size - 1, Math.ceil(Math.max(ax, bx, dx) * k));
      const j0 = Math.max(0, Math.floor(Math.min(ay, by, dy) * k)), j1 = Math.min(c.size - 1, Math.ceil(Math.max(ay, by, dy) * k));
      for (let j = j0; j <= j1; j++) {
        const sy = (j + 0.5) / k;
        for (let i = i0; i <= i1; i++) {
          const sx = (i + 0.5) / k;
          const w1 = ((sx - ax) * (dy - ay) - (dx - ax) * (sy - ay)) / det;
          const w2 = ((bx - ax) * (sy - ay) - (sx - ax) * (by - ay)) / det;
          if (w1 < 0 || w2 < 0 || w1 + w2 > 1) continue;
          counts[c.label[j * c.size + i]]++;
          n++;
        }
      }
      let best = 0;
      for (let v = 0; v < 256; v++) if (counts[v] > best) best = counts[v];
      off = n - best;
      const ha = Math.max(0, vh[a]), hb = Math.max(0, vh[b]), hd = Math.max(0, vh[d]);
      for (let j = Math.max(0, Math.ceil(Math.min(ay, by, dy))); j <= Math.min(grid, Math.floor(Math.max(ay, by, dy))); j++) {
        for (let i = Math.max(0, Math.ceil(Math.min(ax, bx, dx))); i <= Math.min(grid, Math.floor(Math.max(ax, bx, dx))); i++) {
          const w1 = ((i - ax) * (dy - ay) - (dx - ax) * (j - ay)) / det;
          const w2 = ((bx - ax) * (j - ay) - (i - ax) * (by - ay)) / det;
          const w0 = 1 - w1 - w2;
          if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
          err = Math.max(err, Math.abs(ha * w0 + hb * w1 + hd * w2 - Math.max(0, heights[j * side + i])));
        }
      }
    }
    const r: [number, number] = [off, err];
    memo.set(key, r);
    return r;
  };
  return {
    // edge u–v with opposite p, q → diagonal p–q
    better: (u, v, p, q) => {
      const [o1, e1] = tri(u, v, p), [o2, e2] = tri(u, v, q);
      const [n1, f1] = tri(p, q, u), [n2, f2] = tri(p, q, v);
      if (n1 + n2 >= o1 + o2) return false;
      return Math.max(f1, f2) <= Math.max(maxDh, e1, e2);
    },
  };
}

function latticeHeight(heights: Float32Array, grid: number, p: Pt): number {
  const side = grid + 1;
  const i = Math.min(grid - 1, Math.max(0, Math.floor(p.x))), j = Math.min(grid - 1, Math.max(0, Math.floor(p.y)));
  const tx = p.x - i, ty = p.y - j;
  const h = (a: number, b: number) => heights[b * side + a];
  return (h(i, j) * (1 - tx) + h(i + 1, j) * tx) * (1 - ty) + (h(i, j + 1) * (1 - tx) + h(i + 1, j + 1) * tx) * ty;
}

/**
 * Add colour boundaries to the fixed edges. A boundary segment crossing a fixed edge splits both
 * at the crossing (height interpolated along the fixed edge: its level for an isoline); a crossing
 * next to an end snaps to that end; a boundary point lying on a fixed edge is dropped (it would
 * split the edge without being a crossing), except an end on the tile border, which the caller
 * has made a border vertex. Deterministic: boundaries in the given order.
 */
function insertColourLines(
  lines: Pt[][],
  constraints: Array<[number, number]>,
  vx: number[], vy: number[], vh: number[],
  vid: (p: Pt, h: number) => number,
  heightAt: (p: Pt) => number,
  stats: { verts: number; crossings: number },
  /** an end of a boundary that is already a vertex of the fixed edges (on the tile border): kept */
  isEnd: (p: Pt) => boolean = () => false,
  /** fixed edge `ci` was split at a crossing; its second half is the new edge `added` */
  onSplit: (ci: number, added: number) => void = () => {},
): void {
  const SNAP = 1e-3; // lattice cells
  const P = (k: number): Pt => ({ x: vx[k], y: vy[k] });
  stats.verts = 0;
  stats.crossings = 0;
  for (const line of lines) {
    // drop points sitting on an existing fixed edge (or on a vertex of one)
    const pts = line.filter((p, i) =>
      ((i === 0 || i === line.length - 1) && isEnd(p)) || !constraints.some(([a, b]) => distToSeg(p, P(a), P(b)) < SNAP));
    if (pts.length < 2) continue;
    let prev = -1;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      const before = vx.length;
      const id = vid(p, heightAt(p));
      if (vx.length > before) stats.verts++;
      if (prev >= 0 && prev !== id) {
        // split this boundary segment at every crossing with the fixed edges, nearest first
        const a = P(prev), b = P(id);
        const hits: Array<{ t: number; ci: number; s: number }> = [];
        constraints.forEach(([u, v], ci) => {
          if (u === prev || v === prev || u === id || v === id) return;
          const c = P(u), d = P(v);
          const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
          if (den === 0) return;
          const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
          const s2 = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / den;
          if (t <= 0 || t >= 1 || s2 < 0 || s2 > 1) return;
          hits.push({ t, ci, s: s2 });
        });
        hits.sort((h1, h2) => h1.t - h2.t || h1.ci - h2.ci);
        let from = prev;
        for (const h of hits) {
          const [u, v] = constraints[h.ci];
          const c = P(u), d = P(v);
          const len = Math.hypot(d.x - c.x, d.y - c.y);
          let w: number;
          if (h.s * len < SNAP) w = u;
          else if ((1 - h.s) * len < SNAP) w = v;
          else {
            const q = { x: c.x + (d.x - c.x) * h.s, y: c.y + (d.y - c.y) * h.s };
            w = vid(q, vh[u] + (vh[v] - vh[u]) * h.s);
            constraints[h.ci] = [u, w];
            constraints.push([w, v]);
            onSplit(h.ci, constraints.length - 1);
            stats.crossings++;
          }
          if (w !== from) constraints.push([from, w]);
          from = w;
        }
        if (from !== id) constraints.push([from, id]);
      }
      prev = id;
    }
  }
}

/**
 * Fixed lines and extra points (TinOptions.fixedLines / extraPoints) into the fixed edges, like
 * insertColourLines but over thousands of segments: the fixed edges and the vertices are found by
 * cell. A segment crossing a fixed edge splits both there (the height interpolated along the fixed
 * edge); a segment running through a vertex (an end of a collinear edge: the square ends of a road's
 * carriageway and shoulder lie on one line) is split there; a point on a fixed edge (a line's or an
 * extra one) splits it. Deterministic.
 */
function insertFixedLines(
  lines: ReadonlyArray<ReadonlyArray<Pt>>,
  points: ReadonlyArray<Pt>,
  constraints: Array<[number, number]>,
  vx: number[], vy: number[], vh: number[],
  vid: (p: Pt, h: number) => number,
  heightAt: (p: Pt) => number,
  isEnd: (p: Pt) => boolean,
  onSplit: (ci: number, added: number) => void,
): void {
  const SNAP = 1e-3; // lattice cells
  // a quarter cell: a city's fixed lines are dozens to a lattice cell, and every point and segment
  // tries the lines of the cells it touches
  const CELL = 0.25;
  const cells = new Map<number, number[]>();
  const key = (cx: number, cy: number) => (cx + 1024) * 4096 + (cy + 1024);
  /** the cells with a point within SNAP of segment a–b, column by column (not its box: an edge across the tile) */
  const alongCells = (ax: number, ay: number, bx: number, by: number, visit: (k: number) => void) => {
    const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx);
    for (let cx = Math.floor((x0 - SNAP) / CELL); cx <= Math.floor((x1 + SNAP) / CELL); cx++) {
      let lo = Math.min(ay, by), hi = Math.max(ay, by);
      if (ax !== bx) {
        // the segment over the column widened by SNAP
        const xa = Math.max(x0, cx * CELL - SNAP), xb = Math.min(x1, (cx + 1) * CELL + SNAP);
        const ya = ay + ((by - ay) * (xa - ax)) / (bx - ax), yb = ay + ((by - ay) * (xb - ax)) / (bx - ax);
        lo = Math.min(ya, yb);
        hi = Math.max(ya, yb);
      }
      for (let cy = Math.floor((lo - SNAP) / CELL); cy <= Math.floor((hi + SNAP) / CELL); cy++) visit(key(cx, cy));
    }
  };
  const index = (ci: number) => {
    const [u, v] = constraints[ci];
    alongCells(vx[u], vy[u], vx[v], vy[v], (k) => {
      const l = cells.get(k);
      if (l) l.push(ci);
      else cells.set(k, [ci]);
    });
  };
  for (let ci = 0; ci < constraints.length; ci++) index(ci);
  // every vertex by cell (while there are lines to run through them)
  const vcells = new Map<number, number[]>();
  const indexVertex = (k: number) => {
    const c = key(Math.floor(vx[k] / CELL), Math.floor(vy[k] / CELL));
    const l = vcells.get(c);
    if (l) l.push(k);
    else vcells.set(c, [k]);
  };
  if (lines.length) for (let k = 0; k < vx.length; k++) indexVertex(k);
  const vertex = (p: Pt, h: number): number => {
    const n = vx.length, id = vid(p, h);
    if (id === n && lines.length) indexVertex(id);
    return id;
  };
  const add = (u: number, v: number) => {
    constraints.push([u, v]);
    index(constraints.length - 1);
  };
  /** the fixed edges in the cells along segment a–b (a point: a = b), each once (in a deterministic order) */
  const seen: number[] = [];
  let stamp = 0;
  const nearSeg = (a: Pt, b: Pt): number[] => {
    const out: number[] = [];
    stamp++;
    alongCells(a.x, a.y, b.x, b.y, (k) => {
      for (const ci of cells.get(k) ?? []) {
        if (seen[ci] === stamp) continue;
        seen[ci] = stamp;
        out.push(ci);
      }
    });
    return out;
  };
  /** the fixed edges that may pass within SNAP of a point: those of its cell (each is in every cell within SNAP of it) */
  const nearPoint = (x: number, y: number): ReadonlyArray<number> => cells.get(key(Math.floor(x / CELL), Math.floor(y / CELL))) ?? [];
  /**
   * where segment a–b crosses fixed edge ci: fractions along both, or undefined. Near-parallel
   * lines (collinear pieces of one line) give a point that is on neither: none.
   */
  const crossingOf = (a: Pt, b: Pt, ci: number): { t: number; s: number } | undefined => {
    const [u, v] = constraints[ci];
    const c = { x: vx[u], y: vy[u] }, d = { x: vx[v], y: vy[v] };
    const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
    if (den === 0) return undefined;
    const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
    const s = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / den;
    if (s < 0 || s > 1) return undefined;
    const gap = Math.hypot(a.x + (b.x - a.x) * t - c.x - (d.x - c.x) * s, a.y + (b.y - a.y) * t - c.y - (d.y - c.y) * s);
    return gap <= SNAP ? { t, s } : undefined;
  };
  /**
   * every fixed edge passing within SNAP of vertex w (off its ends) split there: it runs through w
   * (one collinear with the edge w split, or by the crossing w is on)
   */
  const pierce = (w: number): void => {
    for (const ci of nearPoint(vx[w], vy[w])) {
      const [u, v] = constraints[ci];
      if (u === w || v === w) continue;
      const ax = vx[u], ay = vy[u], dx = vx[v] - ax, dy = vy[v] - ay, len = Math.hypot(dx, dy);
      if (len === 0) continue;
      const s = ((vx[w] - ax) * dx + (vy[w] - ay) * dy) / (len * len);
      if (s * len <= SNAP || (1 - s) * len <= SNAP) continue;
      if (Math.abs((vx[w] - ax) * dy - (vy[w] - ay) * dx) / len >= SNAP) continue;
      through(ci, w);
    }
  };
  /** fixed edge ci bent to run through vertex w (up to SNAP off its line: into the cells round its new course too) */
  const through = (ci: number, w: number): void => {
    const [u, v] = constraints[ci];
    if (u === w || v === w) return;
    constraints[ci] = [u, w];
    index(ci);
    add(w, v);
    onSplit(ci, constraints.length - 1);
  };
  /** split fixed edge ci at fraction s: the new vertex */
  const split = (ci: number, s: number): number => {
    const [u, v] = constraints[ci];
    // on an axis-parallel edge (the tile border) exactly on its line
    const q = {
      x: vx[u] === vx[v] ? vx[u] : vx[u] + (vx[v] - vx[u]) * s,
      y: vy[u] === vy[v] ? vy[u] : vy[u] + (vy[v] - vy[u]) * s,
    };
    const w = vertex(q, vh[u] + (vh[v] - vh[u]) * s);
    if (w === u || w === v) return w;
    constraints[ci] = [u, w]; // still in its old cells: they cover the shorter edge
    add(w, v);
    onSplit(ci, constraints.length - 1);
    pierce(w);
    return w;
  };
  /**
   * The vertex p is to be when it lies on a fixed edge (within SNAP): that edge split there, or
   * its end when that is within SNAP; undefined off every fixed edge
   */
  const onEdge = (p: Pt): number | undefined => {
    for (const ci of nearPoint(p.x, p.y)) {
      const [u, v] = constraints[ci];
      const ax = vx[u], ay = vy[u], dx = vx[v] - ax, dy = vy[v] - ay, len = Math.hypot(dx, dy);
      if (len === 0) continue;
      const s = ((p.x - ax) * dx + (p.y - ay) * dy) / (len * len);
      if (s * len < -SNAP || (1 - s) * len < -SNAP) continue;
      if (Math.abs((p.x - ax) * dy - (p.y - ay) * dx) / len >= SNAP) continue;
      return s * len <= SNAP ? u : (1 - s) * len <= SNAP ? v : split(ci, s);
    }
    return undefined;
  };

  for (const line of lines) {
    let prev = -1;
    for (let k = 0; k < line.length; k++) {
      const p = line[k];
      let id: number;
      const end = (k === 0 || k === line.length - 1) && isEnd(p);
      const on = end ? undefined : onEdge(p);
      const known = vx.length;
      id = on ?? vertex(p, heightAt(p));
      // a fixed edge passing within SNAP of it runs through it: an end on the border (not snapped
      // to one) or a vertex there before (off every edge, a new point is off them all)
      if (on === undefined && (end || id < known)) pierce(id);
      if (prev >= 0 && prev !== id) {
        const a = { x: vx[prev], y: vy[prev] }, b = { x: vx[id], y: vy[id] };
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        // the vertices it runs through (within SNAP, off its ends): split there; ci −1
        const hits: Array<{ t: number; ci: number; w?: number }> = [];
        const onSeg = new Set<number>();
        alongCells(a.x, a.y, b.x, b.y, (k) => {
          for (const m of vcells.get(k) ?? []) {
            if (m === prev || m === id) continue;
            const t = ((vx[m] - a.x) * (b.x - a.x) + (vy[m] - a.y) * (b.y - a.y)) / (segLen * segLen);
            if (t * segLen <= SNAP || (1 - t) * segLen <= SNAP) continue;
            if (Math.abs((vx[m] - a.x) * (b.y - a.y) - (vy[m] - a.y) * (b.x - a.x)) / segLen >= SNAP) continue;
            hits.push({ t, ci: -1, w: m });
            onSeg.add(m);
          }
        });
        for (const ci of nearSeg(a, b)) {
          const [u, v] = constraints[ci];
          // an edge from a vertex it runs through meets it there (or lies along it)
          if (u === prev || v === prev || u === id || v === id || onSeg.has(u) || onSeg.has(v)) continue;
          const x = crossingOf(a, b, ci);
          if (!x || x.t < 0 || x.t > 1) continue;
          // crossing it at an end: it runs through that end (a few millimetres off its line)
          if (x.t * segLen <= SNAP) through(ci, prev);
          else if ((1 - x.t) * segLen <= SNAP) through(ci, id);
          else hits.push({ t: x.t, ci });
        }
        hits.sort((h1, h2) => h1.t - h2.t || h1.ci - h2.ci || (h1.w ?? 0) - (h2.w ?? 0));
        let from = prev, along = 0;
        for (const h of hits) {
          let w = h.w;
          if (w === undefined) {
            // the edge as it is now (a split here may have cut it at a vertex placed on the segment:
            // it meets the segment there), and its crossing ahead of the last vertex placed
            const [u, v] = constraints[h.ci];
            if (u === from || v === from) continue;
            const x = crossingOf(a, b, h.ci);
            if (!x || x.t <= along || x.t >= 1) continue;
            const len = Math.hypot(vx[v] - vx[u], vy[v] - vy[u]);
            w = x.s * len < SNAP ? u : (1 - x.s) * len < SNAP ? v : split(h.ci, x.s);
          }
          if (w !== from) add(from, w);
          from = w;
          along = Math.max(along, ((vx[w] - a.x) * (b.x - a.x) + (vy[w] - a.y) * (b.y - a.y)) / (segLen * segLen));
        }
        if (from !== id) add(from, id);
      }
      prev = id;
    }
  }
  for (const p of points) {
    // on a fixed edge it splits it (or is its end), as a line's point does
    if (isEnd(p) || onEdge(p) !== undefined) continue;
    vertex(p, heightAt(p));
  }
}

/** rings smaller than the tolerance are noise at this detail level */
function tinyRing(line: Polyline, eps: number): boolean {
  if (!line.closed) return false;
  const xs = line.pts.map((p) => p.x), ys = line.pts.map((p) => p.y);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < eps * 2;
}

/** the isoline of `lines` passing nearest to node (i, j) that is not already a chain */
function nearestNewLine(lines: Polyline[], chains: Chain[], i: number, j: number): Polyline | null {
  let best: Polyline | null = null, bd = Infinity;
  for (const l of lines) {
    if (chains.some((c) => c.level === l.level && c.pts[0].x === l.pts[0].x && c.pts[0].y === l.pts[0].y)) continue;
    let d = Infinity;
    for (const p of l.pts) d = Math.min(d, Math.hypot(p.x - i, p.y - j));
    if (d < bd) {
      bd = d;
      best = l;
    }
  }
  return best;
}

export function buildTerrainTin(tile: Tile, grid: number, heights: Float32Array, opts: TinOptions = {}): TerrainTin {
  const side = grid + 1;
  if (heights.length !== side * side) throw new Error('heights grid size mismatch');
  const baseStep = opts.step ?? beltStepForZoom(tile.z);
  // Tile borders must not depend on per-tile escalation: neighbours simplify the shared edge
  // with the same tolerance, so seams stay within it (skirts hide the rest).
  const borderTol = opts.borderTol ?? BORDER_TOL_M;

  // OSM coastline: which side of it a lattice point lies on, and its pieces inside the tile
  const coastAll = joinLines((opts.coast ?? []).map((w) => toLatticeLine(tile, grid, w)).filter((l) => l.length >= 2));
  // OSM loaded and no coastline crosses the tile: no shore runs through it, so it is all sea or all
  // land, whatever the DEM says — a depression below 0.5 m inland (14/9515/6394) is no sea. The
  // DEM's majority decides which.
  // A coastline that only passes round the tile (our tiles hand over a stub of it from their buffer)
  // counts the same: the tile lies whole on one side, which its centre tells when the side test can,
  // and near a stub's loose ends, where it cannot, the DEM's majority (14/9777/6634).
  const tileBox = { west: 0, south: 0, east: grid, north: grid };
  const crosses = coastAll.some((l) => clipPolyline(l.map((p) => [p.x, p.y] as LonLat), tileBox).some((piece) => piece.length >= 2));
  let wholeSea = false;
  if (opts.coast && !crosses && (!opts.mappedLand || coastAll.length)) {
    const centre = coastAll.length ? coastSeaTest(coastAll)({ x: grid / 2, y: grid / 2 }) : undefined;
    if (centre !== undefined) wholeSea = centre;
    else {
      let below = 0;
      for (let k = 0; k < heights.length; k++) if (heights[k] < COAST_LEVEL) below++;
      wholeSea = below * 2 >= heights.length;
    }
  }
  const coastSide = crosses
    ? coastSeaTest(coastAll, { x: grid / 2, y: grid / 2 })
    : opts.coast || opts.mappedLand ? () => wholeSea : undefined;
  /**
   * Sea or land at point p of DEM height h, by the coastline where it can tell and the DEM can
   * agree: sea only below COAST_SEA_MAX_M; undefined leaves it to the DEM.
   */
  const cellM = tileRowMeters(tile.z, tile.y + 0.5) / grid;
  const coastDist = { d: Infinity };
  const coastVerdict = coastSide
    ? (p: Pt, h: number): boolean | undefined => {
        coastDist.d = Infinity;
        const sea = coastSide(p, coastDist);
        if (sea === undefined) return undefined;
        if (!sea || h < COAST_SEA_MAX_M) return sea;
        return h < COAST_SEA_NEAR_MAX_M && coastDist.d * cellM <= COAST_SEA_NEAR_M;
      }
    : undefined;
  const seaAt = coastVerdict
    ? (p: Pt): boolean => coastVerdict(p, latticeHeight(heights, grid, p)) ?? latticeHeight(heights, grid, p) < COAST_LEVEL
    : undefined;
  const coastPieces: Pt[][] = [];
  const shelf: Pt[] = [];
  const shelfReach = opts.shelfReachM ? opts.shelfReachM / cellM + Math.SQRT2 : 0;
  // A sea tile may see the neighbouring island only in its OSM buffer.
  const offshore = shelfReach && wholeSea && coastAll.length ? coastSeaTest(coastAll) : undefined;
  if (seaAt) {
    const box = { west: 0, south: 0, east: grid, north: grid };
    const snap = (v: number) => (Math.abs(v) < 1e-9 ? 0 : Math.abs(v - grid) < 1e-9 ? grid : v);
    for (const l of coastAll) {
      for (const piece of clipPolyline(l.map((p) => [p.x, p.y] as LonLat), box)) {
        const pts = simplifyOpen(piece.map(([x, y]) => ({ x: snap(x), y: snap(y) })), COAST_EPS);
        if (pts.length >= 2) coastPieces.push(pts);
      }
    }
    // the lattice agrees with the coastline: no land below LAND_MIN_M, no sea above 0 m
    const fixed = new Float32Array(heights);
    for (let j = 0; j <= grid; j++) {
      for (let i = 0; i <= grid; i++) {
        const k = j * side + i;
        const p = { x: i, y: j };
        const v = coastVerdict!(p, fixed[k]);
        // Include a cell diagonal beyond the last visible shoal. Long triangles
        // in open water then have the saturated distance at every corner.
        if (v && shelfReach) {
          offshore?.(p, coastDist);
          if (coastDist.d <= shelfReach) shelf.push(p);
        }
        if (v !== undefined) fixed[k] = v ? Math.min(fixed[k], 0) : Math.max(fixed[k], LAND_MIN_M);
      }
    }
    heights = fixed;
  }

  // aerodrome pads: their outlines inside the tile, and the plane height of a point on or inside one
  const pads = opts.pads ?? [];
  const padPieces: Pt[][] = [];
  const polygonPieces: Pt[][] = [];
  const toLattice = tileLattice(tile, grid);
  const polygonRings = pads.map((pad) => pad.polygon?.rings.map((ring) => ring.map(toLattice)));
  /** each pad's outline's lon/lat box, a metre wider each way than PAD_ON_M: a point off it is off the pad */
  const padBoxes = pads.map((pad) => {
    const dLat = (PAD_ON_M + 1) / 111000, dLon = dLat / Math.max(0.01, Math.cos((pad.origin.lat * Math.PI) / 180));
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const [lon, lat] of pad.ring) {
      west = Math.min(west, lon); east = Math.max(east, lon);
      south = Math.min(south, lat); north = Math.max(north, lat);
    }
    return { west: west - dLon, east: east + dLon, south: south - dLat, north: north + dLat };
  });
  const padAt = (p: Pt, tolerance = PAD_ON_M): { pad: Pad; east: number; north: number } | undefined => {
    if (!pads.length) return undefined;
    const n = 2 ** tile.z;
    const lon = ((tile.x + p.x / grid) / n) * 360 - 180;
    const lat = mercatorYToLat((tile.y + p.y / grid) / n);
    for (let k = 0; k < pads.length; k++) {
      const pad = pads[k], box = padBoxes[k];
      if (lon < box.west || lon > box.east || lat < box.south || lat > box.north) continue;
      const rings = polygonRings[k];
      if (rings) {
        if (signedOutlineDistance(rings, p.x, p.y) * cellM <= tolerance) {
          if (!pad.profile) return { pad, east: 0, north: 0 };
          const [east, north] = latLonToEnu(pad.origin, lat, lon, 0);
          return { pad, east, north };
        }
        continue;
      }
      const [east, north] = latLonToEnu(pad.origin, lat, lon, 0);
      // on the outline counts as inside: crossings computed on it land a hair either side
      if (padDistance(pad, east, north) <= tolerance) return { pad, east, north };
    }
    return undefined;
  };
  const padHeightAt = (p: Pt): number | undefined => {
    const found = padAt(p);
    return found && padHeightEnu(found.pad, found.east, found.north);
  };
  const clipPadOutlines = (target: Tile, outlines: LonLat[][]): Pt[][] => {
    const box = { west: 0, south: 0, east: grid, north: grid };
    const snap = (v: number) => (Math.abs(v) < 1e-9 ? 0 : Math.abs(v - grid) < 1e-9 ? grid : v);
    const pieces: Pt[][] = [];
    for (const ring of outlines) {
      const line = toLatticeLine(target, grid, ring);
      for (const piece of clipPolyline(line.map((p) => [p.x, p.y] as LonLat), box)) {
        const pts = piece.map(([x, y]) => ({ x: snap(x), y: snap(y) }));
        if (pts.length >= 2) pieces.push(pts);
      }
    }
    return pieces;
  };
  for (const pad of pads) {
    const pieces = clipPadOutlines(tile, pad.polygon?.rings ?? [pad.ring]);
    (pad.polygon ? polygonPieces : padPieces).push(...pieces);
    if (pad.sections) polygonPieces.push(...clipPadOutlines(tile, pad.sections));
  }
  const allPadPieces = [...padPieces, ...polygonPieces];
  // Pin sports grounds and runways too. Otherwise the relief samples a raised
  // pad crossing, but later cover vertices on that same edge sample the DEM.
  const outlineCuts = (target: Tile) => pads.flatMap((pad) =>
    clipPadOutlines(target, pad.polygon ? [...pad.polygon.rings, ...(pad.sections ?? [])] : [pad.ring]).flatMap((piece) => [piece[0], piece[piece.length - 1]]
      .map((p) => {
        const ll = gridLatLon(target, p.x, p.y, grid);
        return { p, h: padHeight(pad, ll.lon, ll.lat) };
      })));

  let minH = Infinity, maxH = -Infinity;
  for (let k = 0; k < heights.length; k++) {
    minH = Math.min(minH, heights[k]);
    maxH = Math.max(maxH, heights[k]);
  }

  // Border: one profile per edge, shared with the neighbour (TileBorders) and simplified with a
  // fixed tolerance in a frame both tiles agree on (edge length at the edge's own latitude), so
  // the two sides keep the same vertices. Order: n, s, w, e.
  const profiles: Float32Array[] = opts.borders
    ? [opts.borders.n, opts.borders.s, opts.borders.w, opts.borders.e]
    : [
        Float32Array.from({ length: side }, (_, s) => heights[s]),
        Float32Array.from({ length: side }, (_, s) => heights[grid * side + s]),
        Float32Array.from({ length: side }, (_, s) => heights[s * side]),
        Float32Array.from({ length: side }, (_, s) => heights[s * side + grid]),
      ];
  const place = (e: number, f: number): Pt =>
    e === 0 ? { x: f * grid, y: 0 } : e === 1 ? { x: f * grid, y: grid } : e === 2 ? { x: 0, y: f * grid } : { x: grid, y: f * grid };
  // the border profiles follow the coastline like the lattice (a neighbour with the same OSM does the same)
  if (seaAt) {
    profiles.forEach((prof, e) => {
      profiles[e] = Float32Array.from(prof, (h, k) => {
        const v = coastVerdict!(place(e, k / (prof.length - 1)), h);
        return v === undefined ? h : v ? Math.min(h, 0) : Math.max(h, LAND_MIN_M);
      });
    });
  }
  /** Keep the same outline crossings in the local and the coarser view of an edge. */
  const padProfile = (pts: Pt[], cuts: ReturnType<typeof outlineCuts>, edge: number, length: number, tol: number): Pt[] => {
    const crossings = cuts.flatMap(({ p, h }) => {
      const across = edge < 2 ? p.y : p.x;
      if (across !== (edge % 2 ? grid : 0)) return [];
      return [{ x: (edge < 2 ? p.x : p.y) / grid * length, y: h }];
    }).sort((a, b) => a.x - b.x);
    if (!crossings.length) return simplifyBorder(pts, tol);
    const pins = [pts[0], ...crossings, pts[pts.length - 1]];
    const result: Pt[] = [];
    let i = 0;
    for (let p = 1; p < pins.length; p++) {
      const a = pins[p - 1], b = pins[p];
      if (b.x - a.x < 1e-7) continue;
      const run = [a];
      while (i < pts.length && pts[i].x <= a.x + 1e-7) i++;
      while (i < pts.length && pts[i].x < b.x - 1e-7) run.push(pts[i++]);
      run.push(b);
      // Preserve narrow banks, islands and courtyards on the edge at both zooms.
      const kept = simplifyBorder(run, Math.min(tol, 1));
      result.push(...kept.slice(result.length ? 1 : 0));
    }
    return result;
  };
  const ownCuts = outlineCuts(tile);
  // Use the same vertex precision for border crossings and the TIN, including at corners.
  const quantize = (cell: number) => Math.round(cell * 4096);
  /** simplified profile per edge: fraction along the edge and height */
  const simplified = profiles.map((prof, e) => {
    const edgeLen = tileRowMeters(tile.z, e === 0 ? tile.y : e === 1 ? tile.y + 1 : tile.y + 0.5);
    const pts: Pt[] = Array.from(prof, (h, k) => ({ x: (k / (prof.length - 1)) * edgeLen, y: h }));
    const line = padProfile(pts, ownCuts, e, edgeLen, borderTol).map((q) => ({ f: q.x / edgeLen, h: q.y }));
    // Pin the mapped shore before interpolating any border heights. A cover edge
    // can share the coast's vertex or end between it and the first sea sample.
    // Inserting the coast later cannot correct a height already assigned by vid.
    for (const piece of coastPieces) for (const p of [piece[0], piece[piece.length - 1]]) {
      if ((e < 2 ? p.y : p.x) !== (e % 2 ? grid : 0)) continue;
      const f = (e < 2 ? p.x : p.y) / grid;
      const key = quantize(f * grid);
      const i = line.findIndex(q => quantize(q.f * grid) >= key);
      if (quantize(line[i].f * grid) === key) line[i].h = 0;
      else line.splice(i, 0, { f, h: 0 });
    }
    return line;
  });
  const lineAt = (line: Array<{ f: number; h: number }>, f: number): number => {
    let k = 1;
    while (k < line.length - 1 && line[k].f < f) k++;
    const a = line[k - 1], b = line[k];
    return b.f > a.f ? a.h + (b.h - a.h) * Math.max(0, Math.min(1, (f - a.f) / (b.f - a.f))) : a.h;
  };
  const borderPts: Array<{ p: Pt; h: number }> = [];
  simplified.forEach((line, e) => {
    for (const q of line) borderPts.push({ p: place(e, q.f), h: q.h });
  });
  // The parent's border line over this tile's half of its edge, simplified exactly as the parent
  // does it. Its vertices become border vertices here too (on this tile's own line, so nothing
  // moves): pulled onto the parent's line, the edge then follows every bend of it.
  const pz = tile.z - 1, py = tile.y >> 1;
  const parent = { z: pz, x: tile.x >> 1, y: py };
  const coarseCuts = opts.borders?.coarse && tile.z === 14 ? outlineCuts(parent) : [];
  const coarseLines = [opts.borders?.coarse?.n, opts.borders?.coarse?.s, opts.borders?.coarse?.w, opts.borders?.coarse?.e].map((prof, e) => {
    if (!prof) return null;
    const edgeLen = tileRowMeters(pz, e === 0 ? py : e === 1 ? py + 1 : py + 0.5);
    const pts: Pt[] = Array.from(prof, (h, k) => ({ x: (k / (prof.length - 1)) * edgeLen, y: h }));
    const off = ((e < 2 ? tile.x : tile.y) % 2) / 2;
    // as the parent simplifies it (its own tolerance: a coarser tile never refines its border)
    const profile = padProfile(pts, coarseCuts, e, edgeLen, BORDER_TOL_M);
    const line = profile.map((q) => ({ f: (q.x / edgeLen - off) * 2, h: q.y }));
    for (const q of line) if (q.f > 0 && q.f < 1) borderPts.push({ p: place(e, q.f), h: lineAt(simplified[e], q.f) });
    return line;
  });
  /** border edge of a lattice point (0 n, 1 s, 2 w, 3 e; corners report the first), −1 inside */
  const edgeOf = (p: Pt) => (p.y === 0 ? 0 : p.y === grid ? 1 : p.x === 0 ? 2 : p.x === grid ? 3 : -1);
  /**
   * Height of the border at a point on it: on the simplified profile, not the raw one. An isoline
   * that ends on the border adds a vertex there on this tile only, and it must lie on the edge the
   * neighbour draws between its own border vertices.
   */
  const borderHeight = (p: Pt): number => {
    const e = edgeOf(p);
    return lineAt(simplified[e], (e < 2 ? p.x : p.y) / grid);
  };

  // Over budget → first simplify harder (looser tolerance), and only when even the loosest
  // tolerance does not fit, make the belts thicker and start the tolerance over. Thicker belts
  // cost far more accuracy than a looser tolerance, but every open isoline costs two border
  // vertices whatever the tolerance, so on rough terrain only fewer levels meet the budget.
  /** inscribed: the lattice's rise from point p towards q (only the sign matters) */
  const uphill = (opts.inscribed ?? true)
    ? (p: Pt, q: Pt): number => {
        const dx = q.x - p.x, dy = q.y - p.y;
        const len = Math.hypot(dx, dy) || 1;
        const h = (s: number) => latticeHeight(heights, grid, {
          x: Math.max(0, Math.min(grid, p.x + (dx / len) * s)),
          y: Math.max(0, Math.min(grid, p.y + (dy / len) * s)),
        });
        return h(0.05) - h(-0.05);
      }
    : undefined;
  let step = baseStep;
  const eps0 = opts.eps ?? EPS_START;
  let eps = eps0;
  let chains: Chain[] = [];
  let lines: Polyline[] = [];
  for (let attempt = 0; ; attempt++) {
    // the DEM's shoreline too: where the coastline cannot tell (loose ends) the DEM decides
    lines = beltLevels(minH, maxH, step).flatMap((l) => extractIsolines(heights, grid, l));
    chains = [];
    for (const line of lines) {
      if (tinyRing(line, eps)) continue;
      chains.push(makeChain(line, eps));
    }
    const kept = chains.reduce((s, c) => s + c.keep.reduce((t, v) => t + v, 0), 0);
    if (kept <= (opts.maxVerts ?? MAX_VERTS) || attempt >= 24) break;
    if (eps * 1.5 <= (opts.epsMax ?? EPS_MAX)) eps *= 1.5;
    else {
      step *= 1.5;
      eps = eps0;
    }
  }

  /** chains → vertices, fixed edges and the constrained triangulation (chains get untangled) */
  /** `colourHeight`: insert the colour boundaries too, their vertices at this height */
  /** `surfaceHeight`: insert the fixed lines and extra points too, their vertices at this height */
  const triangulate = (chains: Chain[], colourHeight?: (p: Pt) => number, surfaceHeight?: (p: Pt) => number) => {
    // vertices: border (profile points and isoline ends), then the kept isoline points
    const vx: number[] = [];
    const vy: number[] = [];
    const vh: number[] = [];
    const ids = new Map<number, number>();
    /** a point to 1/4096 cell as one number (exact below 2^53 for any tile's lattice) */
    const keyOf = (p: Pt) => (quantize(p.x) + 16777216) * 67108864 + quantize(p.y) + 16777216;
    const vid = (p: Pt, h: number): number => {
      const key = keyOf(p);
      let id = ids.get(key);
      if (id === undefined) {
        id = vx.length;
        ids.set(key, id);
        vx.push(p.x);
        vy.push(p.y);
        vh.push(h);
      }
      return id;
    };
    const onBorder: Pt[][] = [[], [], [], []];
    /** border vertices both neighbours have: the profile points, the corners, the extra points and fixed lines' ends there */
    const shared = new Set<number>();
    for (const { p, h } of borderPts) {
      shared.add(vid(p, h));
      onBorder[edgeOf(p)].push(p);
    }
    if (surfaceHeight) {
      const ends = [...fixedLines.flatMap((l) => [l[0], l[l.length - 1]]), ...extraPoints];
      for (const p of ends) {
        const e = edgeOf(p);
        if (e < 0) continue;
        shared.add(vid(p, borderHeight(p)));
        onBorder[e].push(p);
      }
    }
    for (const c of chains) {
      for (const p of [c.pts[0], c.pts[c.pts.length - 1]]) {
        const e = edgeOf(p);
        if (e < 0) continue;
        vid(p, c.level === COAST_LEVEL ? 0 : borderHeight(p));
        onBorder[e].push(p);
      }
    }
    // an aerodrome outline ends on the border at the pad's height (the neighbour does the same)
    for (const piece of allPadPieces) {
      for (const p of [piece[0], piece[piece.length - 1]]) {
        const e = edgeOf(p);
        if (e < 0) continue;
        vid(p, padHeightAt(p) ?? borderHeight(p));
        onBorder[e].push(p);
      }
    }
    // a colour boundary runs up to the border and ends in a vertex on it (on the border line, like
    // an isoline's end): stopped short of it, the strip in between was filled with fans from the
    // few border vertices, each sliver in the colour of whatever lay under it
    if (colourHeight) {
      for (const line of colourPicked) {
        for (const p of [line[0], line[line.length - 1]]) {
          const e = edgeOf(p);
          if (e < 0) continue;
          vid(p, borderHeight(p));
          onBorder[e].push(p);
        }
      }
    }
    const borderVerts = vx.length;
    // corners belong to two edges
    for (const p of [place(0, 0), place(0, 1), place(1, 0), place(1, 1)]) {
      const c = ids.get(keyOf(p));
      if (c !== undefined) shared.add(c);
      for (let e = 0; e < 4; e++) if (edgeOf(p) !== e && (e < 2 ? p.y === (e ? grid : 0) : p.x === (e === 3 ? grid : 0))) onBorder[e].push(p);
    }
    const borderSegs: Seg[] = [];
    const borderChains: Pt[][] = onBorder.map((l, e) => {
      const along = (p: Pt) => (e < 2 ? p.x : p.y);
      const sorted = l.sort((a, b) => along(a) - along(b)).filter((p, k, arr) => k === 0 || along(p) !== along(arr[k - 1]));
      for (let k = 1; k < sorted.length; k++) borderSegs.push({ a: sorted[k - 1], b: sorted[k], chain: -1, lo: 0, hi: 0 });
      return sorted;
    });

    untangle(chains, borderSegs);
    const moved = uphill ? inscribe(chains, borderSegs, uphill, eps, grid) : null;
    /** where kept point k of chain ci lies: moved uphill (inscribed) or on its raw line */
    const at = (ci: number, k: number): Pt => moved?.[ci]?.get(k) ?? chains[ci].pts[k];

    const constraints: Array<[number, number]> = [];
    /** constraint index → it is a piece of the coastline */
    const coast: boolean[] = [];
    for (const l of borderChains) for (let k = 1; k < l.length; k++) constraints.push([vid(l[k - 1], 0), vid(l[k], 0)]);
    for (const [ci, c] of chains.entries()) {
      let prev = -1;
      for (let k = 0; k < c.pts.length; k++) {
        if (!c.keep[k]) continue;
        const p = at(ci, k);
        const id = vid(p, c.level === COAST_LEVEL ? 0 : edgeOf(p) >= 0 ? borderHeight(p) : lineHeight(c.level));
        if (prev >= 0 && prev !== id) {
          if (c.level === COAST_LEVEL) coast[constraints.length] = true;
          constraints.push([prev, id]);
        }
        prev = id;
      }
    }

    // the OSM coastline: fixed edges at 0 m, split where it crosses an isoline; every piece of it
    // (not the halves of other edges it split) separates sea from land
    if (coastPieces.length) {
      const from = constraints.length;
      const halves = new Set<number>();
      insertColourLines(coastPieces, constraints, vx, vy, vh, vid, () => 0, { verts: 0, crossings: 0 }, (p) => edgeOf(p) >= 0,
        (ci, added) => { halves.add(added); if (coast[ci]) coast[added] = true; });
      for (let ci = from; ci < constraints.length; ci++) if (!halves.has(ci)) coast[ci] = true;
    }

    // aerodrome outlines: fixed edges, so no face reaches across one
    if (padPieces.length) {
      insertColourLines(padPieces, constraints, vx, vy, vh, vid, (p) => padHeightAt(p) ?? latticeHeight(heights, grid, p),
        { verts: 0, crossings: 0 }, (p) => edgeOf(p) >= 0, (ci, added) => { if (coast[ci]) coast[added] = true; });
    }
    // Exact rings can share vertices where clipping broke them into pieces. Retain those vertices
    // and split any intersecting fixed edge, including when a corner sits directly on that edge.
    if (polygonPieces.length) {
      insertFixedLines(polygonPieces, [], constraints, vx, vy, vh, vid, (p) => padHeightAt(p) ?? latticeHeight(heights, grid, p),
        (p) => edgeOf(p) >= 0, (ci, added) => { if (coast[ci]) coast[added] = true; });
    }

    // lattice nodes the belts missed by more than reliefTol, at the lattice's height
    if (reliefPts.length) {
      insertFixedLines([], reliefPts, constraints, vx, vy, vh, vid, (p) => latticeHeight(heights, grid, p), (p) => edgeOf(p) >= 0,
        (ci, added) => { if (coast[ci]) coast[added] = true; });
    }

    // colour boundaries: fixed edges too, with a vertex wherever they cross an isoline (at its
    // level) or another boundary
    if (colourHeight) insertColourLines(colourPicked, constraints, vx, vy, vh, vid, (p) => {
      // at sea level like the coastline: a boundary vertex in the sea must not lift a water face
      const h = colourHeight(p);
      return h < COAST_LEVEL ? 0 : h;
    }, stats, (p) => edgeOf(p) >= 0, (ci, added) => { if (coast[ci]) coast[added] = true; });
    // the fixed lines and the extra points (the road beds) on the relief built so far
    if (surfaceHeight) {
      insertFixedLines(fixedLines, extraPoints, constraints, vx, vy, vh, vid, surfaceHeight, (p) => edgeOf(p) >= 0,
        (ci, added) => { if (coast[ci]) coast[added] = true; });
    }
    const coastEdges = new Set<number>();
    constraints.forEach(([u, v], ci) => { if (coast[ci]) coastEdges.add(edgeKey(u, v)); });
    // everything on or inside an aerodrome outline lies on its plane: the faces there are all
    // bounded by the outline, so none of them bends
    if (pads.length) {
      for (let k = 0; k < vx.length; k++) {
        const h = padHeightAt({ x: vx[k], y: vy[k] });
        if (h !== undefined) vh[k] = h;
      }
    }

    // a triangle is flat when all three corners sit at one height (one isoline): it lies on a belt
    // boundary instead of spanning the belt. Flip free edges while that strictly reduces flat ones.
    const flat = (a: number, b: number, c: number) => vh[a] === vh[b] && vh[b] === vh[c];
    const flats = (a: number, b: number, c: number, d: number) => (flat(a, b, c) ? 1 : 0) + (flat(a, b, d) ? 1 : 0);
    // a triangle reaching over a whole belt: a simplified belt line can cut a corner past two
    // refinement lines of the belts either side of it, leaving them face to face (on rough relief
    // whose belts the budget thickened); flipped away first
    const over = (a: number, b: number, c: number) => {
      const lo = Math.min(vh[a], vh[b], vh[c]) / step, hi = Math.max(vh[a], vh[b], vh[c]) / step;
      return hi - Math.floor(lo + 1e-9) > 1 + 1e-9 ? 1 : 0;
    };
    const overs = (a: number, b: number, c: number, d: number) => over(a, b, c) + over(a, b, d);
    // with colour labels: fewer flat triangles first, then fewer off-colour pixels (lexicographic)
    const cc = opts.colour ? colourCost(opts.colour, vx, vy, vh, heights, grid, opts.colour.maxDh ?? step * REFINE_TOL) : null;
    let colourFlips = 0;
    const { tris, missing } = constrainedDelaunay(
      vx.map((x, k) => ({ x, y: vy[k] })),
      constraints,
      (u, v, p, q) => {
        const o = overs(u, v, p, q), on = overs(p, q, u, v);
        if (o !== on) return on < o;
        const now = flats(u, v, p, q), next = flats(p, q, u, v);
        if (next !== now || !cc) return next < now;
        if (!cc.better(u, v, p, q)) return false;
        colourFlips++;
        return true;
      },
    );
    lastColourFlips = colourFlips;
    return { vx, vy, vh, tris, constraints, missing, borderVerts, coastEdges, shared };
  };

  let lastColourFlips = 0;
  const stats = { verts: 0, crossings: 0 };
  let fixedLines = (opts.fixedLines ?? []).filter((l) => l.length >= 2);
  /** lattice nodes added as vertices (TinOptions.reliefTol) */
  const reliefPts: Pt[] = [];
  let extraPoints = opts.extraPoints ?? [];
  /**
   * the final heights (TinOptions.reshape), and the border kept to what both neighbours draw. The
   * sea's vertices (of a face of `sea`) keep their 0 m; a shore line's vertex between two faces of
   * land is reshaped like any (a road over the DEM's shoreline along a river's mouth kept its
   * vertices on it at 0 m, 3 m under the road, 14/9517/6398), but on the border, where the
   * neighbour keeps it too
   */
  const reshapeHeights = (r: { vx: number[]; vy: number[]; vh: number[]; tris: Tri[]; coastEdges: Set<number>; shared: Set<number> }, reshape: SurfacePlan['reshape'], sea: Uint8Array) => {
    const { vx, vy, vh } = r;
    const fixed = new Uint8Array(vx.length);
    const onBorder = (k: number) => vx[k] === 0 || vx[k] === grid || vy[k] === 0 || vy[k] === grid;
    for (const key of r.coastEdges) {
      for (const k of [Math.floor(key / 1048576), key % 1048576]) if (onBorder(k)) fixed[k] = 1;
    }
    for (const [ti, t] of r.tris.entries()) {
      if (sea[ti]) fixed[t.a] = fixed[t.b] = fixed[t.c] = 1;
    }
    for (let k = 0; k < vx.length; k++) {
      if (fixed[k] || (vh[k] <= 0 && onBorder(k))) {
        fixed[k] = 1;
        continue;
      }
      const pad = padAt({ x: vx[k], y: vy[k] })?.pad;
      if (pad) {
        if (pad.profile && plan) vh[k] = reshape(vx[k], vy[k], vh[k], k);
        fixed[k] = 1;
        continue;
      }
      vh[k] = reshape(vx[k], vy[k], vh[k]);
    }
    // the border: between the shared vertices, straight
    const byEdge: number[][] = [[], [], [], []];
    for (let k = 0; k < vx.length; k++) {
      const on = [vy[k] === 0, vy[k] === grid, vx[k] === 0, vx[k] === grid];
      for (let e = 0; e < 4; e++) if (on[e]) byEdge[e].push(k);
    }
    byEdge.forEach((list, e) => {
      const along = (k: number) => (e < 2 ? vx[k] : vy[k]);
      list.sort((a, b) => along(a) - along(b));
      const sh = list.filter((k) => r.shared.has(k));
      if (sh.length < 2) return;
      let j = 0;
      for (const k of list) {
        if (r.shared.has(k) || fixed[k]) continue;
        while (j + 2 < sh.length && along(sh[j + 1]) <= along(k)) j++;
        const a = sh[j], b = sh[j + 1], f = along(b) > along(a) ? (along(k) - along(a)) / (along(b) - along(a)) : 0;
        vh[k] = vh[a] + (vh[b] - vh[a]) * Math.max(0, Math.min(1, f));
      }
    });
  };
  // colour boundaries up to the vertex cap, longest first
  const colourPicked: Pt[][] = [];
  {
    let budget = opts.colourLines?.maxVerts ?? MAX_COLOUR_VERTS;
    for (const l of opts.colourLines?.lines ?? []) {
      const n = l.closed ? l.pts.length - 1 : l.pts.length;
      if (n > budget) continue;
      budget -= n;
      colourPicked.push(l.pts);
    }
  }
  let res = triangulate(chains);
  const baseVerts = res.vx.length;

  // Refinement. A belt may be far wider than its relief needs: a coastal plain at 5–20 m between
  // the coastline and the 120 m isoline kilometres inland, a valley floor under its lowest level,
  // a summit above its top ring. Linear interpolation across it misses the shape. Where a lattice
  // node is off by more than a quarter step, add one more isoline through it: the component of
  // the level nearest the node, at the node's height rounded to step/8. Every vertex still sits
  // on an equal-height line; only the belts there get thinner. Deterministic (worst node first,
  // ties by index), a few nodes per round so the triangulation is rebuilt only a few times.
  const tol = Math.min(step * REFINE_TOL, REFINE_TOL_M);
  const quantum = step / 8;
  const tried = new Set<number>();
  let added = 0;
  for (let round = 0; round < REFINE_ROUNDS && added < MAX_REFINE_VERTS; round++) {
    const err = latticeError(res, heights, grid);
    const worst: number[] = [];
    for (let k = 0; k < err.length; k++) if (Math.abs(err[k]) > tol && !tried.has(k)) worst.push(k);
    worst.sort((p, q) => Math.abs(err[q]) - Math.abs(err[p]) || p - q);
    const picked: number[] = [];
    for (const k of worst) {
      const ki = k % side, kj = Math.floor(k / side);
      if (picked.some((m) => Math.hypot((m % side) - ki, Math.floor(m / side) - kj) < REFINE_SPACING)) continue;
      picked.push(k);
      if (picked.length === REFINE_PER_ROUND) break;
    }
    let grew = false;
    for (const k of picked) {
      tried.add(k);
      const level = Math.max(quantum, Math.round(heights[k] / quantum) * quantum);
      // same noise filter as the base levels: anything nested in a dropped ring is smaller still,
      // so a refinement line never appears inside a belt boundary that was left out
      const candidates = extractIsolines(heights, grid, level).filter((l) => !tinyRing(l, eps));
      const line = nearestNewLine(candidates, chains, k % side, Math.floor(k / side));
      if (!line) continue;
      const c = makeChain(line, eps);
      chains.push(c);
      lines.push(line);
      grew = true;
    }
    if (!grew) break;
    res = triangulate(chains);
    // the cost is every vertex this added: the new lines and the points untangling put back
    added = res.vx.length - baseVerts;
  }

  // The detailed tiles' relief to reliefTol: the nodes the belts miss by more, as vertices at their
  // own height, a few rounds (each changes the faces round it). None in the sea: a node the DEM
  // blurs past the coastline (5 m and more on its sea side, so left as land) lies in a region of
  // sea by its area, and at its own height it tilted the water faces round it (14/9516/6398)
  if (opts.reliefTol !== undefined) {
    const inRelief = new Set<number>();
    for (let round = 0; round < RELIEF_ROUNDS && reliefPts.length < MAX_RELIEF_POINTS; round++) {
      const err = latticeError(res, heights, grid, seaFaces(res.vx, res.vy, res.tris, res.coastEdges, heights, grid, seaAt));
      const worst: number[] = [];
      for (let j = 1; j < grid; j++) for (let i = 1; i < grid; i++) {
        const k = j * side + i;
        if (Math.abs(err[k]) > opts.reliefTol && !inRelief.has(k)) worst.push(k);
      }
      if (!worst.length) break;
      worst.sort((p, q) => Math.abs(err[q]) - Math.abs(err[p]) || p - q);
      for (const k of worst.slice(0, MAX_RELIEF_POINTS - reliefPts.length)) {
        inRelief.add(k);
        reliefPts.push({ x: k % side, y: Math.floor(k / side) });
      }
      res = triangulate(chains);
    }
  }

  // Colour boundaries last, and on the relief surface built so far: they cut it into faces of
  // one colour without reshaping it. Their vertices used to take the lattice height instead, which
  // made every one of them a sample of relief finer than the belts carry — bumps inside a tile,
  // and next to the border a strip tilted against the coarser border line (a ridge or a groove
  // along every seam). A tile of one belt stays two flat triangles however it is coloured.
  // The fixed lines and extra points (road beds) the same way: on the relief built so far. With
  // a surface plan (TinOptions.surface) they come from it, chosen against the vertex count.
  let reshape = opts.reshape;
  const plan = opts.surface?.({ shelf, vx: res.vx, vy: res.vy, constraints: res.constraints });
  if (plan) {
    extraPoints = plan.extraPoints;
    reshape = plan.reshape;
  } else if (shelf.length) extraPoints = [...extraPoints, ...shelf];
  let planned = plan ? plan.next() : undefined;
  if (planned) fixedLines = planned.filter((l) => l.length >= 2);
  const surfacePass = fixedLines.length > 0 || extraPoints.length > 0;
  if (colourPicked.length || surfacePass) {
    const locate = latticeLocator(res, grid);
    const relief = res.vh;
    const tris = res.tris;
    const onRelief = (p: Pt) => {
      const r = locate(p.x, p.y);
      if (!r) return latticeHeight(heights, grid, p);
      const t = tris[r.tri];
      return relief[t.a] * r.w[0] + relief[t.b] * r.w[1] + relief[t.c] * r.w[2];
    };
    for (;;) {
      const built = triangulate(chains, colourPicked.length ? onRelief : undefined, surfacePass ? onRelief : undefined);
      planned = plan?.next(built.vx.length);
      if (!planned) {
        res = built;
        break;
      }
      fixedLines = planned.filter((l) => l.length >= 2);
    }
  }
  // sea or land by the faces and the lattice, not by the heights: the same before the reshape as after
  const sea = seaFaces(res.vx, res.vy, res.tris, res.coastEdges, heights, grid, seaAt);
  const { vx, vy, vh, tris, constraints, missing, borderVerts } = res;
  const flows = new Map(pads.flatMap(p => p.flowAxes ? [[p, channelFlow(p.flowAxes, toLattice)] as const] : []));
  let riverRamps: Uint32Array | undefined;
  const standingWater = pads.some((pad) => pad.water) ? Uint8Array.from(tris, ({ a, b, c }, i) => {
    const x = (vx[a] + vx[b] + vx[c]) / 3, y = (vy[a] + vy[b] + vy[c]) / 3;
    const pad = padAt({ x, y }, 0)?.pad;
    if (!pad?.water) return 0;
    const flow = flows.get(pad);
    if (flow) (riverRamps ??= new Uint32Array(tris.length))[i] = flow(x, y);
    return 1;
  }) : undefined;
  if (standingWater) for (let i = 0; i < sea.length; i++) if (standingWater[i]) sea[i] = 0;
  if (reshape) reshapeHeights(res, reshape, sea);

  // the sea is water at 0 m: a vertex inside it (a node a region's vote turned sea once it was in,
  // a road's edge past the coastline) is put down to it. Its faces were tilted water, and the
  // ground round it is not: every vertex a land face shares with the sea is on the coastline, at
  // 0 m already. The border's stay, as the neighbour draws them.
  const pinnedSea = opts.coast && coarseLines.some(Boolean) ? new Uint8Array(vx.length) : undefined;
  for (const [ti, t] of tris.entries()) {
    if (!sea[ti]) continue;
    if (pinnedSea) pinnedSea[t.a] = pinnedSea[t.b] = pinnedSea[t.c] = 1;
    for (const k of [t.a, t.b, t.c]) {
      if (vh[k] <= 0 || vx[k] === 0 || vx[k] === grid || vy[k] === 0 || vy[k] === grid) continue;
      // A channel's last station may stop short of its mouth. Where its
      // outline meets mapped sea, only the shared vertices descend to zero.
      const pad = standingWater && padAt({ x: vx[k], y: vy[k] })?.pad;
      if (!pad?.water || (pad.profile && coastPieces.length)) vh[k] = 0;
    }
  }
  if (opts.debug) {
    Object.assign(opts.debug, {
      step, eps, raw: lines, constraints, missing, borderVerts, refined: added, colourFlips: lastColourFlips,
      colourVerts: stats.verts, colourCrossings: stats.crossings,
      ...(uphill ? { inscribedMoved: inscribedStats.moved, inscribedReverted: inscribedStats.reverted } : {}),
    });
  }
  const result = { grid, vx, vy, vh, tris, sea, ...(standingWater && { standingWater, riverRamps }) };
  if (!coarseLines.some((l) => l)) return result;
  const dh = vx.map(() => 0), edges = vx.map(() => 0);
  for (let k = 0; k < vx.length; k++) {
    // The parent's DEM can miss the mapped shore by metres. Keep the sea
    // and pads level and let the skirts close the seam with the coarser tile.
    if (pinnedSea?.[k] || padAt({ x: vx[k], y: vy[k] }) !== undefined) continue;
    const on = [vy[k] === 0, vy[k] === grid, vx[k] === 0, vx[k] === grid];
    for (let e = 0; e < 4; e++) {
      const line = coarseLines[e];
      if (!line || !on[e]) continue;
      edges[k] |= 1 << e;
      dh[k] = Math.max(0, lineAt(line, (e < 2 ? vx[k] : vy[k]) / grid)) - Math.max(0, vh[k]);
    }
  }
  return { ...result, coarse: { dh, edges } };
}

/** an undirected edge as one number (vertex ids stay far below 2^20) */
const edgeKey = (u: number, v: number): number => (u < v ? u * 1048576 + v : v * 1048576 + u);

/**
 * Sea or land per face. The coastline is a fixed edge, so no face crosses it: faces joined by
 * any other edge lie on one side of it. Each such region is sea when most of its area (face
 * centroids on the lattice, weighted by face area) is below COAST_LEVEL. Vertex heights cannot
 * decide it: coastline vertices are at 0 m, and an island lower than the first belt level has no
 * other vertex — all-zero corners made it sea.
 */
export function seaFaces(
  vx: number[], vy: number[], tris: Tri[], coastEdges: Set<number>, heights: Float32Array, grid: number,
  /** the OSM coastline's verdict for a point (TinOptions.coast); the DEM decides without it */
  seaAt?: (p: Pt) => boolean,
): Uint8Array {
  // the faces across each edge (none crossed where it is a coastline edge); with no coastline the
  // TIN is one region
  const across = new Int32Array(tris.length * 3).fill(-1);
  if (coastEdges.size) {
    const byEdge = new Map<number, number>();
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      for (let e = 0; e < 3; e++) {
        const u = e === 0 ? t.a : e === 1 ? t.b : t.c, v = e === 0 ? t.b : e === 1 ? t.c : t.a;
        const k = edgeKey(u, v);
        if (coastEdges.has(k)) continue;
        const o = byEdge.get(k);
        if (o === undefined) byEdge.set(k, i * 3 + e);
        else {
          across[i * 3 + e] = Math.floor(o / 3);
          across[o] = i;
        }
      }
    }
  }
  const region = new Int32Array(tris.length).fill(-1);
  const sea = new Uint8Array(tris.length);
  for (let start = 0; start < tris.length; start++) {
    if (region[start] >= 0) continue;
    let members: number[];
    if (!coastEdges.size) {
      members = tris.map((_, i) => i);
      region.fill(start);
    } else {
      members = [start];
      region[start] = start;
      for (let q = 0; q < members.length; q++) {
        const f = members[q];
        for (let e = 0; e < 3; e++) {
          const n = across[f * 3 + e];
          if (n >= 0 && region[n] < 0) {
            region[n] = start;
            members.push(n);
          }
        }
      }
    }
    // the vote, by area: the largest faces first, stopped once the rest cannot turn it (the same
    // verdict as asking every face; the many small ones by the roads mostly go unasked)
    const area = members.map((m) => {
      const t = tris[m];
      return Math.abs((vx[t.b] - vx[t.a]) * (vy[t.c] - vy[t.a]) - (vx[t.c] - vx[t.a]) * (vy[t.b] - vy[t.a])) / 2;
    });
    const order = members.map((_, k) => k).sort((p, q) => area[q] - area[p] || p - q);
    let vote = 0, rest = area.reduce((a, b) => a + b, 0);
    for (const k of order) {
      if (Math.abs(vote) > rest) break;
      const t = tris[members[k]];
      const c = { x: (vx[t.a] + vx[t.b] + vx[t.c]) / 3, y: (vy[t.a] + vy[t.b] + vy[t.c]) / 3 };
      vote += (seaAt ? seaAt(c) : latticeHeight(heights, grid, c) < COAST_LEVEL) ? area[k] : -area[k];
      rest -= area[k];
    }
    if (vote > 0) for (const m of members) sea[m] = 1;
  }
  return sea;
}

/** a face of the TIN is sea (water at 0 m), by its region when labelled, else by its corners */
export function isSeaFace(tin: Pick<TerrainTin, 'vh' | 'tris' | 'sea'>, ti: number): boolean {
  if (tin.sea) return tin.sea[ti] === 1;
  const t = tin.tris[ti];
  return tin.vh[t.a] <= 0 && tin.vh[t.b] <= 0 && tin.vh[t.c] <= 0;
}

/**
 * Height of the rendered surface (same triangles as the mesh, water clamped to
 * 0 m like the mesh) at a lon/lat inside `tile`; clamps to the tile outside it.
 */
export function tinSampler(tin: TerrainTin, tile: Tile): HeightSampler {
  const locate = tinLocator(tin, tile);
  const h = tin.vh.map((v) => Math.max(v, 0));
  return (lon, lat) => {
    const r = locate(lon, lat);
    if (!r) return 0;
    const t = tin.tris[r.tri];
    return h[t.a] * r.w[0] + h[t.b] * r.w[1] + h[t.c] * r.w[2];
  };
}

/** raw height (not clamped to sea level) of the TIN at a lattice point, clamped into the tile */
export function tinLatticeSampler(tin: TerrainTin): (x: number, y: number) => number {
  const locate = latticeLocator(tin, tin.grid);
  return (x, y) => {
    const r = locate(x, y);
    if (!r) return 0;
    const t = tin.tris[r.tri];
    return tin.vh[t.a] * r.w[0] + tin.vh[t.b] * r.w[1] + tin.vh[t.c] * r.w[2];
  };
}

/** the triangle under a point in lattice coordinates (clamped into the tile) and its barycentric weights */
export function latticeLocator(
  tin: { vx: number[]; vy: number[]; tris: Tri[] },
  grid: number,
): (x: number, y: number) => { tri: number; w: [number, number, number] } | null {
  const { vx, vy, tris } = tin;
  const buckets: number[][] = Array.from({ length: grid * grid }, () => []);
  tris.forEach((t, ti) => {
    const xs = [vx[t.a], vx[t.b], vx[t.c]], ys = [vy[t.a], vy[t.b], vy[t.c]];
    const i0 = Math.max(0, Math.min(grid - 1, Math.floor(Math.min(...xs))));
    const i1 = Math.max(0, Math.min(grid - 1, Math.floor(Math.max(...xs))));
    const j0 = Math.max(0, Math.min(grid - 1, Math.floor(Math.min(...ys))));
    const j1 = Math.max(0, Math.min(grid - 1, Math.floor(Math.max(...ys))));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) buckets[j * grid + i].push(ti);
  });

  return (x, y) => {
    const fx = Math.max(0, Math.min(grid, x));
    const fy = Math.max(0, Math.min(grid, y));
    const cell = Math.min(grid - 1, Math.floor(fy)) * grid + Math.min(grid - 1, Math.floor(fx));
    let best = -1;
    let bestMin = -Infinity;
    let bw: [number, number, number] = [0, 0, 0];
    for (const ti of buckets[cell]) {
      const t = tris[ti];
      const ax = vx[t.a], ay = vy[t.a];
      const d = (vx[t.b] - ax) * (vy[t.c] - ay) - (vx[t.c] - ax) * (vy[t.b] - ay);
      if (d === 0) continue;
      const w1 = ((fx - ax) * (vy[t.c] - ay) - (vx[t.c] - ax) * (fy - ay)) / d;
      const w2 = ((vx[t.b] - ax) * (fy - ay) - (fx - ax) * (vy[t.b] - ay)) / d;
      const w0 = 1 - w1 - w2;
      const m = Math.min(w0, w1, w2);
      if (m > bestMin) {
        bestMin = m;
        best = ti;
        bw = [w0, w1, w2];
        if (m >= -1e-9) break;
      }
    }
    return best < 0 ? null : { tri: best, w: bw };
  };
}

/** the TIN triangle under a lon/lat (clamped into the tile) and its barycentric weights */
export function tinLocator(tin: TerrainTin, tile: Tile): (lon: number, lat: number) => { tri: number; w: [number, number, number] } | null {
  const locate = latticeLocator(tin, tin.grid);
  const n = 2 ** tile.z;
  return (lon, lat) => {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const sinLat = Math.sin((clamped * Math.PI) / 180);
    const merc = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
    return locate((((lon + 180) / 360) * n - tile.x) * tin.grid, (merc * n - tile.y) * tin.grid);
  };
}
