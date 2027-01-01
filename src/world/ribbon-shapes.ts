/**
 * The shapes of the ribbons ways are drawn as, in the tile's lattice: a centre line widened to each
 * side with mitred bends, round caps and joint discs (ribbonGeom); where roads meet, how a ribbon
 * ends, shifts onto a fork and stops its paint (lineNetwork); and the vertex attributes of a painted
 * road and a railway track (painted, trackSegs). Pure geometry: no terrain, no mesh.
 */
import { isHardSurface } from './surface-materials';
import { ROAD_SURFACE_UV, MAT, PAYLOAD_MASK, APRON_ROAD_PAINT, FORK_TAPER_M, ROAD_FORK_WIDTH, ROAD_FORK_MARK, ROAD_SHARED_CUT, ROAD_FORK_FROM_RIGHT, ROAD_EDGE, ROAD_MARK, ROAD_MARK_END_M, ROAD_TAPER_M, ROAD_U_BASE, TIMBER_DECK_UV, TRACK_EDGE } from '../engine/palette';
import { forwardLaneCount, taggedTurns, TURN } from './road-signs';
import type { LonLat, OsmLine } from './osm-types';
import { classifyLine, isBridge, isOnewayRoad, isTunnel, LINK_RANK, roadLayer, roadPriority, roadRank } from './way-styles';

export type P2 = [number, number];
/**
 * How a ribbon ends: start/end a lattice vector from its end point towards the way that continues it
 * (the joint mitred), and whether it gets a round cap there
 */
export interface RibbonEnds { start?: P2; end?: P2; capStart: boolean; capEnd: boolean }
export const ROUND_ENDS: RibbonEnds = { capStart: true, capEnd: true };
/** cosine of half the turn: sharper than a right angle a ribbon's bend is rounded, not mitred */
const SHARP_TURN_COS = Math.SQRT1_2;
/** a vertex's WINDOW_ATTR_FLOATS (WORLD_VS aWinUV, aWinEdge) from its position */
export type VertexAttr = (p: { x: number; z: number }) => [number, number, number, number, number];
/** points of a round cap around an end of a ribbon (lattice units); 12 sides */
const CAP_SIDES = 12;
/** a cap rounded to a tolerance has at least this many sides */
const MIN_CAP_SIDES = 6;

/**
 * The sides of a cap `half` metres round: CAP_SIDES, or with a tolerance (metres) as few as keep
 * its chords within it of the circle (at least MIN_CAP_SIDES, never more than CAP_SIDES)
 */
export function capSides(half: number, tol?: number): number {
  if (tol === undefined) return CAP_SIDES;
  if (tol >= half) return MIN_CAP_SIDES;
  return Math.max(MIN_CAP_SIDES, Math.min(CAP_SIDES, Math.ceil(Math.PI / Math.acos(1 - tol / half) - 1e-9)));
}
/** a fork branch's direction is taken over its first this many metres */
const FORK_PROBE_M = 15;
/** a fork's branches leave within this of the trunk's line (cosine; 60°): one turning off more makes a junction */
const FORK_MAX_COS = Math.cos((60 * Math.PI) / 180);
/** a branch squeezed below this at a ground-level fork needs a junction surface instead */
const FORK_MIN_BRANCH_M = 2.75;
/**
 * A fork's trunk too short to widen from the narrower way continuing it at its other end with its
 * sides splaying at most 1 in this (metres along per metre out) keeps that way's width all along: the
 * widening is the branches' (a few metres of `lanes=4` between a two-lane road and a refuge)
 */
const TRUNK_SPLAY = 4;

/** a ribbon's shape in the lattice */
export interface RibbonGeom {
  /** its triangles, in threes: two a segment of the centre line, then the caps' and joint discs' fans */
  tris: P2[];
  /** the segment of the centre line each triangle belongs to (a cap: the first or last; a joint disc: its vertex's) */
  triSeg: number[];
  /**
   * its edge as polylines: the left and right sides, the arcs of the round caps and joint discs
   * beyond the body, a straight end where it has no cap; no inner edge. The edge of the ribbon as
   * one sheet: where it overlaps itself (a hairpin) the pieces cross.
   */
  outline: P2[][];
  /** across it at each inner vertex of the centre line: the end of the segment before, and the start of the one after where it differs */
  cuts: P2[][];
  /** the vertex of the centre line each cut is at */
  cutAt: number[];
}

const dot = (a: P2, b: P2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: P2, b: P2): number => a[0] * b[1] - a[1] * b[0];
const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const same = (a: P2, b: P2): boolean => a[0] === b[0] && a[1] === b[1];

/** the k-th corner of the cap polygon of n sides round e, as its triangles have it */
const capCorner = (e: P2, r: number, k: number, n: number): P2 => {
  const a = (k / n) * 2 * Math.PI;
  return [e[0] + Math.cos(a) * r, e[1] + Math.sin(a) * r];
};

/** where the ray from e (inside the cap polygon of n sides) towards p leaves the polygon */
const capExit = (e: P2, r: number, p: P2, n: number): P2 => {
  const d = sub(p, e);
  for (let k = 0; k < n; k++) {
    const a = capCorner(e, r, k, n), w = sub(capCorner(e, r, (k + 1) % n, n), a);
    const den = cross(d, w);
    if (Math.abs(den) < 1e-300) continue;
    const s = cross(sub(a, e), w) / den, t = cross(sub(a, e), d) / den;
    if (s > 0 && t >= -1e-12 && t <= 1 + 1e-12) return [e[0] + d[0] * s, e[1] + d[1] * s];
  }
  return p;
};

/**
 * The edge of the cap polygon of n sides round e where the body does not cover it: the part where
 * (p − e)·h1 > 0 and (p − e)·h2 > 0, from `from` (on the line (p − e)·h1 = 0) to `to` (on (p − e)·h2 = 0),
 * through the crossings of those lines with the polygon and its corners between them
 */
const capArc = (e: P2, r: number, from: P2, to: P2, h1: P2, h2: P2, n: number): P2[] => {
  const eps = 1e-9 * r;
  const f = sub(from, e), sense = Math.sign(cross(f, [h1[0] + h2[0], h1[1] + h2[1]])) || 1;
  const turn = (p: P2): number => {
    const v = sub(p, e), a = Math.atan2(cross(f, v), dot(f, v)) * sense;
    return a < 0 ? a + 2 * Math.PI : a;
  };
  const corners: P2[] = [];
  for (let k = 0; k < n; k++) {
    const v = capCorner(e, r, k, n);
    if (dot(sub(v, e), h1) > eps && dot(sub(v, e), h2) > eps) corners.push(v);
  }
  corners.sort((a, b) => turn(a) - turn(b));
  const pts = [from, capExit(e, r, from, n), ...corners, capExit(e, r, to, n), to];
  // the crossings fall on the end points or the corners where those lie on the polygon
  const near = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= eps;
  const out: P2[] = [from];
  for (let k = 1; k < pts.length - 1; k++) if (!near(pts[k], out[out.length - 1]) && !near(pts[k], to)) out.push(pts[k]);
  out.push(to);
  return out;
};

/** where segments a0–a1 and b0–b1 cross, or undefined */
const crossing = (a0: P2, a1: P2, b0: P2, b1: P2): P2 | undefined => {
  const da = sub(a1, a0), db = sub(b1, b0), den = cross(da, db);
  if (Math.abs(den) < 1e-300) return undefined;
  const t = cross(sub(b0, a0), db) / den, u = cross(sub(b0, a0), da) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a0[0] + da[0] * t, a0[1] + da[1] * t] : undefined;
};

/**
 * A ribbon `half` metres wide each side of the lattice polyline `c` (a half width per vertex, or
 * one for all). Inside a way the sides are mitred, so a bend keeps the full width; a turn sharper
 * than SHARP_TURN_COS is not mitred (a spike): each segment keeps its full width up to the vertex,
 * and a disc round it fills the outer wedge. Each end is capped round, mitred onto the way that
 * continues it, or square (`ends`): OSM splits roads and rivers into ways that meet at an angle, and
 * square ends left a wedge open outside every such bend. The caps and discs have CAP_SIDES sides, or
 * with `capTol` (metres) as few as keep them within it of the circle (capSides).
 */
