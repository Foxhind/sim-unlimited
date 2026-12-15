/**
 * What carries a lifted road (road-levels.ts): under a bridge its slab, parapets and piers, under
 * an approach its embankment. The deck itself is the road's ribbon (osm-mesher); this is the body
 * below and beside it, built from the deck's centre line.
 */
import { colourOf, ELEVATED_SURFACE_FLAG, GROUND_SURFACE_RGB, RAMP, TIMBER_RAILING } from '../engine/palette';
import { WINDOW_ATTR_FLOATS } from './building-mesher';
import { pushPrism } from './mast-mesher';
import type { PackedMesh } from './mesh-buffers';
import type { OsmArea, OsmLine } from './osm-types';

/** the slab under the deck */
export const SLAB_THICK_M = 1;
/** the parapets on the deck's edges */
export const PARAPET_M = 0.9;
export const PARAPET_THICK_M = 0.3;
const TIMBER_SLAB_M = 0.08;
const TIMBER_PIER_M = 0.16;
const TIMBER_PIER_SPACING_M = 6;
const TIMBER_BRACE_M = 0.12;
const TIMBER_BRACE_MIN_CLEAR_M = 2.5;
const TIMBER_RAMP = colourOf(GROUND_SURFACE_RGB.wood);
const JOINT_PIER_LENGTH_M = 1;
const JOINT_MAX_STEP_M = 0.5;
/** a pier every this far along the way (from the way's start: the same in every tile) */
export const PIER_SPACING_M = 30;
/** no pier where the slab is lower over the ground than this */
export const PIER_MIN_CLEAR_M = 2.5;
/** a pier's size along the way, and across it as a share of the deck's half width */
const PIER_LENGTH_M = 1;
const PIER_WIDTH = 0.6;
/** piers and slopes reach this far into the ground */
const FOOT_M = 1;
/**
 * a parapet stands only on an open edge: none where another bridge's deck of its layer lies within
 * GAP_M out of it, about as high (the tracks of a viaduct, a bridge's carriageways, cycleways and
 * pavements, each mapped as its own way); the gap between the two decked over, one surface
 */
export const SHARED_DECK = { GAP_M: 4, STEP_M: 0.5, RISE_M: 1.5, PIECE_M: 4 } as const;
/** extra space for the kerb and verge between a carriageway and its separately mapped sidewalk */
export const SHARED_WALKWAY_GAP_M = 6;
/** a deck's edge at a bend or a joint lies at most this many half widths from the node (a mitre, cut short at a sharp turn) */
export const MITRE_LIMIT = 2.5;
/** where an embankment's stretches meet: the slope swept round in steps of at most this, radians */
const JOINT_STEP = Math.PI / 8;
/** the cap over a swept corner, and a structure's own top, lie this far under the deck (its ribbon) */
const CAP_M = 0.03;
/** A pole or cantilever owned by this tile can reach past its edge. */
const SOFFIT_REACH_M = 7;
/** Leave an opening between the parapets even on narrow mapped stairs. */
const edgeInset = (half: number, inset: number): number => Math.min(inset, half * 0.4);
/** an embankment's slope: this far out for a metre down */
export const SLOPE = 1.5;

export interface DeckStation {
  /** metres from the start of the way */
  d: number;
  x: number;
  z: number;
  /** the deck's top on the centre line, and the ground under it, under the left and the right edge, m */
  y: number;
  ground: number;
  groundL: number;
  groundR: number;
  /** unit vector to the left of the way's direction */
  nx: number;
  nz: number;
  half: number;
  /**
   * the deck's edges here in plan (x, z), left and right, and the parapets' inner edges: where the
   * way bends or meets others (deckJoint), the edges of the stretches met; else square to the way,
   * `half` out
   */
  l?: [number, number];
  r?: [number, number];
  li?: [number, number];
  ri?: [number, number];
  /** Asymmetric left and right widths when a mapped outline extends the slab. */
  outlineWidths?: [number, number];
}

export interface DeckRun {
  stations: DeckStation[];
  /** Source way tags, shared with its props. */
  owner?: OsmLine['tags'];
  /** a bridge: slab, parapets and piers; else an embankment */
  bridge: boolean;
  /**
   * a bridge that stands on walls, not piers (a footbridge's ramp or steps): its sides straight down
   * into the ground, nothing under it
   */
  solid?: boolean;
  /** Suspended slab depth in metres, when the structure has a known section. */
  slabDepth?: number;
  /**
   * a bridge: whether its first and its last station is a node other decks meet it at (its edges
   * there theirs too: deckJoint): no cut end there, the deck closed to the node instead
   */
  joined?: [boolean, boolean];
  /** a bridge: a top of its own just under the deck's ribbon (what a ribbon's round end leaves open at a corner) */
  cap?: boolean;
  /** face colour of the embankment's slopes */
  earth: number;
  /** the embankment's slope, this far out for a metre down (default SLOPE; 0: walls straight down) */
  slope?: number;
  /** the ground at a point (world metres): where an embankment's slope meets it (else the ground under the deck's edge) */
  groundAt?: (x: number, z: number) => number;
  /** No pier stands on a crossing beneath the bridge. Joined decks can be ignored at their joint. */
  blocked?: (x: number, z: number, joined?: ReadonlySet<OsmLine['tags']>) => boolean;
  /** The way's layer, used when there is no shared deck profile. */
  layer?: number;
  /** the same profile joins the runs of one deck, including its separately mapped sidewalks */
  group?: object;
  /** Mapped bridge outline attached to the way at both ends. */
  outline?: OsmArea;
  /**
   * whether its first and its last station is where the tile's edge cuts the way (the neighbour
   * tile builds the rest): a deck beside it is decked over to it a little past there too
   */
  cut?: [boolean, boolean];
  /** Metres of the cut stretches continuing outside the tile, for clearance checks. */
  overhang?: [number, number];
  /**
   * a deck level across (a way with a height of its own, a straight bridge: osm-mesher levelDeck):
   * its ribbon is at the centre line's height edge to edge, and so are the slab and the parapets
   * (else each edge lies as far over the ground under it as the centre line does)
   */
  level?: boolean;
}

type V3 = [number, number, number];

export function isTimberBridge(tags?: OsmLine['tags'], outline?: OsmArea['tags']): boolean {
  const material = bridgeMaterial(tags, outline);
  return material === 'wood' || material === 'timber' || material === 'log';
}

function bridgeMaterial(tags?: OsmLine['tags'], outline?: OsmArea['tags']): string | undefined {
  return tags?.['bridge:material'] ?? outline?.['bridge:material'] ?? outline?.material ?? tags?.material ?? tags?.surface;
}

// Rank material classes for shared supports. Unspecified bridges use concrete.
function supportMaterial(run: DeckRun): { rank: number; ramp: number } {
  if (isTimberBridge(run.owner, run.outline?.tags)) return { rank: 0, ramp: TIMBER_RAMP };
  const material = bridgeMaterial(run.owner, run.outline?.tags);
  if (material === 'stone' || material === 'brick' || material === 'masonry') {
    return { rank: 1, ramp: material === 'brick' ? RAMP.BRICK : RAMP.ROCK };
  }
  if (material === 'steel' || material === 'iron' || material === 'metal') {
    return { rank: 3, ramp: colourOf(GROUND_SURFACE_RGB.metal) };
  }
  return { rank: 2, ramp: RAMP.CONCRETE };
}

interface BraceSupport {
  x: number;
  z: number;
  top: number;
  ground: number;
}

/** `a` with `b` put in before its element `at` */
export function insertAt<T extends Float32Array | Uint32Array>(a: T, b: T, at: number): T {
  const out = new (a.constructor as new (n: number) => T)(a.length + b.length);
  out.set(a.subarray(0, at));
  out.set(b, at);
  out.set(a.subarray(at), at + b.length);
  return out;
}

export interface JointLeg {
  /** unit direction away from the node (x, z) */
  dir: [number, number];
  half: number;
}

/**
 * Where decks meet at a node (a bend of one way: two legs; a bridge's end and its ramps: more): the
 * corner of each leg's edge with its neighbour's that faces it, the two edges' lines met (a mitre),
 * no further from the node than MITRE_LIMIT of the wider half. Per leg its corner to the left and
 * to the right of its direction away from the node, each shared with the neighbour on that side: the
 * decks tile the joint, no gap and no overlap. `inset` moves every edge in (a parapet's inner face).
 * A leg alone ends square.
 */
export function deckJoint(node: [number, number], legs: ReadonlyArray<JointLeg>, inset = 0): Array<{ l: [number, number]; r: [number, number] }> {
  const TAU = 2 * Math.PI;
  // left of a direction (x east, z south): as a station's normal
  const left = (d: [number, number]): [number, number] => [d[1], -d[0]];
  /** the angle from leg a round to leg b, turning to a's left, 0..2π */
  const turn = (a: JointLeg, b: JointLeg): number => {
    const n = left(a.dir);
    const t = Math.atan2(b.dir[0] * n[0] + b.dir[1] * n[1], b.dir[0] * a.dir[0] + b.dir[1] * a.dir[1]);
    return t <= 1e-9 ? t + TAU : t;
  };
  /** the corner of leg a's edge on `side` (1 left, −1 right) with leg b's edge facing it */
  const corner = (a: JointLeg, b: JointLeg | undefined, side: 1 | -1): [number, number] => {
    const na = left(a.dir), ha = a.half - edgeInset(a.half, inset);
    const own: [number, number] = [node[0] + na[0] * ha * side, node[1] + na[1] * ha * side];
    if (!b) return own;
    const nb = left(b.dir), hb = b.half - edgeInset(b.half, inset);
    const den = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
    const opposite = a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] < 0;
    const mid: [number, number] = [node[0] + (na[0] * ha - nb[0] * hb) * side / 2, node[1] + (na[1] * ha - nb[1] * hb) * side / 2];
    if (Math.abs(den) < 1e-3) return opposite ? mid : own;
    // a's edge: node + na·ha·side + t·a.dir; b's, on its other side: node − nb·hb·side + u·b.dir
    const ex = -nb[0] * hb * side - na[0] * ha * side, ez = -nb[1] * hb * side - na[1] * ha * side;
    const t = (ex * b.dir[1] - ez * b.dir[0]) / den;
    let x = na[0] * ha * side + a.dir[0] * t, z = na[1] * ha * side + a.dir[1] * t;
    const len = Math.hypot(x, z), max = MITRE_LIMIT * Math.max(ha, hb);
    if (len > max && len > 0) {
      // A nearly straight joint between unequal widths can have an intersection far along the deck.
      if (opposite) return mid;
      x *= max / len;
      z *= max / len;
    }
    return [node[0] + x, node[1] + z];
  };
  return legs.map((a) => {
    let lb: JointLeg | undefined, rb: JointLeg | undefined, lt = Infinity, rt = -Infinity;
    for (const b of legs) {
      if (b === a) continue;
      const t = turn(a, b);
      if (t < lt) { lt = t; lb = b; }
      if (t > rt) { rt = t; rb = b; }
    }
    return { l: corner(a, lb, 1), r: corner(a, rb, -1) };
  });
}