export function ribbonGeom(c: P2[], half: number | number[], ends: RibbonEnds, latticePerMetre: number, capTol?: number): RibbonGeom {
  const halfAt = (i: number) => (typeof half === 'number' ? half : half[i]);
  // each vertex's edge points as the end of the segment before it (in) and the start of the one
  // after it (out): the same mitred point at a bend, the two segments' own at a sharp turn
  const inL: P2[] = [], inR: P2[] = [], outL: P2[] = [], outR: P2[] = [];
  const joints: number[] = [];
  // a way continued by another: a point of it past each joint, so the joint is mitred like a bend
  const before: P2 | undefined = ends.start ? [c[0][0] + ends.start[0], c[0][1] + ends.start[1]] : undefined;
  const after: P2 | undefined = ends.end ? [c[c.length - 1][0] + ends.end[0], c[c.length - 1][1] + ends.end[1]] : undefined;
  for (let i = 0; i < c.length; i++) {
    const r = halfAt(i) * latticePerMetre;
    const prev = i === 0 && before ? before : c[Math.max(0, i - 1)];
    const next = i === c.length - 1 && after ? after : c[Math.min(c.length - 1, i + 1)];
    // the direction at the vertex: the bisector of the two segments' directions (the chord from
    // prev to next leans towards the longer one, and the mitre with it: a leg tapered to the corner)
    const unit = (ax: number, ay: number): P2 => { const l = Math.hypot(ax, ay); return l > 1e-12 ? [ax / l, ay / l] : [0, 0]; };
    const uIn = unit(c[i][0] - prev[0], c[i][1] - prev[1]), uOut = unit(next[0] - c[i][0], next[1] - c[i][1]);
    let [dx, dy] = unit(uIn[0] + uOut[0], uIn[1] + uOut[1]);
    if (dx === 0 && dy === 0) [dx, dy] = uIn[0] || uIn[1] ? uIn : uOut;
    // mitre: the offset along the mean normal that keeps both segments `r` wide; a sharp turn keeps
    // each segment's own ends
    const at = (sx: number, sy: number, m: number): [P2, P2] => [[c[i][0] - sy * m, c[i][1] + sx * m], [c[i][0] + sy * m, c[i][1] - sx * m]];
    let pIn = at(dx, dy, r), pOut = pIn;
    if ((i > 0 || before) && (i < c.length - 1 || after)) {
      const ix = c[i][0] - prev[0], iy = c[i][1] - prev[1], il = Math.hypot(ix, iy) || 1;
      const cos = (ix / il) * dx + (iy / il) * dy;
      if (cos >= SHARP_TURN_COS) pIn = pOut = at(dx, dy, r / cos);
      else {
        const ox = next[0] - c[i][0], oy = next[1] - c[i][1], ol = Math.hypot(ox, oy) || 1;
        pIn = at(ix / il, iy / il, r);
        pOut = at(ox / ol, oy / ol, r);
        joints.push(i);
      }
    }
    inL.push(pIn[0]); inR.push(pIn[1]); outL.push(pOut[0]); outR.push(pOut[1]);
  }

  /** an end: the arc beyond the body where it is round, else straight across; h away from the body */
  const endArc = (i: number, l: P2, r: P2, inward: P2): P2[] => {
    if (!(i === 0 ? ends.capStart : ends.capEnd) && !joints.includes(i)) return [l, r];
    const v = sub(r, l), len = Math.hypot(v[0], v[1]) || 1;
    let h: P2 = [-v[1] / len, v[0] / len];
    if (dot(h, inward) > 0) h = [-h[0], -h[1]];
    return capArc(c[i], halfAt(i) * latticePerMetre, l, r, h, h, capSides(halfAt(i), capTol));
  };

  const tris: P2[] = [], triSeg: number[] = [];
  for (let i = 0; i < c.length - 1; i++) {
    tris.push(outL[i], outR[i], inL[i + 1]); triSeg.push(i);
    tris.push(outR[i], inR[i + 1], inL[i + 1]); triSeg.push(i);
  }
  const lastSeg = Math.max(0, c.length - 2);
  const caps: [boolean, P2, number, number][] = [
    [ends.capStart, c[0], 0, halfAt(0)], [ends.capEnd, c[c.length - 1], lastSeg, halfAt(c.length - 1)],
    ...joints.map((i): [boolean, P2, number, number] => [true, c[i], Math.min(i, lastSeg), halfAt(i)]),
  ];
  for (const [ci, [cap, e, seg, h]] of caps.entries()) {
    if (!cap) continue;
    if (capTol !== undefined && ci < 2) {
      // a cover's end (its triangles are what it holds): the cap's half beyond the end only, fanned
      // over its outline's arc; a whole disc reached past the other end of a stretch shorter than it
      const arc = ci === 0 ? endArc(0, outL[0], outR[0], sub(c[1], c[0])) : endArc(c.length - 1, inL[c.length - 1], inR[c.length - 1], sub(c[c.length - 2], c[c.length - 1]));
      for (let k = 1; k < arc.length; k++) {
        if (Math.abs(cross(sub(arc[k - 1], e), sub(arc[k], e))) < 1e-18) continue;
        tris.push(e, arc[k - 1], arc[k]);
        triSeg.push(seg);
      }
      continue;
    }
    const r = h * latticePerMetre, n = capSides(h, capTol);
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * 2 * Math.PI, a1 = ((k + 1) / n) * 2 * Math.PI;
      tris.push(e, [e[0] + Math.cos(a0) * r, e[1] + Math.sin(a0) * r], [e[0] + Math.cos(a1) * r, e[1] + Math.sin(a1) * r]);
      triSeg.push(seg);
    }
  }

  // the edge: each side along its segments, round the outer wedge of a sharp turn on the disc's
  // arc, through the crossing of the two segments' sides on the inner one
  const n = c.length;
  const dirOf = (i: number): P2 => { const v = sub(c[i + 1], c[i]), l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
  const outline: P2[][] = [];
  for (const [ins, outs, left] of [[inL, outL, true], [inR, outR, false]] as const) {
    let line: P2[] = [outs[0]];
    for (let j = 1; j < n; j++) {
      line.push(ins[j]);
      if (j === n - 1 || !joints.includes(j)) continue;
      // the left side is the outer one where the centre line turns right (towards the right side)
      const dIn = dirOf(j - 1), dOut = dirOf(j);
      if ((cross(dIn, dOut) < 0) === left || cross(dIn, dOut) === 0) {
        line.push(...capArc(c[j], halfAt(j) * latticePerMetre, ins[j], outs[j], dIn, [-dOut[0], -dOut[1]], capSides(halfAt(j), capTol)).slice(1));
        continue;
      }
      const p = crossing(line[line.length - 2], ins[j], outs[j], ins[j + 1]);
      if (p) line[line.length - 1] = p;
      else {
        outline.push(line);
        line = [outs[j]];
      }
    }
    outline.push(line);
  }
  outline.push(endArc(0, outL[0], outR[0], sub(c[1], c[0])), endArc(n - 1, inL[n - 1], inR[n - 1], sub(c[n - 2], c[n - 1])));

  const cuts: P2[][] = [], cutAt: number[] = [];
  for (let i = 1; i < n - 1; i++) {
    cuts.push([inL[i], inR[i]]);
    cutAt.push(i);
    if (!same(inL[i], outL[i]) || !same(inR[i], outR[i])) {
      cuts.push([outL[i], outR[i]]);
      cutAt.push(i);
    }
  }
  return { tris, triSeg, outline, cuts, cutAt };
}

/**
 * The band within `r` (lattice units) of closed rings `rings` (their last point not repeated), as
 * the union of a rectangle along each side and a `sides`-gon round each vertex: its triangles (the
 * pieces', overlapping) and its edge, the parts of the pieces' edges no other piece holds — so the
 * edge is the triangles' own boundary however short the sides and sharp the turns (a ribbon's mitred
 * inner side is not, where its sides fold over). Only the pieces reaching box [x0, y0, x1, y1] are
 * kept: the others hold nothing in it.
 */