/** pos + normal (6 floats a vertex) and a face colour a vertex, like every world mesh */
export function buildDecks(runs: DeckRun[], onSoffit?: (a: V3, b: V3, c: V3, owner?: OsmLine['tags']) => void): PackedMesh {
  const verts: number[] = [];
  const ramps: number[] = [];
  const railPanels: { first: number; from: number; to: number }[] = [];
  /** a flat-shaded triangle; its normal turned towards `out` */
  const tri = (a: V3, b: V3, c: V3, out: V3, ramp: number): void => {
    let nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    let ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    let nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    const s = (nx * out[0] + ny * out[1] + nz * out[2] < 0 ? -1 : 1) / len;
    nx *= s; ny *= s; nz *= s;
    for (const p of [a, b, c]) {
      verts.push(p[0], p[1], p[2], nx, ny, nz);
      ramps.push(ramp);
    }
  };
  const quad = (a: V3, b: V3, c: V3, d: V3, out: V3, ramp: number): void => {
    tri(a, b, c, out, ramp);
    tri(a, c, d, out, ramp);
  };
  const braceBay = (a: BraceSupport, b: BraceSupport, run: DeckRun): void => {
    if (Math.min(a.top - a.ground, b.top - b.ground) < TIMBER_BRACE_MIN_CLEAR_M) return;
    const rise = Math.min(a.top - a.ground, b.top - b.ground, TIMBER_PIER_SPACING_M) - 0.6;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 0.5) return;
    const steps = Math.ceil(length / 0.75);
    for (const [low, high] of [[a, b], [b, a]] as const) {
      const start: V3 = [low.x, low.top - 0.25 - rise, low.z];
      const end: V3 = [high.x, high.top - 0.25, high.z];
      let clear = true;
      for (let i = 1; i < steps && clear; i++) {
        const f = i / steps;
        const x = start[0] + (end[0] - start[0]) * f, z = start[2] + (end[2] - start[2]) * f;
        const y = start[1] + (end[1] - start[1]) * f;
        clear = !run.blocked?.(x, z) && y > (run.groundAt?.(x, z) ?? -Infinity) + TIMBER_BRACE_M;
      }
      if (clear) pushPrism(verts, ramps, TIMBER_RAMP, start, end, TIMBER_BRACE_M);
    }
  };
  const jointSupports = new Set<DeckStation>();
  const endpoints = new Map<string, Array<{ run: DeckRun; station: DeckStation; next: DeckStation }>>();
  for (const run of runs) {
    const st = run.stations, last = st.length - 1;
    if (!run.bridge || last < 1) continue;
    for (const [index, next, end] of [[0, 1, 0], [last, last - 1, 1]] as const) {
      if (run.cut?.[end]) continue;
      const station = st[index];
      const key = `${Math.round(station.x * 1000)},${Math.round(station.z * 1000)}`;
      const group = endpoints.get(key) ?? [];
      group.push({ run, station, next: st[next] });
      endpoints.set(key, group);
    }
  }
  for (const group of endpoints.values()) {
    if (group.length < 2) continue;
    const levels: typeof group[] = [];
    for (const end of group.sort((a, b) => a.station.y - b.station.y)) {
      const level = levels.at(-1);
      if (level && end.station.y - level[0].station.y <= JOINT_MAX_STEP_M) level.push(end);
      else levels.push([end]);
    }
    for (const level of levels) {
      const sorted = level.map((end) => ({ ...end, material: supportMaterial(end.run) }))
        .sort((a, b) => b.material.rank - a.material.rank || b.station.half - a.station.half);
      const { run, station: s, next, material } = sorted[0];
      if (sorted.at(-1)!.material.rank === material.rank) continue;
      const length = Math.hypot(next.x - s.x, next.z - s.z);
      if (length < 1e-6) continue;
      const top = level[0].station.y - CAP_M;
      if (top - s.ground < 0.25) continue;
      const dx = (next.x - s.x) / length, dz = (next.z - s.z) / length;
      const width = Math.max(...level.map(({ station }) => station.half)) * 0.9;
      const halfLength = JOINT_PIER_LENGTH_M / 2;
      const corners: V3[] = [
        [s.x - dz * width - dx * halfLength, top, s.z + dx * width - dz * halfLength],
        [s.x - dz * width + dx * halfLength, top, s.z + dx * width + dz * halfLength],
        [s.x + dz * width + dx * halfLength, top, s.z - dx * width + dz * halfLength],
        [s.x + dz * width - dx * halfLength, top, s.z - dx * width - dz * halfLength],
      ];
      const joined = new Set(level.flatMap(({ run }) => run.owner ? [run.owner] : []));
      if (run.blocked?.(s.x, s.z, joined) || corners.some(([x, , z]) => run.blocked?.(x, z, joined))) continue;
      const foot = Math.min(s.ground, s.groundL, s.groundR, ...corners.map(([x, , z]) => run.groundAt?.(x, z) ?? s.ground)) - FOOT_M;
      const outs: V3[] = [[-dz, 0, dx], [dx, 0, dz], [dz, 0, -dx], [-dx, 0, -dz]];
      for (let k = 0; k < corners.length; k++) {
        const a = corners[k], b = corners[(k + 1) % corners.length];
        quad([a[0], foot, a[2]], [b[0], foot, b[2]], b, a, outs[k], material.ramp);
      }
      for (const end of level) jointSupports.add(end.station);
    }
  }

  const beside = besideDeck(runs);
  for (const [ri, run] of runs.entries()) {
    const st = run.stations;
    if (st.length < 2) continue;
    /** a point `u` metres left of the centre line at station s, at height y */
    const at = (s: DeckStation, u: number, y: number): V3 => [s.x + s.nx * u, y, s.z + s.nz * u];
    /** the deck's top at an edge: a level deck's at the centre line's, else as far over the ground there as on the centre line */
    const edgeY = (s: DeckStation, side: 1 | -1): number => (run.level ? s.y : s.y - s.ground + (side === 1 ? s.groundL : s.groundR));
    /** the deck's edge at station s on `side`, or the parapet's inner edge there, at height y */
    const edge = (s: DeckStation, side: 1 | -1, y: number, inner = false): V3 => {
      const p = inner ? (side === 1 ? s.li : s.ri) : side === 1 ? s.l : s.r;
      return p ? [p[0], y, p[1]] : at(s, (s.half - (inner ? edgeInset(s.half, PARAPET_THICK_M) : 0)) * side, y);
    };
    /** the ground under that edge, FOOT_M into it: a wall's foot */
    const footAt = (s: DeckStation, side: 1 | -1): number => {
      const p = edge(s, side, 0);
      return Math.min(run.groundAt ? run.groundAt(p[0], p[2]) : side === 1 ? s.groundL : s.groundR, edgeY(s, side)) - FOOT_M;
    };
    const along = (a: DeckStation, b: DeckStation): V3 => {
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      return [(b.x - a.x) / l, 0, (b.z - a.z) / l];
    };

    if (run.bridge) {
      const timber = isTimberBridge(run.owner, run.outline?.tags);
      const slabDepth = timber ? TIMBER_SLAB_M : run.slabDepth ?? SLAB_THICK_M;
      // A suspended slab and its parapets receive lamps at deck height, like the road ribbon.
      const lighting = run.solid ? 0 : ELEVATED_SURFACE_FLAG;
      const wood = (TIMBER_RAMP | lighting) >>> 0;
      const c = timber && !run.solid ? wood : (RAMP.CONCRETE | lighting) >>> 0;
      const soffit = (a: V3, b: V3, c0: V3, d?: V3) => {
        tri(a, b, c0, [0, -1, 0], c);
        onSoffit?.(a, b, c0, run.owner);
        if (d) {
          tri(a, c0, d, [0, -1, 0], c);
          onSoffit?.(a, c0, d, run.owner);
        }
      };
      /** the bottom of the deck's side at station s: its slab's, or a wall's foot in the ground */
      const under = (s: DeckStation, side: 1 | -1): number => (run.solid ? footAt(s, side) : edgeY(s, side) - slabDepth);
      for (let i = 0; i + 1 < st.length; i++) {
        const a = st[i], b = st[i + 1];
        const t = along(a, b);
        for (const side of [1, -1] as const) {
          const ya = edgeY(a, side), yb = edgeY(b, side);
          // out from this stretch (its own normal: a station's at a joint points anywhere)
          const n: V3 = [t[2] * side, 0, -t[0] * side];
          // in pieces: a parapet only where no other deck lies beside the edge
          const ea = edge(a, side, 0), eb = edge(b, side, 0), ia = edge(a, side, 0, true), ib = edge(b, side, 0, true);
          const ua = under(a, side), ub = under(b, side);
          const pieces = Math.max(1, Math.ceil(Math.hypot(eb[0] - ea[0], eb[2] - ea[2]) / SHARED_DECK.PIECE_M));
          const lerp = (p: V3, q: V3, f: number, y: number): V3 => [p[0] + (q[0] - p[0]) * f, y, p[2] + (q[2] - p[2]) * f];
          const flags = Array.from({ length: pieces }, (_, k) => {
            const fm = (k + 0.5) / pieces, mid = lerp(ea, eb, fm, 0);
            return !!beside(ri, mid[0], mid[2], n, ya + (yb - ya) * fm);
          });
          // the gap to the deck beside it decked over (from the one of the two first in `runs`), a
          // hair under the ribbons, with its underside; where only one end of a piece reaches it, a
          // triangle
          const hits = Array.from({ length: pieces + 1 }, (_, k) => {
            const f = k / pieces, p = lerp(ea, eb, f, 0), h = beside(ri, p[0], p[2], n, ya + (yb - ya) * f);
            return h && h.run > ri ? { ...h, p, y: ya + (yb - ya) * f } : undefined;
          });
          for (let k = 0; k < pieces; k++) {
            const h0 = hits[k], h1 = hits[k + 1];
            if (!h0 && !h1) continue;
            const ring: Array<[V3, number]> = [];
            const own = (h: NonNullable<typeof h0>): [V3, number] => [h.p, h.y];
            const far = (h: NonNullable<typeof h0>): [V3, number] => [[h.p[0] + n[0] * h.d, 0, h.p[2] + n[2] * h.d], h.top];
            if (h0) ring.push(own(h0)); else ring.push([lerp(ea, eb, k / pieces, 0), ya + (yb - ya) * (k / pieces)]);
            if (h1) ring.push(own(h1), far(h1)); else ring.push([lerp(ea, eb, (k + 1) / pieces, 0), ya + (yb - ya) * ((k + 1) / pieces)]);
            if (h0) ring.push(far(h0));
            const top = ring.map(([p, y]): V3 => [p[0], y - CAP_M, p[2]]), bottom = ring.map(([p, y]): V3 => [p[0], y - slabDepth, p[2]]);
            if (top.length === 4) {
              quad(top[0], top[1], top[2], top[3], [0, 1, 0], c);
              soffit(bottom[0], bottom[1], bottom[2], bottom[3]);
            } else {
              tri(top[0], top[1], top[2], [0, 1, 0], c);
              soffit(bottom[0], bottom[1], bottom[2]);
            }
          }
          // the pieces alike in spans
          for (let k0 = 0; k0 < pieces;) {
            let k1 = k0 + 1;
            while (k1 < pieces && flags[k1] === flags[k0]) k1++;
            const f0 = k0 / pieces, f1 = k1 / pieces, shared = flags[k0];
            k0 = k1;
            const y0 = ya + (yb - ya) * f0, y1 = ya + (yb - ya) * f1;
            const u0 = ua + (ub - ua) * f0, u1 = ua + (ub - ua) * f1;
            // The slab's side includes the solid parapet only on open edges.
            const top = shared || timber ? 0 : PARAPET_M;
            quad(lerp(ea, eb, f0, u0), lerp(ea, eb, f1, u1), lerp(ea, eb, f1, y1 + top), lerp(ea, eb, f0, y0 + top), n, c);
            if (shared) continue;
            if (timber) {
              // The same cutout as a fence, with a strip on top to keep the handrail visible from above.
              const insetA = Math.max(TIMBER_RAILING.DEPTH_M, edgeInset(a.half, PARAPET_THICK_M));
              const insetB = Math.max(TIMBER_RAILING.DEPTH_M, edgeInset(b.half, PARAPET_THICK_M));
              const point = (f: number, height: number, inset: number): V3 => {
                const y = ya + (yb - ya) * f + height;
                return lerp(lerp(ea, ia, inset / insetA, y), lerp(eb, ib, inset / insetB, y), f, y);
              };
              const mid = TIMBER_RAILING.DEPTH_M / 2;
              const first = ramps.length;
              quad(point(f0, 0, mid), point(f1, 0, mid), point(f1, PARAPET_M, mid), point(f0, PARAPET_M, mid), n, wood);
              if (ramps.length === first + 6) {
                const length = b.d - a.d;
                // Keep the post phase across bends and tile cuts.
                railPanels.push({ first, from: a.d + length * f0, to: a.d + length * f1 });
              }
              quad(point(f0, PARAPET_M, 0), point(f1, PARAPET_M, 0), point(f1, PARAPET_M, TIMBER_RAILING.DEPTH_M),
                point(f0, PARAPET_M, TIMBER_RAILING.DEPTH_M), [0, 1, 0], wood);
              continue;
            }
            quad(lerp(ea, eb, f0, y0 + PARAPET_M), lerp(ea, eb, f1, y1 + PARAPET_M), lerp(ia, ib, f1, y1 + PARAPET_M), lerp(ia, ib, f0, y0 + PARAPET_M), [0, 1, 0], c);
            quad(lerp(ia, ib, f0, y0), lerp(ia, ib, f1, y1), lerp(ia, ib, f1, y1 + PARAPET_M), lerp(ia, ib, f0, y0 + PARAPET_M), [-n[0], 0, -n[2]], c);
          }
        }
        // the slab's underside
        if (!run.solid) soffit(edge(a, 1, under(a, 1)), edge(b, 1, under(b, 1)), edge(b, -1, under(b, -1)), edge(a, -1, under(a, -1)));
        // its own top, just under the ribbon
        if (run.cap) quad(edge(a, 1, edgeY(a, 1) - CAP_M), edge(b, 1, edgeY(b, 1) - CAP_M), edge(b, -1, edgeY(b, -1) - CAP_M), edge(a, -1, edgeY(a, -1) - CAP_M), [0, 1, 0], c);
      }
      // its ends
      for (const [s, o, k] of [[st[0], st[1], 0], [st[st.length - 1], st[st.length - 2], 1]] as const) {
        const out: V3 = along(o, s);
        const l = edge(s, 1, edgeY(s, 1)), r = edge(s, -1, edgeY(s, -1));
        if (run.joined?.[k]) {
          // at a joint: closed to the node, between its two corners (the decks met there fill the rest)
          const node = (y: number): V3 => [s.x, y, s.z];
          if (run.cap) tri(edge(s, 1, l[1] - CAP_M), node(s.y - CAP_M), edge(s, -1, r[1] - CAP_M), [0, 1, 0], c);
          if (run.solid) {
            // walls under it from each corner to the node: what stands under the end of a slab met here
            const foot = Math.min(footAt(s, 1), footAt(s, -1));
            quad(edge(s, 1, foot), node(foot), node(s.y - CAP_M), edge(s, 1, l[1] - CAP_M), out, c);
            quad(node(foot), edge(s, -1, foot), edge(s, -1, r[1] - CAP_M), node(s.y - CAP_M), out, c);
          } else soffit(edge(s, 1, under(s, 1)), node(s.y - slabDepth), edge(s, -1, under(s, -1)));
          continue;
        }
        const overhang = run.overhang?.[k] ?? 0;
        if (onSoffit && !run.solid && overhang > 0) {
          const reach = Math.min(SOFFIT_REACH_M, overhang) / Math.max(1e-6, Math.hypot(s.x - o.x, s.z - o.z));
          const past = (a: V3, b: V3): V3 => [
            a[0] + (a[0] - b[0]) * reach, a[1] + (a[1] - b[1]) * reach, a[2] + (a[2] - b[2]) * reach,
          ];
          const a = edge(s, 1, under(s, 1)), b = edge(s, -1, under(s, -1));
          const c0 = past(a, edge(o, 1, under(o, 1))), d = past(b, edge(o, -1, under(o, -1)));
          onSoffit(a, b, d, run.owner);
          onSoffit(a, d, c0, run.owner);
        }
        // a cut end: the slab's (a wall's) face
        quad(l, r, edge(s, -1, under(s, -1)), edge(s, 1, under(s, 1)), out, c);
        if (timber) continue;
        // and each parapet's end over it (where the edge has one: open, not beside another deck)
        for (const side of [1, -1] as const) {
          const y = edgeY(s, side);
          const e = edge(s, side, 0), ins = along(s, o);
          // a little way in from the end, out from the edge
          const n: V3 = side === 1 ? [s.nx, 0, s.nz] : [-s.nx, 0, -s.nz];
          if (beside(ri, e[0] + ins[0] * 0.5, e[2] + ins[2] * 0.5, n, y)) continue;
          quad(edge(s, side, y), edge(s, side, y, true), edge(s, side, y + PARAPET_M, true), edge(s, side, y + PARAPET_M), out, c);
        }
      }
      if (run.solid) continue;
      // piers
      const spacing = timber ? TIMBER_PIER_SPACING_M : PIER_SPACING_M;
      const first = Math.ceil((st[0].d - 1e-6) / spacing) * spacing;
      let previousSupports: Array<BraceSupport | undefined> = [];
      let i = 0;
      for (let d = first; d <= st[st.length - 1].d + 1e-6; d += spacing) {
        if ((jointSupports.has(st[0]) && d - st[0].d <= JOINT_PIER_LENGTH_M / 2) ||
            (jointSupports.has(st[st.length - 1]) && st[st.length - 1].d - d <= JOINT_PIER_LENGTH_M / 2)) {
          previousSupports = [];
          continue;
        }
        while (i + 2 < st.length && st[i + 1].d < d) i++;
        const a = st[i], b = st[i + 1];
        const f = b.d > a.d ? Math.max(0, Math.min(1, (d - a.d) / (b.d - a.d))) : 0;
        const mix = (k: 'x' | 'z' | 'y' | 'ground' | 'groundL' | 'groundR' | 'half') => a[k] + (b[k] - a[k]) * f;
        const x = mix('x'), z = mix('z'), under = mix('y') - slabDepth;
        const centreGround = mix('ground'), leftGround = mix('groundL'), rightGround = mix('groundR');
        if (!timber && under - centreGround <= PIER_MIN_CLEAR_M) continue;
        const t = along(a, b), half = mix('half');
        const w = timber ? Math.min(half, TIMBER_PIER_M / 2) : half * PIER_WIDTH;
        const h = timber ? TIMBER_PIER_M / 2 : PIER_LENGTH_M / 2;
        // the four corners: left-back, left-front, right-front, right-back
        const corner = (u: number, v: number, y: number): V3 => [x + a.nx * u + t[0] * v, y, z + a.nz * u + t[2] * v];
        const ring: [number, number][] = [[w, -h], [w, h], [-w, h], [-w, -h]];
        const outs: V3[] = [[a.nx, 0, a.nz], t, [-a.nx, 0, -a.nz], [-t[0], 0, -t[2]]];
        const offsets = timber && half > 3 * w ? [-half + 2 * w, half - 2 * w] : [0];
        const supports: Array<BraceSupport | undefined> = [];
        for (const offset of offsets) {
          const pier = (u: number, v: number, y: number) => corner(offset + u, v, y);
          const [px, , pz] = pier(0, 0, 0);
          const edgeGround = offset > 0 ? leftGround : rightGround;
          const groundAtPier = half > 1e-6 ? centreGround + (edgeGround - centreGround) * Math.abs(offset) / half : centreGround;
          const top = timber && !run.level ? under + groundAtPier - centreGround : under;
          const ground = timber ? run.groundAt?.(px, pz) ?? groundAtPier : Math.min(centreGround, leftGround, rightGround);
          if (timber && top - ground <= TIMBER_PIER_M) continue;
          const foot = ground - FOOT_M;
          // Keep the whole foot clear of roads crossing under the bridge.
          const blocked = (u: number, v: number) => {
            const [px, , pz] = pier(u, v, 0);
            return run.blocked?.(px, pz);
          };
          if (run.blocked && (blocked(0, 0) || ring.some(([u, v]) => blocked(u, v)))) continue;
          if (timber) {
            const index = Math.sign(offset) + 1;
            const support = { x: px, z: pz, top, ground };
            supports[index] = support;
            const previous = previousSupports[index];
            if (previous) braceBay(previous, support, run);
          }
          for (let k = 0; k < 4; k++) {
            const [u0, v0] = ring[k], [u1, v1] = ring[(k + 1) % 4];
            quad(pier(u0, v0, foot), pier(u1, v1, foot), pier(u1, v1, top), pier(u0, v0, top), outs[k], timber ? TIMBER_RAMP : RAMP.CONCRETE);
          }
        }
        previousSupports = supports;
      }
      continue;
    }

    // an embankment: each stretch of the deck a prism of its own, square to it (a station's normal
    // at a switchback, from its neighbours, points anywhere: the slopes crossed), its slopes from
    // the deck's edges down to the ground and FOOT_M into it; round where the stretches meet
    const slope = run.slope ?? SLOPE;
    const earth = run.earth;
    type Dir = [number, number];
    /** a point `u` metres from station s's centre line along `n`, at height y */
    const off = (s: DeckStation, n: Dir, u: number, y: number): V3 => [s.x + n[0] * u, y, s.z + n[1] * u];
    /** the deck's edge on `side` at station s, square to n */
    const top = (s: DeckStation, n: Dir, side: 1 | -1): V3 => off(s, n, s.half * side, edgeY(s, side));
    /** where the slope from that edge meets the ground (as sampled there, never higher than at the edge), FOOT_M under it */
    const toe = (s: DeckStation, n: Dir, side: 1 | -1): V3 => {
      const y = edgeY(s, side), gEdge = side === 1 ? s.groundL : s.groundR;
      let g = gEdge;
      if (run.groundAt) {
        const p = off(s, n, (s.half + slope * Math.max(0, y - gEdge)) * side, 0);
        g = Math.min(g, run.groundAt(p[0], p[2]));
      }
      const foot = Math.min(g, y) - FOOT_M;
      return off(s, n, (s.half + slope * (y - foot)) * side, foot);
    };
    /** the face's outward side: away from the centre line, and up as far as the slope leans */
    const outward = (n: Dir, side: 1 | -1): V3 => [n[0] * side, slope > 0 ? 0.5 : 0, n[1] * side];
    // the stretches with a length, each with its normal (left of the way's direction)
    const segs: { a: number; b: number; n: Dir; t: Dir }[] = [];
    for (let i = 0; i + 1 < st.length; i++) {
      const dx = st[i + 1].x - st[i].x, dz = st[i + 1].z - st[i].z, l = Math.hypot(dx, dz);
      if (l < 1e-6) continue;
      segs.push({ a: i, b: i + 1, n: [dz / l, -dx / l], t: [dx / l, dz / l] });
    }
    if (!segs.length) continue;
    for (const g of segs) {
      const a = st[g.a], b = st[g.b];
      for (const side of [1, -1] as const) quad(top(a, g.n, side), top(b, g.n, side), toe(b, g.n, side), toe(a, g.n, side), outward(g.n, side), earth);
    }
    // where two stretches meet: on each side the slope swept round the station from the one's normal
    // to the other's (outside a bend it closes the gap; inside, it lies within the two prisms), and
    // a cap just under the deck (a ribbon bevelled at a switchback leaves the swept corner open)
    for (let k = 0; k + 1 < segs.length; k++) {
      const p = segs[k], q = segs[k + 1], s = st[p.b];
      const turn = Math.atan2(p.t[0] * q.t[1] - p.t[1] * q.t[0], p.t[0] * q.t[0] + p.t[1] * q.t[1]);
      const steps = Math.ceil(Math.abs(turn) / JOINT_STEP);
      if (!steps) continue;
      const rot = (n: Dir, f: number): Dir => {
        const c = Math.cos(turn * f), sn = Math.sin(turn * f);
        return [n[0] * c - n[1] * sn, n[0] * sn + n[1] * c];
      };
      for (const side of [1, -1] as const) {
        const centre: V3 = [s.x, edgeY(s, side) - CAP_M, s.z];
        for (let j = 0; j < steps; j++) {
          const n0 = rot(p.n, j / steps), n1 = rot(p.n, (j + 1) / steps);
          const mid = rot(p.n, (j + 0.5) / steps);
          quad(top(s, n0, side), top(s, n1, side), toe(s, n1, side), toe(s, n0, side), outward(mid, side), earth);
          const t0 = top(s, n0, side), t1 = top(s, n1, side);
          tri(centre, [t0[0], t0[1] - CAP_M, t0[2]], [t1[0], t1[1] - CAP_M, t1[2]], [0, 1, 0], earth);
        }
      }
    }
    // its cut ends (where a bridge's slab takes over, or the tile ends), square to the end stretch
    for (const [s, g, sign] of [[st[segs[0].a], segs[0], -1], [st[segs[segs.length - 1].b], segs[segs.length - 1], 1]] as const) {
      const out: V3 = [g.t[0] * sign, 0, g.t[1] * sign];
      const l = top(s, g.n, 1), r = top(s, g.n, -1), tl = toe(s, g.n, 1), tr = toe(s, g.n, -1);
      quad(tl, l, r, tr, out, earth);
      // down into the ground between the toes, so a slope across the road leaves no gap
      const y = Math.min(tl[1], tr[1]) - FOOT_M;
      quad(tl, tr, [tr[0], y, tr[2]], [tl[0], y, tl[2]], out, earth);
    }
  }
  const mesh: PackedMesh = { vertices: new Float32Array(verts), ramps: new Uint32Array(ramps) };
  if (railPanels.length) {
    const attrs = new Float32Array(ramps.length * WINDOW_ATTR_FLOATS);
    for (const { first, from, to } of railPanels) {
      const bottomA = [from, 0, 1, -PARAPET_M, TIMBER_RAILING.SURFACE];
      const bottomB = [to, 0, 1, -PARAPET_M, TIMBER_RAILING.SURFACE];
      const topB = [to, PARAPET_M, 1, -PARAPET_M, TIMBER_RAILING.SURFACE];
      const topA = [from, PARAPET_M, 1, -PARAPET_M, TIMBER_RAILING.SURFACE];
      attrs.set([...bottomA, ...bottomB, ...topB, ...bottomA, ...topB, ...topA], first * WINDOW_ATTR_FLOATS);
    }
    mesh.attrs = attrs;
  }
  return mesh;
}