export function ringBand(rings: ReadonlyArray<ReadonlyArray<P2>>, r: number, sides: number, box: [number, number, number, number]): { tris: P2[]; outline: P2[][] } {
  /** the pieces: convex polygons, counter-clockwise */
  const pieces: P2[][] = [];
  const reaches = (pts: P2[]) => {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const [x, y] of pts) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
    return c >= box[0] && a <= box[2] && d >= box[1] && b <= box[3];
  };
  for (const ring of rings) {
    const n = ring.length;
    const discs = ring.map((a) => {
      const disc: P2[] = [];
      for (let k = 0; k < sides; k++) { const t = (k / sides) * 2 * Math.PI; disc.push([a[0] + Math.cos(t) * r, a[1] + Math.sin(t) * r]); }
      return disc;
    });
    // a side's rectangle with the discs at both its ends: its ends, across the ring, lie in them
    const kept = discs.map(reaches);
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n], v = sub(b, a), l = Math.hypot(v[0], v[1]);
      if (l < 1e-12) continue;
      const nx = (-v[1] / l) * r, ny = (v[0] / l) * r;
      const rect: P2[] = [[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]];
      if (!reaches(rect)) continue;
      pieces.push(rect);
      kept[i] = kept[(i + 1) % n] = true;
    }
    discs.forEach((d, i) => { if (kept[i]) pieces.push(d); });
  }
  const tris: P2[] = [];
  for (const p of pieces) for (let k = 1; k < p.length - 1; k++) tris.push(p[0], p[k], p[k + 1]);
  const np = pieces.length;
  // each piece's box, and its edges as half-planes nx·x + ny·y <= c (inside: left of the edge, counter-clockwise)
  const boxes = new Float64Array(np * 4), planes: Float64Array[] = [];
  pieces.forEach((p, i) => {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    const h = new Float64Array(p.length * 3);
    p.forEach(([x, y], k) => {
      a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y);
      const [qx, qy] = p[(k + 1) % p.length], ex = qx - x, ey = qy - y, l = Math.hypot(ex, ey) || 1;
      // left of the edge: −ey·(px − x) + ex·(py − y) > 0, i.e. ey·px − ex·py < ey·x − ex·y
      h[3 * k] = ey / l; h[3 * k + 1] = -ex / l; h[3 * k + 2] = (ey * x - ex * y) / l;
    });
    boxes.set([a, b, c, d], 4 * i);
    planes.push(h);
  });
  // the pieces by the cells (2r a side) their boxes overlap
  const cell = 2 * r || 1, grid = new Map<number, number[]>();
  const key = (gx: number, gy: number) => gx * 1048576 + gy;
  for (let i = 0; i < np; i++) {
    for (let gx = Math.floor(boxes[4 * i] / cell); gx <= Math.floor(boxes[4 * i + 2] / cell); gx++) for (let gy = Math.floor(boxes[4 * i + 1] / cell); gy <= Math.floor(boxes[4 * i + 3] / cell); gy++) {
      const l = grid.get(key(gx, gy));
      if (l) l.push(i); else grid.set(key(gx, gy), [i]);
    }
  }
  /** the stretch (t0, t1) of p→q strictly inside convex piece `j` (EPS in), or undefined */
  const EPS = 1e-9;
  const inside = (j: number, px: number, py: number, dx: number, dy: number): [number, number] | undefined => {
    const h = planes[j];
    let t0 = 0, t1 = 1;
    for (let k = 0; k < h.length; k += 3) {
      // margin inside at p, and its change along p→q
      const f0 = h[k + 2] - h[k] * px - h[k + 1] * py, df = -(h[k] * dx + h[k + 1] * dy);
      if (Math.abs(df) < 1e-15) { if (f0 <= EPS) return undefined; continue; }
      const t = (EPS - f0) / df;
      if (df > 0) { if (t > t0) t0 = t; } else if (t < t1) t1 = t;
      if (t0 >= t1) return undefined;
    }
    return [t0, t1];
  };
  const outline: P2[][] = [];
  const near: number[] = [], seen = new Int32Array(np).fill(-1);
  const cut: [number, number][] = [];
  pieces.forEach((poly, pi) => {
    near.length = 0;
    for (let gx = Math.floor(boxes[4 * pi] / cell); gx <= Math.floor(boxes[4 * pi + 2] / cell); gx++) for (let gy = Math.floor(boxes[4 * pi + 1] / cell); gy <= Math.floor(boxes[4 * pi + 3] / cell); gy++) {
      for (const j of grid.get(key(gx, gy)) ?? []) if (j !== pi && seen[j] !== pi) { seen[j] = pi; near.push(j); }
    }
    let line: P2[] = [];
    const flush = () => { if (line.length > 1) outline.push(line); line = []; };
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k], q = poly[(k + 1) % poly.length], dx = q[0] - p[0], dy = q[1] - p[1];
      const lo = Math.min(p[0], q[0]), hi = Math.max(p[0], q[0]), lo2 = Math.min(p[1], q[1]), hi2 = Math.max(p[1], q[1]);
      // the stretches of the edge other pieces hold, merged
      cut.length = 0;
      for (const j of near) {
        if (boxes[4 * j + 2] < lo || boxes[4 * j] > hi || boxes[4 * j + 3] < lo2 || boxes[4 * j + 1] > hi2) continue;
        const s = inside(j, p[0], p[1], dx, dy);
        if (s) cut.push(s);
      }
      cut.sort((x, y) => x[0] - y[0]);
      const at = (t: number): P2 => [p[0] + dx * t, p[1] + dy * t];
      let t = 0;
      const keep = (t0: number, t1: number) => {
        if (t1 - t0 <= 1e-12) return;
        if (!line.length || t0 > 0) { flush(); line.push(at(t0)); }
        line.push(t1 === 1 ? q : at(t1));
      };
      for (const [c0, c1] of cut) {
        if (c1 <= t) continue;
        if (c0 > t) keep(t, c0);
        t = Math.max(t, c1);
      }
      if (t < 1) keep(t, 1);
      else flush();
    }
    flush();
  });
  return { tris, outline };
}

/** where roads meet: how their ribbons end, shift onto a fork and stop their paint */
export interface LineNetwork {
  /**
   * A branch of a fork starts with its outer edge on the trunk's (shifted away from the other branch
   * by half the difference of their widths) and eases onto its own line over FORK_TAPER_M (at most
   * half its length): the centre line shifted, with a vertex where the shift ends. Two branches as
   * wide as the trunk together lie side by side; wider ones overlap in the middle (lanes merging),
   * unless one would be lost under the others (forkWidths: then they start narrowed, side by side);
   * narrower ones leave a gap (a median beginning). A branch mapped as several ways is shifted along
   * all of them; round a short refuge (opposing branches rejoining the same road) it keeps to the trunks'
   * edges all along. At the fork's node the shift lies square to the trunk. Branches sharing a
   * full-width mouth keep their mapped centres and meet the trunk across the same cut.
   */
  forkShift(line: OsmLine, pts: { c: P2; e: P2 }[]): { c: P2; e: P2 }[];
  /**
   * How a road's ribbon ends at each node: a dead end gets a round cap; a way continued by exactly
   * one other is mitred onto it (no cap: on a wide road a cap bulged past the edges at every angled
   * joint); at a junction or a fork it ends square, the roads there covering it. Minor roads joining
   * (driveways, parking aisles) do not count.
   */
  roadEnds(line: OsmLine): RibbonEnds;
  /**
   * How far from its end `at` a road's paint stops: at a junction, where roads of its priority or
   * higher (in its layer) meet it more than its own continuation does, past the widest of them; a
   * road split in two, or meeting only lower ones there, paints on through.
   */
  junctionGap(line: OsmLine, at: LonLat): number;
  /**
   * The width of the way that continues `line` at `at` (the one other road of its rank, layer and
   * one-way-ness ending there), or undefined where there is none or more than one
   */
  continuationWidth(line: OsmLine, at: LonLat): number | undefined;
  /** Width at the node where a wider one-way carriageway continues with fewer lanes. */
  laneTransitionWidth(line: OsmLine, at: LonLat): number | undefined;
  /** Position and marking of the centre of a paired carriageway split. */
  forkCentreMark(line: OsmLine, at: LonLat): { node: P2; double: boolean } | undefined;
  /** The common cut projected onto a branch and the lane layout it inherits across that cut. */
  forkMouth(line: OsmLine, at: LonLat): { width: number; laneWidth: number; fromRight: boolean } | undefined;
  /**
   * The widths a road is drawn at at its first and last points where they are not its own, linear
   * between (to 0.5 m): a fork's trunk too short to widen gently (TRUNK_SPLAY) at its continuation's
   * all along; a way too short to widen and narrow again between narrower ways at theirs; a branch round a short refuge from the width it leaves one fork at to the one it meets
   * the other at, by how far along from one to the other it is (its ways each a stretch of that)
   */
  widthsAlong(line: OsmLine): [number, number] | undefined;
  /** whether the roads of `layer` at node `at` make a fork (forkShift lays its branches into the trunk) */
  laneTags(line: OsmLine): OsmLine['tags'];
  isTurnLaneExit(at: LonLat, layer: number): boolean;
  isFork(at: LonLat, layer: number): boolean;
}

/**
 * The road network of `lines` (the whole ways, not a tile's share of them); `enu` gives metres (x
 * east, z south), `toLattice` the tile's lattice point of a node
 */
export function lineNetwork(lines: ReadonlyArray<OsmLine>, enu: (lon: number, lat: number) => P2, toLattice: (p: LonLat) => P2, latticePerMetre: number): LineNetwork {
  /** the drawn roads at each OSM node (the whole ways, not this tile's share): at an end or passing through */
  const roadsAtNode = new Map<string, { line: OsmLine; end: boolean; rank: number; prio: number; layer: number; half: number }[]>();
  const tunnelEnds = new Set<string>();
  const nodeKey = (p: LonLat) => `${p[0]},${p[1]}`;
  for (const line of lines) {
    if (!line.tags.highway) continue;
    const style = classifyLine(line.tags);
    if (!style) continue;
    if (isTunnel(line.tags)) {
      if (!style.path && line.points.length >= 2) {
        tunnelEnds.add(nodeKey(line.points[0]));
        tunnelEnds.add(nodeKey(line.points[line.points.length - 1]));
      }
      continue;
    }
    const entry = { rank: roadRank(line.tags), prio: roadPriority(line.tags, style.width), layer: roadLayer(line.tags), half: style.width / 2 };
    line.points.forEach((p, i) => {
      const k = nodeKey(p);
      let list = roadsAtNode.get(k);
      if (!list) roadsAtNode.set(k, list = []);
      list.push({ line, end: i === 0 || i === line.points.length - 1, ...entry });
    });
  }
  /**
   * A fork at `at`: three or more roads of standing end there (in `layer`; a driveway or a parking
   * aisle may join too) — a two-way road and one-way branches (a dual carriageway begins, a ramp
   * leaving with it), or one-way roads of which one flows the other way to all the rest (a road
   * splits in two or three, or they merge into one); the trunk and the branches, or undefined
   */
  /** the one other road of `line`'s rank and one-way-ness ending at `at` (of those meeting it there): its width, or undefined */
  /**
   * The other roads at `line`'s node `at`: those of its layer, or where there are none, those of any
   * (ways sharing a node meet there: a bridge's layer=1 and its approach's none)
   */
  const meeting = (line: OsmLine, at: LonLat) => {
    const all = (roadsAtNode.get(nodeKey(at)) ?? []).filter((o) => o.line !== line), layer = roadLayer(line.tags);
    const own = all.filter((o) => o.layer === layer);
    return own.length ? own : all;
  };
  const continuation = (line: OsmLine, at: LonLat) => {
    const own = roadRank(line.tags), oneway = isOnewayRoad(line.tags);
    let found: ReturnType<typeof meeting>[number] | undefined;
    for (const o of meeting(line, at)) {
      if (o.rank !== own) continue;
      if (found || !o.end || isOnewayRoad(o.line.tags) !== oneway) return undefined;
      found = o;
    }
    return found;
  };
  const sameRoadOn = (line: OsmLine, at: LonLat) => {
    const next = continuation(line, at);
    return next && next.half * 2;
  };
  /**
   * The width a fork's trunk is drawn at where it is not its own: the narrower way's that continues
   * it at its other end, where it is too short to widen from that gently (TRUNK_SPLAY)
   */
  const trunkWidth = (trunk: OsmLine, at: LonLat): number | undefined => {
    const own = classifyLine(trunk.tags)?.width ?? 0;
    const first = trunk.points[0], far = nodeKey(first) === nodeKey(at) ? trunk.points[trunk.points.length - 1] : first;
    const w = sameRoadOn(trunk, far);
    return w !== undefined && w < own && lengthOf(trunk) < (TRUNK_SPLAY * (own - w)) / 2 ? w : undefined;
  };
  interface ForkBranch { line: OsmLine; half: number; cos: number }
  interface Fork { at: LonLat; width: number; trunk: OsmLine; branches: ForkBranch[]; sharedMouth: boolean; paired: boolean; exit?: OsmLine }
  const forks = new Map<string, Fork>();
  const entersNode = (line: OsmLine, at: LonLat): boolean =>
    (nodeKey(line.points.at(-1)!) === nodeKey(at)) !== (line.tags.oneway === '-1');
  const forkAt = (at: LonLat, layer: number): Fork | undefined => {
    const key = nodeKey(at), roads = roadsAtNode.get(key);
    if (!roads || roads.length < 3) return undefined;
    const id = key + '|' + layer, cached = forks.get(id);
    if (cached) return cached;
    let here = roads.filter((o) => o.layer === layer);
    if (!here.length) return undefined;
    // A two-way bridge can split directly into two ground-level one-way approaches.
    // The shared end node is the seam even though the span has a different layer.
    if (here.length < 3 && roads.length === 3 && roads.every(o => o.end)) {
      const span = roads.find(o => isBridge(o.line.tags));
      const arms = roads.filter(o => !isBridge(o.line.tags));
      if (span && !isOnewayRoad(span.line.tags) && arms.length === 2 && arms[0].layer === arms[1].layer
        && arms.every(o => isOnewayRoad(o.line.tags))) here = roads;
    }
    // roads below this neither count nor spoil the fork
    const floor = Math.min(Math.max(...here.map((o) => o.rank)), LINK_RANK);
    const big = here.filter((o) => o.rank >= floor);
    if (big.length < 3 || big.some((o) => !o.end)) return undefined;
    // a roundabout's entries and exits join its ring: junctions (junctions.ts), not forks
    if (big.some((o) => o.line.tags.junction === 'roundabout' || o.line.tags.junction === 'circular')) return undefined;
    const twoWay = big.filter((o) => !isOnewayRoad(o.line.tags));
    let trunk: (typeof big)[number] | undefined;
    if (twoWay.length === 1) trunk = twoWay[0];
    else if (twoWay.length === 0) {
      // flowing into the node: it is the way's last point (its first, drawn against the flow)
      const into = (o: (typeof big)[number]) => entersNode(o.line, at);
      const ins = big.filter(into);
      trunk = ins.length === 1 ? ins[0] : ins.length === big.length - 1 ? big.find((o) => !into(o)) : undefined;
    }
    // A dedicated right-turn lane becomes a one-way slip road. The remaining lanes
    // continue alongside it across the same cut, including the opposing traffic.
    let exit: OsmLine | undefined;
    if (twoWay.length === 2 && big.length === 3) {
      const [wide, narrow] = [...twoWay].sort((a, b) => b.half - a.half);
      const link = big.find((o) => isOnewayRoad(o.line.tags))!;
      const along = nodeKey(wide.line.points.at(-1)!) === key;
      const turns = taggedTurns(wide.line.tags, along, false);
      const laneCount = (l: OsmLine) => (classifyLine(l.tags)?.marks ?? 0) & ROAD_MARK.LANES;
      const forward = leaving(wide.line, at), branch = leaving(link.line, at), straight = leaving(narrow.line, at);
      if (turns?.at(-1) === TURN.RIGHT && link.line.tags.highway.endsWith('_link') && !entersNode(link.line, at)
        && laneCount(link.line) === 1 && laneCount(wide.line) === laneCount(narrow.line) + 1
        && wide.rank === narrow.rank && Math.abs(wide.half - narrow.half - link.half) < 0.1
        && !big.some((o) => isBridge(o.line.tags)) && dot(forward, straight) < -SHARP_TURN_COS
        && cross(straight, branch) > 0) {
        trunk = wide;
        exit = link.line;
      }
    }
    if (!trunk) return undefined;
    // the branches go on from the trunk: none turns off it (that is a junction of its own, junctions.ts)
    const [tx, tz] = leaving(trunk.line, at);
    const branches = big.filter((o) => o !== trunk).map(({ line, half }) => {
      const [bx, bz] = leaving(line, at);
      return { line, half, cos: -(tx * bx + tz * bz) };
    });
    // Two one-way branches of different ranks share the trunk's whole end. Their overlapping
    // ground ribbons already resolve paint by road priority.
    const trunkAxis = leaving(trunk.line, at, 0);
    const sharedMouth = !twoWay.length && branches.length === 2
      && roadRank(branches[0].line.tags) !== roadRank(branches[1].line.tags)
      && big.every((o) => !isBridge(o.line.tags) && classifyLine(o.line.tags)?.marks)
      && branches.every((b) => -dot(trunkAxis, leaving(b.line, at, 0)) >= SHARP_TURN_COS);
    // A slip road can bend away within the probe distance. Its shared cut depends on
    // the tangents at the node; the longer probe still distinguishes other forks from junctions.
    if (!sharedMouth && branches.some((b) => b.cos < FORK_MAX_COS)) return undefined;
    const width = exit ? trunk.half * 2 : trunkWidth(trunk.line, at) ?? trunk.half * 2;
    const paired = twoWay.length === 1 && branches.length === 2
      && entersNode(branches[0].line, at) !== entersNode(branches[1].line, at)
      && branches.every((b) => Math.abs(b.half * 4 - width) < 0.01)
      && big.every((o) => (o === trunk || !isBridge(o.line.tags)) && classifyLine(o.line.tags)?.marks);
    const fork = { sharedMouth, paired, exit, at, width, trunk: trunk.line, branches };
    if (!sharedMouth && !exit && !big.some((o) => isBridge(o.line.tags))) {
      // Test the mapped directions before shifting the branches. A junction keeps their widths
      // and joins their edges with a single surface where they meet.
      const widths = forkWidths(fork, (b) => b.cos);
      if (branches.some((b) => Math.min(fork.width, widths.get(b.line)!) < Math.min(FORK_MIN_BRANCH_M, b.half * 2))) return undefined;
    }
    forks.set(id, fork);
    return fork;
  };
  /**
   * The widths a fork's branches start at, where they leave or join its trunk. As they are, but where
   * they overlap across the trunk by as much as the narrowest of them is wide (it would be lost under
   * the others: one lane and three off a three-lane road): then the trunk's width is shared out, the
   * narrower branches keeping theirs, the wider ones narrowed alike to the rest (lanes opening past the
   * fork, continuationWidth)
   */
  /**
   * The cosine of the angle a branch leaves its fork at, off the trunk's axis: cut square to the trunk
   * where they meet (roadEnds), a branch w wide spans w / that across the trunk's end
   */
  const slant = (f: NonNullable<ReturnType<typeof forkAt>>, line: OsmLine): number => {
    const [tx, tz] = leaving(f.trunk, f.at), [bx, bz] = branchDir(f, line);
    return Math.max(FORK_MAX_COS, -(tx * bx + tz * bz));
  };
  const forkWidths = (f: Fork, cosine = (b: ForkBranch) => slant(f, b.line)): Map<OsmLine, number> => {
    const widths = new Map(f.branches.map((b) => [b.line, b.half * 2] as [OsmLine, number]));
    // what each spans across the trunk's end
    const spans = f.branches.map((b) => {
      const cos = cosine(b);
      return { line: b.line, cos, span: (b.half * 2) / cos };
    }).sort((a, b) => a.span - b.span);
    const total = spans.reduce((a, b) => a + b.span, 0);
    if (total - f.width < spans[0].span) return widths;
    // the level each branch's span is cut down to: the narrow ones under it keep theirs
    let rest = f.width, level = 0;
    for (let i = 0; i < spans.length; i++) {
      level = rest / (spans.length - i);
      if (spans[i].span > level) break;
      rest -= spans[i].span;
    }
    for (const { line, cos, span } of spans) widths.set(line, Math.min(span, level) * cos);
    return widths;
  };
  /** At a short refuge the drawn branch follows its chord. Other branches follow their mapped heading. */
  const branchDir = (f: Fork, line: OsmLine): P2 => {
    const other = refugePartner(f);
    if (other) {
      const [ax, az] = enu(f.at[0], f.at[1]), [bx, bz] = enu(other.at[0], other.at[1]);
      const length = Math.hypot(bx - ax, bz - az);
      if (length > 1e-9) return [(bx - ax) / length, (bz - az) / length];
    }
    return leaving(line, f.at);
  };
  /** The outgoing heading over the probe distance, or along the first distinct segment for a mitre. */
  const leaving = (line: OsmLine, at: LonLat, probe = FORK_PROBE_M): [number, number] => {
    const pts = nodeKey(line.points[0]) === nodeKey(at) ? line.points : [...line.points].reverse();
    const [ax, az] = enu(pts[0][0], pts[0][1]);
    let bx = ax, bz = az;
    for (let i = 1; i < pts.length; i++) {
      [bx, bz] = enu(pts[i][0], pts[i][1]);
      if ((bx !== ax || bz !== az) && Math.hypot(bx - ax, bz - az) >= probe) break;
    }
    const l = Math.hypot(bx - ax, bz - az) || 1;
    return [(bx - ax) / l, (bz - az) / l];
  };

  /** a way's length along its points, metres */
  const lengthOf = (line: OsmLine): number => {
    let len = 0;
    for (let i = 1; i < line.points.length; i++) {
      const [ax, az] = enu(line.points[i - 1][0], line.points[i - 1][1]), [bx, bz] = enu(line.points[i][0], line.points[i][1]);
      len += Math.hypot(bx - ax, bz - az);
    }
    return len;
  };
  /**
   * The one-way road that carries `line` on at its node `at` (the one other road of standing there,
   * ending there, one-way too, not a fork): a branch mapped as several ways, or undefined
   */
  const carriedOn = (line: OsmLine, at: LonLat, layer: number): OsmLine | undefined => {
    if (!isOnewayRoad(line.tags) || forkAt(at, layer)) return undefined;
    const floor = Math.min(roadRank(line.tags), LINK_RANK);
    const big = (roadsAtNode.get(nodeKey(at)) ?? []).filter((o) => o.line !== line && o.layer === layer && o.rank >= floor);
    return big.length === 1 && big[0].end && isOnewayRoad(big[0].line.tags) ? big[0].line : undefined;
  };
  /**
   * From `line`'s end `at` along the ways that carry it on, away from it: the fork the branch reaches
   * (its node and the way of it that is its branch there) and how far it is from `at`, metres; or
   * only that far, to where the ways end without one
   */
  const walkToFork = (line: OsmLine, at: LonLat, layer: number): { d: number; fork?: { f: NonNullable<ReturnType<typeof forkAt>>; at: LonLat; branch: OsmLine } } => {
    let cur = line, node = at, d = 0;
    const seen = new Set<OsmLine>([line]);
    for (;;) {
      const f = forkAt(node, layer);
      if (f) return !f.sharedMouth && f.branches.some((b) => b.line === cur) ? { d, fork: { f, at: node, branch: cur } } : { d };
      if (d >= 2 * FORK_TAPER_M) return { d };
      const next = carriedOn(cur, node, layer);
      if (!next || seen.has(next)) return { d };
      seen.add(next);
      d += lengthOf(next);
      cur = next;
      node = nodeKey(next.points[0]) === nodeKey(node) ? next.points[next.points.length - 1] : next.points[0];
    }
  };

  // A refuge splits a two-way carriageway into opposing branches which BOTH rejoin the same
  // two-way carriageway. A short slip road between unrelated junctions can have two forks too.
  const partners = new Map<Fork, Fork | null>();
  const refugeEnd = (f: Fork): boolean => {
    if (f.exit || isOnewayRoad(f.trunk.tags) || f.branches.length !== 2) return false;
    return entersNode(f.branches[0].line, f.at) !== entersNode(f.branches[1].line, f.at);
  };
  const refugePartner = (f: Fork): Fork | null => {
    const cached = partners.get(f);
    if (cached !== undefined) return cached;
    let partner: Fork | null = null;
    if (refugeEnd(f)) {
      const ends = f.branches.map(({ line }) => {
        const length = lengthOf(line);
        if (length >= 2 * FORK_TAPER_M) return undefined;
        const far = nodeKey(line.points[0]) === nodeKey(f.at) ? line.points.at(-1)! : line.points[0];
        const next = walkToFork(line, far, roadLayer(line.tags));
        return length + next.d < 2 * FORK_TAPER_M ? next.fork : undefined;
      });
      const [a, b] = ends;
      if (a && b && a.f === b.f && a.f !== f && a.branch !== b.branch && refugeEnd(a.f)) partner = a.f;
    }
    partners.set(f, partner);
    return partner;
  };

  const forkShift = (line: OsmLine, pts: { c: P2; e: [number, number] }[]): { c: P2; e: [number, number] }[] => {
    const layer = roadLayer(line.tags);
    const first = line.points[0], last = line.points[line.points.length - 1];
    if (!isOnewayRoad(line.tags) && ![first, last].some((p) => {
      const f = forkAt(p, layer);
      return f?.exit && f.branches.some((b) => b.line === line);
    })) return pts;
    const lens = pts.slice(1).map((p, i) => Math.hypot(p.e[0] - pts[i].e[0], p.e[1] - pts[i].e[1]));
    const length = lens.reduce((a, b) => a + b, 0);
    // the branch may be mapped as several ways: its fork may lie a way or more back (or on)
    const back = walkToFork(line, first, layer), on = walkToFork(line, last, layer);
    if (!back.fork && !on.fork) return pts;
    // eased over FORK_TAPER_M, at most half the branch from fork to fork (or to where it ends)
    const taper = Math.min(FORK_TAPER_M, (back.d + length + on.d) / 2 - 1);
    if (taper <= 1) return pts;
    /**
     * The shift there (+ right of the direction away from the fork): the branches lie across the trunk in the
     * order they leave the node, side by side, the outer ones' outer edges on the trunk's; whatever
     * their widths miss or exceed the trunk's by is shared out evenly between them (a median, or
     * lanes merging), none past the trunk's edges. Two branches: each with its outer edge on the trunk's.
     */
    const shiftAt = (f: NonNullable<ReturnType<typeof forkAt>>, at: LonLat, branch: OsmLine): number => {
      if (f.exit) {
        const half = f.branches.find((b) => b.line === branch)!.half;
        return (f.exit === branch ? 1 : -1) * (f.width / 2 - half);
      }
      const i = f.branches.findIndex((b) => b.line === branch);
      if (i < 0) return 0; // this is the trunk
      // the axis: away from the trunk, its right normal (x east, z south)
      const [tx, tz] = leaving(f.trunk, at, f.paired ? 0 : FORK_PROBE_M), nx = tz, nz = -tx;
      const across = f.branches
        .map((b) => { const [bx, bz] = leaving(b.line, at); return { b, s: Math.atan2(nx * bx + nz * bz, -tx * bx - tz * bz) }; })
        .sort((p, q) => p.s - q.s).map((p) => p.b);
      const k = across.indexOf(f.branches[i]);
      if (f.paired) return (k === 0 ? -1 : 1) * f.width / 4;
      // the widths they start at (forkWidths: narrowed where one would be lost under the others),
      // each as wide across the trunk's end as it spans there, cut square to the trunk (roadEnds)
      const widths = forkWidths(f), half = (b: { line: OsmLine }) => widths.get(b.line)! / 2 / slant(f, b.line);
      const total = across.reduce((a, b) => a + half(b) * 2, 0);
      const gap = (f.width - total) / (across.length - 1);
      let offset = -f.width / 2 + k * gap + half(across[k]);
      for (let j = 0; j < k; j++) offset += half(across[j]) * 2;
      // never past the trunk's edges: a branch wider than the trunk keeps to its axis
      const room = Math.max(0, f.width / 2 - half(across[k]));
      return Math.max(-room, Math.min(room, offset));
    };
    // right of the axis away from the fork is right of the drawing direction behind the way, left ahead of it
    const o0 = back.fork ? shiftAt(back.fork.f, back.fork.at, back.fork.branch) : 0;
    const o1 = on.fork ? -shiftAt(on.fork.f, on.fork.at, on.fork.branch) : 0;
    if (!o0 && !o1) return pts;
    // a branch from fork to fork shorter than two tapers (round a pedestrian refuge): from one shift to
    // the other all along, not back onto its own line between them (an S each side of the island)
    const chain = back.d + length + on.d, ownWidth = classifyLine(line.tags)?.width ?? 0;
    const between = !!back.fork && !!on.fork && refugePartner(back.fork.f) === on.fork.f;
    // there the branch keeps to the side of the chord between the two forks' nodes, as far out as the
    // trunks' edges put it: its own line only where that lies farther out by more than the branch is
    // wide (a median, not the bulge OSM draws round a refuge), and then only by what it is farther
    const f0e = back.fork ? enu(back.fork.at[0], back.fork.at[1]) : [0, 0], f1e = on.fork ? enu(on.fork.at[0], on.fork.at[1]) : [0, 0];
    const cl = Math.hypot(f1e[0] - f0e[0], f1e[1] - f0e[1]) || 1;
    /** a point's offset right of that chord (the drawing direction runs from the fork behind to the one ahead) */
    const offChord = (e: P2): number => ((e[0] - f0e[0]) * -(f1e[1] - f0e[1]) + (e[1] - f0e[1]) * (f1e[0] - f0e[0])) / cl;
    /** the shift `d` metres along this way, its point at `e` */
    const shiftOf = (d: number, e: P2): number => {
      if (!between) return o0 * Math.max(0, 1 - (back.d + d) / taper) + o1 * Math.max(0, 1 - (on.d + length - d) / taper);
      const want = o0 + (o1 - o0) * ((back.d + d) / chain), own = offChord(e);
      const extra = Math.sign(own) === Math.sign(want) ? Math.max(0, Math.abs(own) - Math.abs(want) - ownWidth) : 0;
      return want + Math.sign(want) * extra - own;
    };
    /** at a fork's node the shift lies square to its trunk (a branch leaving askew would end past the trunk's end) */
    const squareAt = (fork: { f: NonNullable<ReturnType<typeof forkAt>>; at: LonLat }, offset: number): P2 => {
      const [tx, tz] = leaving(fork.f.trunk, fork.at, fork.f.paired || fork.f.exit ? 0 : FORK_PROBE_M);
      return [tz * offset, -tx * offset];
    };
    const ends: [P2 | undefined, P2 | undefined] = [
      back.fork && back.d === 0 ? squareAt(back.fork, o0) : undefined,
      on.fork && on.d === 0 ? squareAt(on.fork, -o1) : undefined,
    ];
    // the vertices, with ones where the shifts end
    const out: { c: P2; e: [number, number]; d: number }[] = [];
    let at = 0;
    for (let i = 0; i < pts.length; i++) {
      out.push({ ...pts[i], d: at });
      if (i + 1 === pts.length) break;
      const next = at + lens[i];
      for (const d of between ? [] : [taper - back.d, length - (taper - on.d)]) {
        if (d <= at + 1e-3 || d >= next - 1e-3) continue;
        const f = (d - at) / (lens[i] || 1), a = pts[i], b = pts[i + 1];
        out.push({ c: [a.c[0] + (b.c[0] - a.c[0]) * f, a.c[1] + (b.c[1] - a.c[1]) * f], e: [a.e[0] + (b.e[0] - a.e[0]) * f, a.e[1] + (b.e[1] - a.e[1]) * f], d });
      }
      at = next;
    }
    out.sort((a, b) => a.d - b.d);
    /** where a way carries the branch on, its point next to the joint: the two ways shift there alike */
    const across = (at: LonLat): P2 | undefined => {
      const o = carriedOn(line, at, layer);
      if (!o || o.points.length < 2) return undefined;
      const q = nodeKey(o.points[0]) === nodeKey(at) ? o.points[1] : o.points[o.points.length - 2];
      return enu(q[0], q[1]);
    };
    const before = across(first), after = across(last);
    const shifted = out.map((p, i): { e: P2; c: P2 } => {
      const end = i === 0 ? ends[0] : i === out.length - 1 ? ends[1] : undefined;
      if (end) return { e: [p.e[0] + end[0], p.e[1] + end[1]], c: [p.c[0] + end[0] * latticePerMetre, p.c[1] + end[1] * latticePerMetre] };
      const shift = shiftOf(p.d, p.e);
      if (shift === 0) return { c: p.c, e: p.e };
      // at an end the way's own next vertex (not one put in where a shift ends): the same either side of a joint
      const a = i === 0 ? before ?? out[0].e : i === out.length - 1 ? pts[pts.length - 2].e : out[i - 1].e;
      const b = i === out.length - 1 ? after ?? out[i].e : i === 0 ? pts[1].e : out[i + 1].e;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      // right of the drawing direction (x east, z south; the lattice's y runs south too); round a
      // refuge right of the chord, as the shift is measured (offChord)
      const nx = between ? -(f1e[1] - f0e[1]) / cl : -(b[1] - a[1]) / l, nz = between ? (f1e[0] - f0e[0]) / cl : (b[0] - a[0]) / l;
      return {
        e: [p.e[0] + nx * shift, p.e[1] + nz * shift],
        c: [p.c[0] + nx * shift * latticePerMetre, p.c[1] + nz * shift * latticePerMetre],
      };
    });
    // Give matching carriageways a common tangent at the split. Their paving, shoulders
    // and paint then terminate on the very same transverse section as the trunk.
    const alignEnd = ({ fork, d }: typeof back, start: boolean) => {
      if (!fork || (!fork.f.paired && !fork.f.exit) || d !== 0) return;
      const [tx, tz] = leaving(fork.f.trunk, fork.at, 0);
      const i = start ? 0 : shifted.length - 1, a = shifted[i], b = shifted[start ? 1 : i - 1];
      const advance = -(b.e[0] - a.e[0]) * tx - (b.e[1] - a.e[1]) * tz;
      if (advance <= 1e-3) return;
      const lateral = Math.abs((b.e[0] - a.e[0]) * tz - (b.e[1] - a.e[1]) * tx);
      // Keep the mitred corner beyond the seam, even on the outside of a shoulder.
      const lead = Math.min(advance / 2, 0.25 + (fork.f.width / 4 + 2) * lateral / advance);
      if (lead <= 1e-3) return;
      shifted.splice(start ? 1 : i, 0, {
        e: [a.e[0] - tx * lead, a.e[1] - tz * lead],
        c: [a.c[0] - tx * lead * latticePerMetre, a.c[1] - tz * lead * latticePerMetre],
      });
    };
    alignEnd(back, true);
    alignEnd(on, false);
    return shifted;
  };

  const junctionGap = (line: OsmLine, at: LonLat): number => {
    if (forkAt(at, roadLayer(line.tags))) return 0;
    const style = classifyLine(line.tags);
    const own = roadPriority(line.tags, style?.width ?? 0), layer = roadLayer(line.tags);
    let count = 0, widest = 0;
    for (const o of roadsAtNode.get(nodeKey(at)) ?? []) {
      if (o.line === line || o.layer !== layer || o.prio < own) continue;
      count += o.end ? 1 : 2;
      widest = Math.max(widest, o.half);
    }
    return count >= 2 ? widest + ROAD_MARK_END_M : 0;
  };

  const continuationWidth = (line: OsmLine, at: LonLat): number | undefined => {
    const f = forkAt(at, roadLayer(line.tags));
    if (f) {
      // a branch wider than the trunk it leaves or joins (three lanes merging into two) narrows to it
      // there, or to its share of it where it would hide another (forkWidths)
      const b = f.branches.find((x) => x.line === line);
      if (!b) return undefined;
      if (f.exit) return undefined;
      const w = f.sharedMouth ? f.width : Math.min(f.width, forkWidths(f).get(line)!);
      return w < b.half * 2 ? w : undefined;
    }
    return sameRoadOn(line, at);
  };

  const laneTransitionWidth = (line: OsmLine, at: LonLat): number | undefined => {
    if (!isOnewayRoad(line.tags) || forkAt(at, roadLayer(line.tags))) return undefined;
    const other = continuation(line, at)?.line;
    if (!other) return undefined;
    const style = classifyLine(line.tags)!, next = classifyLine(other.tags)!;
    const lanes = (style.marks ?? 0) & ROAD_MARK.LANES, nextLanes = (next.marks ?? 0) & ROAD_MARK.LANES;
    if (!nextLanes || lanes <= nextLanes || style.width <= next.width) return undefined;
    if (entersNode(line, at) === entersNode(other, at) || dot(leaving(line, at), leaving(other, at)) > -FORK_MAX_COS) return undefined;
    return next.width;
  };

  const forkMouth = (line: OsmLine, at: LonLat) => {
    const f = forkAt(at, roadLayer(line.tags));
    if (!f?.sharedMouth || !f.branches.some((b) => b.line === line)) return undefined;
    const trunk = classifyLine(f.trunk.tags)!;
    const lanes = Math.max(1, Math.round(((trunk.marks ?? 0) & ROAD_MARK.LANES) * f.width / trunk.width));
    const cosine = -dot(leaving(f.trunk, at, 0), leaving(line, at, 0));
    const trunkPaintWidth = Math.min(1023, Math.round(f.width * 4)) / 4;
    const other = f.branches.find((b) => b.line !== line)!;
    // Anchor a branch's dividers to its outside edge, in the driver's frame at a split or merge.
    const outsideRight = cross(leaving(line, at), leaving(other.line, at)) < 0;
    return { width: f.width * cosine, laneWidth: trunkPaintWidth * cosine / lanes, fromRight: outsideRight !== entersNode(line, at) };
  };

  const widthsAlong = (line: OsmLine): [number, number] | undefined => {
    const own = classifyLine(line.tags)?.width;
    if (!line.tags.highway || own === undefined || line.points.length < 2) return undefined;
    const layer = roadLayer(line.tags), first = line.points[0], last = line.points[line.points.length - 1];
    const half = (w: number) => Math.round(w * 2) / 2;
    // a fork's trunk too short to widen
    for (const at of [first, last]) {
      const f = forkAt(at, layer);
      if (f?.trunk === line && f.width < own) return [half(f.width), half(f.width)];
      if (f?.exit && f.trunk === line) return undefined;
    }
    // a way too short to widen gently (TRUNK_SPLAY) from the narrower ways continuing it at both ends
    // (each end's taper half of it: painted): as they are, linear between
    const c0 = sameRoadOn(line, first), c1 = sameRoadOn(line, last);
    if (c0 !== undefined && c1 !== undefined && c0 < own && c1 < own && lengthOf(line) / 2 < (TRUNK_SPLAY * (own - Math.max(c0, c1))) / 2) return [half(c0), half(c1)];
    // a branch round a short refuge
    if (!isOnewayRoad(line.tags)) return undefined;
    const back = walkToFork(line, first, layer), on = walkToFork(line, last, layer), length = lengthOf(line);
    const chain = back.d + length + on.d;
    if (!back.fork || !on.fork || refugePartner(back.fork.f) !== on.fork.f) return undefined;
    const at = (fork: NonNullable<typeof back.fork>) => Math.min(fork.f.width, forkWidths(fork.f).get(fork.branch)!, own);
    const w0 = at(back.fork), w1 = at(on.fork);
    const wa = Math.min(own, half(w0 + ((w1 - w0) * back.d) / chain)), wb = Math.min(own, half(w0 + ((w1 - w0) * (back.d + length)) / chain));
    return wa < own || wb < own ? [wa, wb] : undefined;
  };

  const roadEnds = (line: OsmLine): RibbonEnds => {
    const own = roadRank(line.tags), layer = roadLayer(line.tags);
    const at = (p: LonLat): { dir?: P2; cap: boolean } => {
      if (tunnelEnds.has(nodeKey(p))) return { cap: false };
      // of its own layer only: a bridge's foot capped as it was (a mitre onto the ground road there
      // left the water of a canal under a bank road's end: Fethiye)
      const others = (roadsAtNode.get(nodeKey(p)) ?? []).filter((o) => o.line !== line && o.layer === layer);
      if (!others.length) return { cap: true };
      const floor = Math.min(own, LINK_RANK);
      const big = others.filter((o) => o.rank >= floor);
      const f = forkAt(p, layer);
      if (f && f.branches.some((b) => b.line === line)) {
        if (f.paired || f.exit) return { cap: false };
        // a branch at its fork: mitred onto the trunk's direction mirrored across the trunk's axis,
        // so its end is cut square to the trunk, along the trunk's own end (no wedge nor gap between)
        const [lx, lz] = leaving(f.trunk, p, f.sharedMouth ? 0 : FORK_PROBE_M);
        const [bx, bz] = f.sharedMouth ? leaving(line, p, 0) : branchDir(f, line);
        const k = 2 * (lx * bx + lz * bz);
        const dx = bx - k * lx, dz = bz - k * lz, l = Math.hypot(dx, dz);
        return l > 1e-9 ? { dir: [dx / l, dz / l], cap: false } : { cap: false };
      }
      if (f || big.length !== 1 || !big[0].end) return { cap: !big.length };
      const o = big[0].line;
      // as the two are drawn (a fork's branch shifted along both: OSM's own bend there is not the ribbons')
      const drawn = o.tags.highway ? forkShift(o, o.points.map((q) => ({ c: toLattice(q), e: enu(q[0], q[1]) }))).map((q) => q.c) : o.points.map(toLattice);
      const k = nodeKey(o.points[0]) === nodeKey(p) ? 1 : drawn.length - 2;
      const a = drawn[k === 1 ? 0 : drawn.length - 1], b = drawn[Math.max(0, Math.min(drawn.length - 1, k))];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return l > 1e-9 ? { dir: [(b[0] - a[0]) / l, (b[1] - a[1]) / l], cap: false } : { cap: true };
    };
    const s = at(line.points[0]), e = at(line.points[line.points.length - 1]);
    return { start: s.dir, end: e.dir, capStart: s.cap, capEnd: e.cap };
  };

  const forkCentreMark = (line: OsmLine, at: LonLat) => {
    const f = forkAt(at, roadLayer(line.tags));
    if (!f || (!f.paired && !f.exit) || !f.branches.some((b) => b.line === line)) return undefined;
    const node = enu(at[0], at[1]);
    if (f.exit) {
      const [tx, tz] = leaving(f.trunk, at, 0);
      const boundary = f.width / 2 - f.branches.find((b) => b.line === f.exit)!.half * 2;
      return { node: [node[0] + tz * boundary, node[1] - tx * boundary] as P2, double: false };
    }
    return { node, double: !!((classifyLine(f.trunk.tags)?.marks ?? 0) & ROAD_MARK.DOUBLE) };
  };

  // A copied turn list can extend past the point where its last lane has physically
  // left the road. Keep the surviving movements on the continuation in that direction.
  const laneTags = (line: OsmLine): OsmLine['tags'] => {
    const tags = line.tags;
    if (isOnewayRoad(tags) || tags['lanes:forward'] || tags['lanes:backward']) return tags;
    let result = tags;
    for (const [i, dir] of [[0, 'forward'], [line.points.length - 1, 'backward']] as const) {
      const key = 'turn:lanes:' + dir, value = tags[key];
      if (!value || tags['turn:lanes:' + (dir === 'forward' ? 'backward' : 'forward')]) continue;
      const at = line.points[i], f = forkAt(at, roadLayer(tags));
      if (!f?.exit || !f.branches.some((b) => b.line === line)) continue;
      const approachDir = nodeKey(f.trunk.points.at(-1)!) === nodeKey(at) ? 'forward' : 'backward';
      if (f.trunk.tags['turn:lanes:' + approachDir] === value) {
        result = { ...result, [key]: value.split('|').slice(0, -1).join('|') };
      }
    }
    return result;
  };
  return { forkShift, roadEnds, forkCentreMark, laneTags, junctionGap, continuationWidth, laneTransitionWidth, forkMouth, widthsAlong, isTurnLaneExit: (at, layer) => !!forkAt(at, layer)?.exit, isFork: (at, layer) => !!forkAt(at, layer) };
}