/**
 * Another bridge deck of the same layer or group beside a point of run `self`'s edge: the first met going
 * out along `out` within SHARED_DECK.GAP_M, its top within SHARED_DECK.RISE_M of `y` (a viaduct's
 * tracks, a bridge's carriageways and pavements side by side): which run, how far out its edge is,
 * and its top there
 */
function besideDeck(runs: DeckRun[]): (self: number, x: number, z: number, out: V3, y: number) => { run: number; d: number; top: number } | undefined {
  interface Stretch { run: number; a: DeckStation; b: DeckStation; t0: number; t1: number; minX: number; maxX: number; minZ: number; maxZ: number }
  const CELL = 16;
  const grid = new Map<string, Stretch[]>();
  runs.forEach((run, ri) => {
    if (!run.bridge) return;
    const last = run.stations.length - 2;
    for (let i = 0; i <= last; i++) {
      const a = run.stations[i], b = run.stations[i + 1];
      // a stretch at a cut end reaches on past it by SHARED_DECK.GAP_M
      const len = Math.hypot(b.x - a.x, b.z - a.z), past = len > 1e-6 ? SHARED_DECK.GAP_M / len : 0;
      const t0 = i === 0 && run.cut?.[0] ? -past : 0, t1 = i === last && run.cut?.[1] ? 1 + past : 1;
      const [al, ar] = a.outlineWidths ?? [a.half, a.half], [bl, br] = b.outlineWidths ?? [b.half, b.half];
      const h = Math.max(al, ar, bl, br) + (t0 < 0 || t1 > 1 ? SHARED_DECK.GAP_M : 0);
      const st: Stretch = { run: ri, a, b, t0, t1, minX: Math.min(a.x, b.x) - h, maxX: Math.max(a.x, b.x) + h, minZ: Math.min(a.z, b.z) - h, maxZ: Math.max(a.z, b.z) + h };
      for (let cx = Math.floor(st.minX / CELL); cx <= Math.floor(st.maxX / CELL); cx++) {
        for (let cz = Math.floor(st.minZ / CELL); cz <= Math.floor(st.maxZ / CELL); cz++) {
          const k = `${cx},${cz}`;
          const l = grid.get(k);
          if (l) l.push(st); else grid.set(k, [st]);
        }
      }
    }
  });
  /** the deck's top over (x, z) on stretch st, or undefined off it */
  const topOver = (st: Stretch, x: number, z: number): number | undefined => {
    const dx = st.b.x - st.a.x, dz = st.b.z - st.a.z, l2 = dx * dx + dz * dz;
    if (l2 < 1e-9) return undefined;
    const t = ((x - st.a.x) * dx + (z - st.a.z) * dz) / l2;
    if (t < st.t0 || t > st.t1) return undefined;
    const off = ((x - st.a.x) * dz - (z - st.a.z) * dx) / Math.sqrt(l2);
    const side = off >= 0 ? 0 : 1;
    const a = st.a.outlineWidths?.[side] ?? st.a.half, b = st.b.outlineWidths?.[side] ?? st.b.half;
    const half = t < 0 ? a : t > 1 ? b : a + (b - a) * t;
    return Math.abs(off) <= half ? st.a.y + (st.b.y - st.a.y) * t : undefined;
  };
  /** A neighbouring deck over (x, z) about as high as y. */
  const over = (self: number, x: number, z: number, y: number, reach: number): { run: number; top: number } | undefined => {
    const { layer, group } = runs[self];
    for (const st of grid.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? []) {
      if (st.run === self || x < st.minX || x > st.maxX || z < st.minZ || z > st.maxZ) continue;
      const shared = group !== undefined && runs[st.run].group === group;
      if (!shared && (runs[st.run].layer !== layer || reach > SHARED_DECK.GAP_M)) continue;
      const top = topOver(st, x, z);
      if (top !== undefined && Math.abs(top - y) <= SHARED_DECK.RISE_M) return { run: st.run, top };
    }
    return undefined;
  };
  return (self, x, z, out, y) => {
    if (!grid.size) return undefined;
    let miss = 0;
    const limit = runs[self].group ? SHARED_WALKWAY_GAP_M : SHARED_DECK.GAP_M;
    for (let r = SHARED_DECK.STEP_M / 2; ; r = Math.min(r + SHARED_DECK.STEP_M, limit)) {
      const hit = over(self, x + out[0] * r, z + out[2] * r, y, r);
      if (!hit && r === limit) break;
      if (!hit) { miss = r; continue; }
      // its edge between the last point off it and this one on it
      let lo = miss, hi = r, found = hit;
      for (let k = 0; k < 6; k++) {
        const m = (lo + hi) / 2, h = over(self, x + out[0] * m, z + out[2] * m, y, m);
        if (h && h.run === hit.run) { hi = m; found = h; } else lo = m;
      }
      return { run: hit.run, d: hi, top: found.top };
    }
    return undefined;
  };
}