/**
 * A painted road (WORLD_FS roadMarkAt) `half` metres wide each side, with paint `marks` (the
 * ROAD_MARK code): its centre line, half widths (and how far along `src` each point is, metres) and per segment vertex attributes, nothing where it
 * is shorter than a millimetre; `breaks` the vertices where the paint is not linear across (u turns
 * at the middle, the width bends where a taper begins or ends). Where the way that continues it is
 * narrower (a lane fewer: the speed-change lanes at ramps), this one narrows to its width at the
 * shared node, linearly over ROAD_TAPER_M (at most its length; half of it narrowing at both ends): the dropped lane closes on the
 * right, the lines measured from the left edge stay put. Vertex attributes:
 *   u   ROAD_U_BASE + metres from the start in the first half, -(ROAD_U_BASE + metres from the end)
 *       in the second (a vertex at the middle, so no triangle spans both)
 *   v   metres from the left edge (in the driving direction of a one-way road)
 *   edge.x  ROAD_EDGE - (start taper length / 2 m) · 64 - (end taper length / 2 m)
 *   edge.y  width in quarter metres, narrowing at each end in bits 10..19, and the forward
 *           lane count in bits 20..23 for a two-way road with unequal directional counts
 *   edge.z  road marks, end gaps in bits 7..18 and edge marking flags above them
 * At a shared mouth edge.x is ROAD_FORK_WIDTH minus the physical width. Edge.y then packs
 * the divider spacing in metres plus flags above the largest representable road width.
 */
export function painted(line: OsmLine, src: { c: P2; e: P2 }[], half: number, marks: number, net: LineNetwork, gapAt?: (line: OsmLine, at: LonLat) => number | undefined, holdAt?: (line: OsmLine, at: LonLat) => number | undefined): { c: P2[]; half: number[]; d: number[]; segs: VertexAttr[]; breaks: number[] } {
  const q = (v: number, step: number, max: number) => Math.max(0, Math.min(max, Math.round(v / step)));
  const lens = src.slice(1).map((p, i) => Math.hypot(p.e[0] - src[i].e[0], p.e[1] - src[i].e[1]));
  const length = lens.reduce((a, b) => a + b, 0);
  if (length < 1e-3) return { c: [], half: [], d: [], segs: [], breaks: [] };
  const first = line.points[0], last = line.points[line.points.length - 1];
  // drawn at widths not its own (widthsAlong): linear from one end to the other, the narrower end's
  // taper the whole way (a whole number of 2 m, at most its length) and the whole way counted from
  // that end (the paint tapers from one end only)
  const along = net.widthsAlong(line);
  const wq = q(along ? Math.max(...along) : half * 2, 0.25, 1023), width = wq * 0.25;
  // narrower all along (a short trunk at the width of the road before it): as many lanes as fit
  if (along && along[0] === along[1] && width < half * 2) {
    const lanes = Math.max(1, Math.round(((marks & ROAD_MARK.LANES) * width) / (half * 2)));
    marks = (marks & ~ROAD_MARK.LANES) | lanes;
  }
  // where u turns from counting from the start to counting from the end
  let split = length / 2, n0 = 0, n1 = 0, t0q = 0, t1q = 0;
  if (along) {
    const [wa, wb] = along, whole = Math.min(63, Math.floor(length / 2));
    if (wa < wb) [n0, t0q, split] = [q(wb - wa, 0.5, 31), whole, length];
    else if (wb < wa) [n1, t1q, split] = [q(wa - wb, 0.5, 31), whole, 0];
  } else {
    // A continuing one-way road keeps the turn lane up to the junction trim, then tapers
    // to the narrower section at the mapped node. Other junctions keep their full-width arms.
    const h0 = holdAt?.(line, first), h1 = holdAt?.(line, last);
    const narrow = (at: LonLat, hold: number | undefined) => {
      const w = hold === undefined ? net.continuationWidth(line, at) : net.laneTransitionWidth(line, at);
      return w !== undefined && w < width ? q(width - w, 0.5, 31) : 0;
    };
    n0 = narrow(first, h0);
    n1 = narrow(last, h1);
    // over ROAD_TAPER_M, or the whole way where it is shorter (half of it where it narrows at both ends;
    // short of what a junction at the other end takes): a short approach to a roundabout taking a lane
    // more does so over all its length, not in a step
    const taperLen = (n: number, far: number | undefined) => (n ? q(Math.max(0, Math.min(ROAD_TAPER_M, (n0 && n1 ? length / 2 : length) - (far ?? 0) - 1)), 2, 63) : 0);
    t0q = n0 && h0 !== undefined ? Math.max(1, q(h0, 2, 63)) : taperLen(n0, h1);
    t1q = n1 && h1 !== undefined ? Math.max(1, q(h1, 2, 63)) : taperLen(n1, h0);
    // The shader measures distance from the end selected by u. Keep the whole taper on that side.
    split = Math.max(t0q * 2, Math.min(split, length - t1q * 2));
  }
  const t0 = t0q * 2, t1 = t1q * 2;
  const gap = (at: LonLat) => gapAt?.(line, at) ?? net.junctionGap(line, at);
  const g0q = q(gap(first), 0.5, 63), g1q = q(gap(last), 0.5, 63);
  const widthAt = (d0: number): number => {
    let w = width;
    if (t0 > 0) w -= n0 * 0.5 * (1 - Math.min(1, Math.max(0, d0) / t0));
    if (t1 > 0) w -= n1 * 0.5 * (1 - Math.min(1, Math.max(0, length - d0) / t1));
    return w;
  };
  // Each branch starts on the full transverse cut of the trunk, even when its own width is
  // smaller. Keep the shader's lane count and width convention independent of this asphalt taper.
  const mouth0 = net.forkMouth(line, first), mouth1 = net.forkMouth(line, last);
  const mouthTaper = Math.min(ROAD_TAPER_M, length / (mouth0 !== undefined && mouth1 !== undefined ? 2 : 1));
  const delta0 = (mouth0?.width ?? widthAt(0)) - widthAt(0), delta1 = (mouth1?.width ?? widthAt(length)) - widthAt(length);
  const surfaceWidth = !delta0 && !delta1 ? widthAt : (d: number) => widthAt(d)
    + delta0 * Math.max(0, 1 - Math.max(0, d) / mouthTaper)
    + delta1 * Math.max(0, 1 - Math.max(0, length - d) / mouthTaper);
  // vertices where the width bends and at the middle: each piece of the ribbon is linear in both
  const cuts = [...new Set([t0, split, length - t1, mouth0 ? mouthTaper : 0, mouth1 ? length - mouthTaper : 0])]
    .filter((d) => d > 1e-3 && d < length - 1e-3);
  const pts: { c: P2; e: [number, number]; d: number }[] = [];
  let at = 0;
  for (let i = 0; i < src.length; i++) {
    pts.push({ ...src[i], d: at });
    if (i + 1 === src.length) break;
    const next = at + lens[i];
    for (const d of cuts) {
      if (d <= at + 1e-3 || d >= next - 1e-3) continue;
      const f = (d - at) / (lens[i] || 1), a = src[i], b = src[i + 1];
      pts.push({ c: [a.c[0] + (b.c[0] - a.c[0]) * f, a.c[1] + (b.c[1] - a.c[1]) * f], e: [a.e[0] + (b.e[0] - a.e[0]) * f, a.e[1] + (b.e[1] - a.e[1]) * f], d });
    }
    at = next;
  }
  pts.sort((a, b) => a.d - b.d);
  const flip = line.tags.oneway === '-1' ? -1 : 1;
  const forkMarkAt = (at: LonLat, end: number, next: number) => {
    const mark = net.forkCentreMark(line, at);
    if (!mark) return 0;
    const away = sub(src[next].e, src[end].e);
    const toTrunk = sub(mark.node, src[end].e);
    const left = cross(away, toTrunk) * flip * (end === 0 ? 1 : -1) < 0;
    return (left ? ROAD_FORK_MARK.LEFT : ROAD_FORK_MARK.RIGHT) | (mark.double ? ROAD_FORK_MARK.DOUBLE : 0);
  };
  const startMark = forkMarkAt(first, 0, 1), endMark = forkMarkAt(last, src.length - 1, src.length - 2);
  const lanes = marks & ROAD_MARK.LANES;
  const laneWidth = width / Math.max(1, lanes);
  const forward = marks & ROAD_MARK.ONEWAY ? undefined : forwardLaneCount(net.laneTags(line), lanes);
  const direction = forward !== undefined && forward * 2 !== lanes ? forward : 0;
  const ex = ROAD_EDGE - t0q * 64 - t1q, ey = wq + n0 * 1024 + n1 * 32768 + direction * 1048576, ez = marks + (g0q << 7) + (g1q << 13);
  const segs: VertexAttr[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i].e, len = (pts[i + 1].d - pts[i].d) || 1;
    const dx = (pts[i + 1].e[0] - ax) / len, dz = (pts[i + 1].e[1] - az) / len, start = pts[i].d;
    const mid = (start + pts[i + 1].d) / 2;
    const secondHalf = mid > split;
    const code = ez | (secondHalf ? endMark : startMark);
    const mouth = mouth0 && mid < mouthTaper ? mouth0 : mouth1 && mid > length - mouthTaper ? mouth1 : undefined;
    const cut = (secondHalf ? mouth1 : mouth0) !== undefined ? ROAD_SHARED_CUT : 0;
    const layout = cut | (mouth?.fromRight ? ROAD_FORK_FROM_RIGHT : 0);
    segs.push((p) => {
      const d0 = start + (p.x - ax) * dx + (p.z - az) * dz;
      const across = flip * ((p.z - az) * dx - (p.x - ax) * dz);
      const u = secondHalf ? -(ROAD_U_BASE + (length - d0)) : ROAD_U_BASE + d0;
      if (mouth0 !== undefined || mouth1 !== undefined) {
        const sw = surfaceWidth(d0);
        const fromMouth = mouth === mouth0 ? d0 : length - d0;
        const blend = mouth ? Math.max(0, Math.min(1, 1 - fromMouth / mouthTaper)) : 0;
        const pitch = laneWidth + ((mouth?.laneWidth ?? laneWidth) - laneWidth) * blend;
        return [u, across + sw / 2, ROAD_FORK_WIDTH - sw, layout + pitch, code];
      }
      return [u, across + widthAt(d0) / 2, ex, ey, code];
    });
  }
  const breaks = pts.flatMap((p, i) => (cuts.some((d) => Math.abs(p.d - d) <= 1e-3) ? [i] : []));
  return { c: pts.map((p) => p.c), half: pts.map((p) => surfaceWidth(p.d) / 2), d: pts.map((p) => p.d), segs, breaks };
}

/**
 * A railway track: each segment's vertices carry u along the line (metres from its start) and v
 * across it, with a mode for WORLD_FS trackAt or railsAt.
 */
export function trackSegs(pts: { e: P2 }[], mode: 'ballast' | 'sleepers' | 'rails' = 'ballast'): VertexAttr[] {
  return surfaceSegs(pts, TRACK_EDGE, mode === 'rails' ? 1 : 0, mode === 'sleepers' ? 1 : 0);
}

export function apronServiceSegs(pts: { e: P2 }[], half: number, oneway: boolean): VertexAttr[] {
  return surfaceSegs(pts, APRON_ROAD_PAINT.EDGE, half, oneway ? 0 : 1);
}

export function timberDeckSegs(pts: { e: P2 }[]): VertexAttr[] {
  return surfaceSegs(pts, 0, 0, TIMBER_DECK_UV);
}

/** Keep the road frame for pooling and fractures. Parking aisles share the lot's undirected surface. */
export function roadSurfaceSegs(pts: { e: P2 }[], ramp: number, width: number, seed: number, service?: string): VertexAttr[] | undefined {
  if (service === 'parking_aisle' || !isHardSurface(ramp)) return undefined;
  const id = ramp & PAYLOAD_MASK;
  if (id === MAT.AIRFIELD_ASPHALT || id === MAT.AIRFIELD_CONCRETE) return undefined;
  return surfaceSegs(pts, 0, width, ROAD_SURFACE_UV, seed * 1024);
}

function surfaceSegs(pts: { e: P2 }[], edgeX: number, edgeY: number, surface: number, u0 = 0): VertexAttr[] {
  const segs: VertexAttr[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i].e, [bx, bz] = pts[i + 1].e;
    const len = Math.hypot(bx - ax, bz - az) || 1;
    const dx = (bx - ax) / len, dz = (bz - az) / len, start = u0;
    segs.push((p) => [start + (p.x - ax) * dx + (p.z - az) * dz, (p.z - az) * dx - (p.x - ax) * dz, edgeX, edgeY, surface]);
    u0 += len;
  }
  return segs;
}
