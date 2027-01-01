/**
 * How high above the ground the roads and railways run: bridges over what they cross, and the
 * approaches to them.
 *
 * A bridge asks for a lift only where it crosses something, by the tags of what is under it (a road
 * or railway LEVEL_M above its surface, including any lift of its own, water WATER_CLEAR_M...).
 * From there the lift falls along the road network at LIFT_GRADE (a path's at PATH_GRADE), on over the ways that join the
 * bridge: the approaches come by themselves, and ways sharing a node share its lift. The roads, the
 * railways and the paths are three networks: steps from a bridge down to the street under it do
 * not pull that street up, nor does a level crossing by a bridge raise the track.
 *
 * The lift is metres above the drawn ground, from geometry and tags alone (or, given the roads'
 * own heights, from those: the clearance between the two surfaces at a crossing), never from the
 * relief, and of nothing further than LIFT_REACH_M along the roads. So every tile that sees the roads
 * LIFT_REACH_M round it (overpass.ts ROAD_REACH_M) gets the same lift at the same point, and the
 * ribbons meet at the tile borders.
 */
import { classifyLine, isTunnel, roadLayer } from './osm-mesher';
import type { LonLat, OsmArea, OsmLine } from './osm-types';
import type { RoadSurface } from './road-pull';
import { isCoveredSidewalk } from './road-net';
import { isWetDock } from './way-styles';
import { SLAB_THICK_M } from './bridge-mesher';

/** a road or railway under a bridge: the deck this far over it; and a level of a stack of bridges */
export const LEVEL_M = 6;
/** Deck height over a ground path: 2.5 m of headroom and an allowance for terrain grading at approaches. */
export const PATH_CROSSING_CLEAR_M = 3.5 + SLAB_THICK_M;
/** over a river, a canal or a water area */
export const WATER_CLEAR_M = 4;
/** over a canal (in a town, under a street) */
export const CANAL_CLEAR_M = 2;
/** over a stream or a brook */
export const STREAM_CLEAR_M = 1.5;
/** the approaches' slope */
export const LIFT_GRADE = 0.08;
/**
 * a path's (not its bridge's): a footbridge's ramp or steps come down at 45°. At a road's grade a
 * ramp ran 75 m from a 6 m bridge, a deck on walls over every drive and path it crossed on its way
 */
export const PATH_GRADE = 1;
/**
 * no lift reaches further than this along the roads: a higher one falls steeper. 90 m: with the
 * road heights' window (road-heights.ts) the ground a tile builds at its border still depends on
 * roads within 150 m of it (overpass.ts ROAD_REACH_M)
 */
export const LIFT_REACH_M = 90;
/** less than this is no lift */
export const LIFT_EPS_M = 0.02;

/** branches leaving a node within this of each other's heading are a fork, radians */
export const FORK_ANGLE = Math.PI / 6;
/** a fork's branches are clear of each other this far apart past their two half widths, m */
const FORK_CLEAR_M = 0.5;
/** a branch keeps the fork's height at most this far from it, m */
export const FORK_PIN_MAX_M = 60;
/** branches whose lifts beside each other differ by more than this go to different heights, m */
const FORK_SPLIT_M = 0.5;
/** a branch leaving the fork's plane climbs at most this steeply, unless it must */
export const FORK_GRADE_MAX = 0.25;
/** how far along a branch its climb is looked for, m */
const FORK_SCAN_M = LIFT_REACH_M + FORK_PIN_MAX_M;
/** a walked branch's points at most this far apart, m */
const FORK_STEP_M = 5;
/** a walk goes on through a node along a way turning less than this from it, radians */
const FORK_ON_TURN = Math.PI / 4;
/** a water area under a bridge holds the lift by points this far apart */
const HOLD_STEP_M = 10;
/** a bridge holds its height between two crossings at most this far apart along it */
const HOLD_GAP_M = LIFT_REACH_M;
const CELL_M = 64;

export interface RoadLevels {
  /** the lift `d` metres from the start of the way (along its points), m; 0 for a way not known */
  liftAt(line: OsmLine, d: number): number;
  /** the highest lift on the way: 0 and it is drawn as ever */
  maxLift(line: OsmLine): number;
  /**
   * The lift of the way with these tags (the same object: a tile's clipped share of a line keeps
   * the whole line's, clip.ts) at the point of it nearest to (x, z)
   */
  liftNear(tags: Record<string, string>, x: number, z: number): number;
  /** whether any way with these tags (the same object) is lifted anywhere */
  liftedTags(tags: Record<string, string>): boolean;
}

const PATHS = new Set(['footway', 'path', 'cycleway', 'bridleway', 'steps']);
const isBridge = (tags: Record<string, string>): boolean => !!tags.bridge && tags.bridge !== 'no';

type XZ = [number, number];

interface LiftRequest {
  d: number;
  req: number;
  below?: { way: Way; d: number };
}

interface Way {
  line: OsmLine;
  p: XZ[];
  /** metres from the start at each point */
  cum: number[];
  half: number;
  level: number;
  stairLanding?: boolean;
  bridge: boolean;
  path: boolean;
  /** the network its lift runs along: roads, railways or paths */
  net: string;
  /** what the way asks for: at `d` metres from its start, `req` metres of lift */
  asks: LiftRequest[];
  /** the graph's nodes along the way, in order */
  stops: { d: number; node: number }[];
}

/** Staircases tagged bridge=yes without a crossing of their own descend at path grade instead of holding deck height. */
const isStepsApproach = (w: Way): boolean => w.line.tags.highway === 'steps' && !w.asks.length;
const pathSlope = (w: Way): number => {
  // A raised sidewalk follows the roadway to the stairs. Only the stairs descend steeply.
  if (w.stairLanding) return 0;
  return w.path && (!w.bridge || isStepsApproach(w)) ? PATH_GRADE : 0;
};

/** something a bridge may cross: one segment of it */
interface Under {
  a: XZ;
  b: XZ;
  ka: string;
  kb: string;
  half: number;
  /** its segment of the way */
  seg: number;
  /** a transport way, or water and the clearance over it */
  way?: Way;
  clear?: number;
  /** water: its line and the metres along it at each point (for its own height, RoadLevelOptions.height) */
  water?: { line: OsmLine; cum: number[] };
}

const key = (p: LonLat): string => `${p[0]},${p[1]}`;

/** where pq crosses ab as fractions of each, or undefined */
export function crossingFractions(p: XZ, q: XZ, a: XZ, b: XZ): [number, number] | undefined {
  const rx = q[0] - p[0], rz = q[1] - p[1], sx = b[0] - a[0], sz = b[1] - a[1];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return undefined;
  const t = ((a[0] - p[0]) * sz - (a[1] - p[1]) * sx) / den;
  const u = ((a[0] - p[0]) * rz - (a[1] - p[1]) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t, u] : undefined;
}

function inRings(rings: XZ[][], x: number, z: number): boolean {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, zi] = r[i], [xj, zj] = r[j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** a max-heap of [value, node] */
class Heap {
  private a: [number, number][] = [];
  get size(): number { return this.a.length; }
  push(v: [number, number]): void {
    const a = this.a;
    let i = a.push(v) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (a[up][0] >= a[i][0]) break;
      [a[up], a[i]] = [a[i], a[up]];
      i = up;
    }
  }
  pop(): [number, number] {
    const a = this.a, top = a[0], last = a.pop()!;
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] > a[m][0]) m = l;
        if (r < a.length && a[r][0] > a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

const NONE: RoadLevels = { liftAt: () => 0, maxLift: () => 0, liftNear: () => 0, liftedTags: () => false };

export interface RoadLevelOptions {
  /** The actual bank-to-bank intervals, in the same projected metres as height. */
  waterSpan?: (line: OsmLine, from: number, to: number) => void;
  /**
   * The way's own surface height `d` metres from its start (road-heights.ts). Given it, a bridge
   * over a road or railway asks for what is left to the clearance over that way's surface; where
   * either height is not a number, for the whole clearance as without it.
   */
  height?: (line: OsmLine, d: number) => number;
}

/** `toXZ`: lon, lat → metres on one plane (the mesher's `enu`) */
export function buildRoadLevels(
  lines: OsmLine[],
  areas: OsmArea[],
  toXZ: (p: LonLat) => [number, number],
  opts: RoadLevelOptions = {},
): RoadLevels {
  // --- the roads and railways drawn, and what a bridge may cross ---
  const ways: Way[] = [];
  const unders: Under[] = [];
  for (const line of lines) {
    if (line.points.length < 2) continue;
    const tags = line.tags;
    const style = classifyLine(tags);
    if (!style) continue;
    const drawn = (tags.highway !== undefined || tags.railway !== undefined) && !tags.aeroway;
    if (drawn && isTunnel(tags)) continue;
    const ww = tags.waterway;
    const clear = ww === 'river' ? WATER_CLEAR_M : ww === 'canal' ? CANAL_CLEAR_M : ww === 'stream' || ww === 'brook' ? STREAM_CLEAR_M : 0;
    if (!drawn && !clear) continue;
    const p = line.points.map(toXZ);
    let way: Way | undefined;
    if (drawn) {
      const cum = [0];
      for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
      way = {
        line, p, cum, half: style.width / 2, level: roadLayer(tags), bridge: isBridge(tags),
        path: PATHS.has(tags.highway ?? ''), asks: [], stops: [],
        net: tags.highway === undefined ? 'rail' : PATHS.has(tags.highway) ? 'path' : 'road',
      };
      ways.push(way);
      // Stairs and elevated paths do not describe ground-level pedestrian crossings.
      if (way.path && (way.bridge || tags.highway === 'steps' || tags.area === 'yes')) continue;
    }
    let water: Under['water'];
    if (!way) {
      const cum = [0];
      for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
      water = { line, cum };
    }
    for (let i = 0; i + 1 < p.length; i++) {
      unders.push({ a: p[i], b: p[i + 1], ka: key(line.points[i]), kb: key(line.points[i + 1]), half: style.width / 2, seg: i, way, clear: way ? undefined : clear, water });
    }
  }
  const bridges = ways.filter((w) => w.bridge);
  if (!bridges.length) return NONE;
  // An end of a footbridge sharing a node with a ground road is a landing. This also
  // covers stairways mapped as part of the bridge instead of as separate ways.
  const groundRoadNodes = new Set<string>();
  if (bridges.some((w) => w.path)) {
    const steps = new Set<string>(), spans = new Set<string>();
    for (const w of ways) {
      if (!w.bridge && w.net === 'road') {
        for (const p of w.line.points) groundRoadNodes.add(key(p));
      }
      if (!w.path || (!w.bridge && w.line.tags.highway !== 'steps')) continue;
      const ends = w.line.tags.highway === 'steps' ? steps : spans;
      ends.add(key(w.line.points[0]));
      ends.add(key(w.line.points.at(-1)!));
    }
    for (const w of ways) if (!w.bridge && w.line.tags.highway === 'footway') {
      const a = key(w.line.points[0]), b = key(w.line.points.at(-1)!);
      w.stairLanding = (spans.has(a) && steps.has(b)) || (spans.has(b) && steps.has(a));
    }
  }
  const landings = new Set<string>();
  for (const w of bridges) if (w.path) {
    for (const p of [w.line.points[0], w.line.points[w.line.points.length - 1]]) {
      const k = key(p);
      if (groundRoadNodes.has(k)) landings.add(k);
    }
  }

  // --- what each bridge asks for where it crosses something ---
  const cells = new Map<string, Under[]>();
  const cellsOf = (a: XZ, b: XZ): string[] => {
    const out: string[] = [];
    const x0 = Math.floor(Math.min(a[0], b[0]) / CELL_M), x1 = Math.floor(Math.max(a[0], b[0]) / CELL_M);
    const z0 = Math.floor(Math.min(a[1], b[1]) / CELL_M), z1 = Math.floor(Math.max(a[1], b[1]) / CELL_M);
    // a segment across a great many cells (a broken way): only its ends' cells
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > 4096) return [`${x0},${z0}`, `${x1},${z1}`];
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) out.push(`${x},${z}`);
    return out;
  };
  for (const u of unders) {
    for (const c of cellsOf(u.a, u.b)) {
      let list = cells.get(c);
      if (!list) cells.set(c, list = []);
      list.push(u);
    }
  }
  const water = areas
    .filter((a) => a.tags.natural === 'water' || a.tags.waterway === 'riverbank' || a.tags.waterway === 'river' || a.tags.waterway === 'canal' || isWetDock(a.tags))
    .map((a) => {
      const rings = a.rings.filter((r) => r.length >= 3).map((r) => r.map(toXZ));
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const r of rings) for (const [x, z] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
      return { rings, x0, x1, z0, z1 };
    })
    .filter((a) => a.rings.length);

  for (const w of bridges) {
    const total = w.cum[w.cum.length - 1];
    const waterHits: { d: number; height: number; clear: number }[] = [];
    const waterRuns = new Map<(typeof water)[number], [number, number][]>();
    const ask = (d: number, req: number, below?: LiftRequest['below']): void => {
      if ((req > 0 || below) && Number.isFinite(d)) w.asks.push({ d: Math.max(0, Math.min(total, d)), req, below });
    };
    for (let i = 0; i + 1 < w.p.length; i++) {
      const p = w.p[i], q = w.p[i + 1], len = w.cum[i + 1] - w.cum[i];
      if (len < 1e-6) continue;
      const kp = key(w.line.points[i]), kq = key(w.line.points[i + 1]);
      const seen = new Set<Under>();
      for (const c of cellsOf(p, q)) {
        for (const u of cells.get(c) ?? []) {
          if (seen.has(u)) continue;
          seen.add(u);
          if (u.way === w) continue;
          // meeting at a node is a junction, not a crossing
          if (u.ka === kp || u.ka === kq || u.kb === kp || u.kb === kq) continue;
          let req = u.clear ?? 0;
          if (u.way) {
            if (u.way.level >= w.level || (w.path && u.way.path)) continue;
            req = u.way.path ? PATH_CROSSING_CLEAR_M : LEVEL_M;
          }
          const hit = crossingFractions(p, q, u.a, u.b);
          if (!hit) continue;
          const d = w.cum[i] + hit[0] * len;
          // with the ways' own heights: what is left to the clearance over what is under it
          const under = u.way ?? u.water;
          const du = under ? under.cum[u.seg] + hit[1] * (under.cum[u.seg + 1] - under.cum[u.seg]) : 0;
          const below = u.way?.bridge ? { way: u.way, d: du } : undefined;
          if (under && opts.height) {
            const height = opts.height(under.line, du);
            if (u.water && Number.isFinite(height)) waterHits.push({ d, height, clear: req });
            const gap = opts.height(w.line, d) - height;
            if (Number.isFinite(gap)) req -= gap;
          }
          // held over the whole width of what is crossed
          ask(d, req, below);
          ask(d - u.half, req, below);
          ask(d + u.half, req, below);
        }
      }
      for (const a of water) {
        if (Math.max(p[0], q[0]) < a.x0 || Math.min(p[0], q[0]) > a.x1 || Math.max(p[1], q[1]) < a.z0 || Math.min(p[1], q[1]) > a.z1) continue;
        const ts = [0, 1];
        for (const r of a.rings) {
          for (let k = 0; k < r.length; k++) {
            const hit = crossingFractions(p, q, r[k], r[(k + 1) % r.length]);
            if (hit) ts.push(hit[0]);
          }
        }
        ts.sort((x, y) => x - y);
        for (let k = 0; k + 1 < ts.length; k++) {
          const t0 = ts[k], t1 = ts[k + 1];
          if (t1 - t0 < 1e-9) continue;
          const tm = (t0 + t1) / 2;
          if (!inRings(a.rings, p[0] + (q[0] - p[0]) * tm, p[1] + (q[1] - p[1]) * tm)) continue;
          const runs = waterRuns.get(a) ?? [];
          const from = w.cum[i] + t0 * len, to = w.cum[i] + t1 * len;
          const last = runs.at(-1);
          if (last && from <= last[1] + 1e-6) last[1] = to;
          else runs.push([from, to]);
          waterRuns.set(a, runs);
        }
      }
    }
    for (const runs of waterRuns.values()) for (const [from, to] of runs) {
      opts.waterSpan?.(w.line, from, to);
      // A waterway and its polygon describe the same crossing. Use the channel's measured level
      // across the polygon, including at the banks where the road's DEM is higher than the water.
      const hits = waterHits.filter(({ d }) => d >= from - 1e-6 && d <= to + 1e-6);
      const n = Math.max(1, Math.ceil((to - from) / HOLD_STEP_M));
      for (let s = 0; s <= n; s++) {
        const d = from + ((to - from) * s) / n;
        const hit = hits.reduce<(typeof hits)[number] | undefined>((best, h) => !best || Math.abs(h.d - d) < Math.abs(best.d - d) ? h : best, undefined);
        const h = opts.height?.(w.line, d) ?? NaN;
        ask(d, hit && Number.isFinite(h) ? hit.height + hit.clear - h : WATER_CLEAR_M);
      }
    }
  }
  if (!bridges.some((w) => w.asks.length)) return NONE;

  // --- the graph: the ways' points (shared by their coordinates) and the points that ask ---
  // A covered sidewalk can share a projected vertex with the middle of a footbridge.
  // Keep its grade independent of the deck, including at the neighbouring kerbs.
  const below = new Set<string>();
  for (const w of ways) if (isCoveredSidewalk(w.line.tags)) for (const p of w.line.points) below.add(key(p));
  const nodeKey = (w: Way, i: number, k: string): string => {
    const over = w.path && w.bridge && i > 0 && i + 1 < w.p.length && below.has(k);
    return `${over ? 'deck' : w.net}:${k}`;
  };
  const nodeOf = new Map<string, number>();
  /** per node its neighbours: the node, the metres to it, and the least grade the lift falls at on the way (a path's: PATH_GRADE; else 0) */
  const adj: [number, number, number][][] = [];
  /** the edges that are bridges */
  const bridgeAdj: [number, number][][] = [];
  const node = (k: string): number => {
    let n = nodeOf.get(k);
    if (n === undefined) {
      nodeOf.set(k, n = adj.length);
      adj.push([]);
      bridgeAdj.push([]);
    }
    return n;
  };
  /** the most asked for at a node */
  const asked = new Map<number, number>();
  const stacked = new Map<number, { node: number; request: LiftRequest }[]>();
  const grounded = new Set<number>();
  const landingStations = new Map<Way, number[]>();
  ways.forEach((w, wi) => {
    w.stops = w.line.points.map((p, i) => {
      const k = key(p), d = w.cum[i];
      const n = node(nodeKey(w, i, k));
      if (w.path && landings.has(k)) {
        grounded.add(n);
        const stations = landingStations.get(w);
        if (stations) stations.push(d);
        else landingStations.set(w, [d]);
      }
      return { d, node: n };
    });
    for (const a of w.asks) {
      const n = node(`ask:${wi}:${a.d}`);
      if (a.below) {
        const requests = stacked.get(w.level) ?? [];
        requests.push({ node: n, request: a });
        stacked.set(w.level, requests);
      } else asked.set(n, Math.max(asked.get(n) ?? 0, a.req));
      w.stops.push({ d: a.d, node: n });
    }
    // stable: a way's own points keep their order where they coincide
    w.stops = w.stops.map((s, i) => ({ s, i })).sort((x, y) => x.s.d - y.s.d || x.i - y.i).map((x) => x.s);
    for (let i = 0; i + 1 < w.stops.length; i++) {
      const a = w.stops[i], b = w.stops[i + 1];
      if (a.node === b.node) continue;
      const steep = pathSlope(w);
      adj[a.node].push([b.node, b.d - a.d, steep]);
      adj[b.node].push([a.node, b.d - a.d, steep]);
      if (w.bridge && !isStepsApproach(w)) {
        bridgeAdj[a.node].push([b.node, b.d - a.d]);
        bridgeAdj[b.node].push([a.node, b.d - a.d]);
      }
    }
  });

  /**
   * The lifts: what every node asks for, held straight along bridges between two asks, falling from
   * there at the grade; per grade the lifts of the nodes
   */
  const solve = () => {
    // --- a bridge holds its height between two crossings: no dip between the roads it spans ---
    /**
     * Between two points that ask, at most HOLD_GAP_M apart along bridges, the deck runs straight
     * from the one's height to the other's: left to the grade it would dip between every two roads
     * under a long bridge. Further apart they are two humps: whoever sees a point between them must
     * see both (LIFT_REACH_M), or the tiles of a border would disagree. And past its outermost crossing
     * a bridge stays level up to the vertex where the fall after it would still end within that reach.
     */
    const held = new Set<string>();
    const edgeKey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);
    const hold = new Map<number, number>();
    for (const [from, reqFrom] of asked) {
      if (!bridgeAdj[from].length) continue;
      const dist = new Map<number, number>([[from, 0]]);
      const prev = new Map<number, number>();
      const heap = new Heap();
      heap.push([0, from]);
      while (heap.size) {
        const [neg, n] = heap.pop();
        if (-neg > dist.get(n)!) continue;
        for (const [m, len] of bridgeAdj[n]) {
          if (grounded.has(m)) continue;
          const d = -neg + len;
          if (d > HOLD_GAP_M || d >= (dist.get(m) ?? Infinity)) continue;
          dist.set(m, d);
          prev.set(m, n);
          heap.push([-d, m]);
        }
      }
      // level along the bridge as far as leaves room for the fall after it within the reach: a short
      // bridge is level from end to end, and its approaches do the climbing
      const level = LIFT_REACH_M - reqFrom / LIFT_GRADE;
      for (const [to, d] of dist) {
        if (to === from || d > level + 1e-6) continue;
        hold.set(to, Math.max(hold.get(to) ?? 0, reqFrom));
        held.add(edgeKey(to, prev.get(to)!));
      }
      for (const [to, gap] of dist) {
        const reqTo = asked.get(to);
        // each pair once
        if (reqTo === undefined || to <= from || gap <= 0) continue;
        for (let n = to; n !== from; n = prev.get(n)!) {
          const v = reqFrom + ((reqTo - reqFrom) * dist.get(n)!) / gap;
          hold.set(n, Math.max(hold.get(n) ?? 0, v));
          held.add(edgeKey(n, prev.get(n)!));
        }
      }
    }
    const want = new Map(asked);
    for (const [n, v] of hold) want.set(n, Math.max(want.get(n) ?? 0, v));

    // --- the lift: what is asked for less the grade times the way there, the most of all ---
    /** one pass for each grade: the asks of at most LIFT_GRADE · LIFT_REACH_M share one */
    const byGrade = new Map<number, [number, number][]>();
    for (const [n, req] of want) {
      // in steps of LEVEL_M, the steeper: a held height between two levels falls no further than the higher
      const g = Math.max(LIFT_GRADE, (Math.ceil(req / LEVEL_M - 1e-9) * LEVEL_M) / LIFT_REACH_M);
      let list = byGrade.get(g);
      if (!list) byGrade.set(g, list = []);
      list.push([req, n]);
    }
    const passes: { g: number; val: Float64Array }[] = [];
    for (const [g, sources] of byGrade) {
      const val = new Float64Array(adj.length).fill(-Infinity);
      const heap = new Heap();
      for (const s of sources) {
        if (s[0] > val[s[1]]) {
          val[s[1]] = s[0];
          heap.push(s);
        }
      }
      while (heap.size) {
        const [v, n] = heap.pop();
        if (v < val[n]) continue;
        for (const [m, len, steep] of adj[n]) {
          if (grounded.has(m)) continue;
          const next = v - Math.max(g, steep) * len;
          if (next > 0 && next > val[m]) {
            val[m] = next;
            heap.push([next, m]);
          }
        }
      }
      passes.push({ g, val });
    }

    const nodeLift = new Float64Array(adj.length);
    for (const { val } of passes) for (let n = 0; n < val.length; n++) nodeLift[n] = Math.max(nodeLift[n], val[n]);
    return { held, passes, nodeLift };
  };
  const edgeKey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const byLine = new Map<OsmLine, Way>();
  const byTags = new Map<Record<string, string>, Way[]>();
  for (const w of ways) {
    byLine.set(w.line, w);
    const list = byTags.get(w.line.tags);
    if (list) list.push(w);
    else byTags.set(w.line.tags, [w]);
  }
  const landingLimit = (w: Way, d: number): number => {
    let limit = Infinity;
    for (const at of landingStations.get(w) ?? []) limit = Math.min(limit, PATH_GRADE * Math.abs(d - at));
    return limit;
  };
  /** a way's lift d metres along it by a solution, before the forks' caps */
  const rawLift = (sol: ReturnType<typeof solve>, w: Way, d: number): number => {
    const s = w.stops;
    d = Math.max(0, Math.min(s[s.length - 1].d, d));
    let lo = 0, hi = s.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (s[m].d <= d) lo = m;
      else hi = m;
    }
    const t = d - s[lo].d, rest = s[hi].d - d;
    let lift = 0;
    const steep = pathSlope(w);
    for (const { g, val } of sol.passes) lift = Math.max(lift, val[s[lo].node] - Math.max(g, steep) * t, val[s[hi].node] - Math.max(g, steep) * rest);
    // a held stretch of a bridge: straight between its ends
    if (t + rest > 0 && sol.held.has(edgeKey(s[lo].node, s[hi].node))) lift = Math.max(lift, (sol.nodeLift[s[lo].node] * rest + sol.nodeLift[s[hi].node] * t) / (t + rest));
    return Math.min(lift, landingLimit(w, d));
  };

  // --- forks: every branch starts in the plane of the others ---
  /**
   * Where a way forks into branches leaving side by side (within FORK_ANGLE of each other) and one
   * of them climbs to a bridge the others do not take (or comes down off one), it climbed from the
   * fork itself: a deck sloping up beside and over the other branch. Instead each branch keeps the
   * fork's height until it is clear of the others (their decks apart), then climbs to what it asks,
   * steeper if it must (FORK_GRADE_MAX at most: a branch that must climb sooner leaves the plane
   * sooner), or comes down at LIFT_GRADE.
   */
  /** the ways' points at each node: the legs that leave it */
  const legsAt = new Map<number, Array<{ w: Way; i: number; dir: 1 | -1 }>>();
  for (const w of ways) {
    w.line.points.forEach((pt, i) => {
      const n = nodeOf.get(nodeKey(w, i, key(pt)))!;
      let list = legsAt.get(n);
      if (!list) legsAt.set(n, list = []);
      if (i > 0) list.push({ w, i, dir: -1 });
      if (i + 1 < w.p.length) list.push({ w, i, dir: 1 });
    });
  }
  type Leg = { w: Way; i: number; dir: 1 | -1 };
  const legDir = (l: Leg): XZ => {
    const a = l.w.p[l.i];
    // the leg's heading over its first few metres
    let j = l.i + l.dir;
    while (j + l.dir >= 0 && j + l.dir < l.w.p.length && Math.abs(l.w.cum[j] - l.w.cum[l.i]) < 5) j += l.dir;
    const b = l.w.p[j], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  };
  const angle = (a: XZ, b: XZ): number => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
  /** a leg walked out from its node: points every FORK_STEP_M or less (way, metres along it, place), on through each node along the straightest leg */
  const walk = (l: Leg, length: number): Array<{ w: Way; d: number; s: number; x: number; z: number }> => {
    const out: Array<{ w: Way; d: number; s: number; x: number; z: number }> = [];
    let w = l.w, i = l.i, dir = l.dir, s = 0;
    const seen = new Set<Way>();
    out.push({ w, d: w.cum[i], s: 0, x: w.p[i][0], z: w.p[i][1] });
    while (s < length) {
      seen.add(w);
      while (i + dir >= 0 && i + dir < w.p.length && s < length) {
        const a = w.p[i], b = w.p[i + dir], len = Math.abs(w.cum[i + dir] - w.cum[i]);
        const n = Math.max(1, Math.ceil(len / FORK_STEP_M));
        for (let k = 1; k <= n; k++) {
          const t = k / n;
          out.push({ w, d: w.cum[i] + (w.cum[i + dir] - w.cum[i]) * t, s: s + len * t, x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t });
        }
        s += len;
        i += dir;
      }
      if (s >= length) break;
      // on through the node, the straightest way on
      const node = nodeOf.get(nodeKey(w, i, key(w.line.points[i])))!;
      const back: XZ = legDir({ w, i, dir: (-dir) as 1 | -1 });
      let best: Leg | undefined, bestTurn = FORK_ON_TURN;
      for (const o of legsAt.get(node) ?? []) {
        if (o.w === w || seen.has(o.w)) continue;
        const od = legDir(o), turn = Math.PI - angle(back, od);
        if (turn < bestTurn) { bestTurn = turn; best = o; }
      }
      if (!best) break;
      ({ w, i, dir } = best);
      // the node again as the next way's first point
      out.push({ w, d: w.cum[i], s, x: w.p[i][0], z: w.p[i][1] });
    }
    return out;
  };
  /** the distance from (x, z) to a walked leg */
  const distTo = (path: ReturnType<typeof walk>, x: number, z: number): number => {
    let best = Infinity;
    for (let k = 0; k + 1 < path.length; k++) {
      const a = path[k], b = path[k + 1], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2)) : 0;
      best = Math.min(best, Math.hypot(x - a.x - dx * t, z - a.z - dz * t));
    }
    return best;
  };
  // Solve stacked crossings from the bottom up. Skipped layer numbers
  // do not create extra storeys, and each span uses the lift at the crossing.
  let sol = solve();
  for (const level of [...stacked.keys()].sort((a, b) => a - b)) {
    let changed = false;
    for (const { node, request } of stacked.get(level)!) {
      const below = request.below!;
      request.req += rawLift(sol, below.way, below.d);
      if (request.req <= (asked.get(node) ?? 0)) continue;
      asked.set(node, request.req);
      changed = true;
    }
    if (changed) sol = solve();
  }
  /** per way the bounds on its lift: from d0 to d1 at most (cap) or at least (floor) v0 to v1 */
  type Bound = { d0: number; d1: number; v0: number; v1: number };
  const caps = new Map<Way, Bound[]>(), floors = new Map<Way, Bound[]>();
  const bound = (to: Map<Way, Bound[]>, path: ReturnType<typeof walk>, end: number, at: (s: number) => number): void => {
    for (let k = 0; k + 1 < path.length && path[k].s < end - 1e-9; k++) {
      const a = path[k], b = path[k + 1];
      if (a.w !== b.w) continue;
      let list = to.get(a.w);
      if (!list) to.set(a.w, list = []);
      list.push(a.d <= b.d ? { d0: a.d, d1: b.d, v0: at(a.s), v1: at(b.s) } : { d0: b.d, d1: a.d, v0: at(b.s), v1: at(a.s) });
    }
  };
  for (const [node, legs] of legsAt) {
    if (legs.length < 3) continue;
    const dirs = legs.map(legDir);
    const close = legs.map((_, a) => legs.map((__, b) => b !== a && angle(dirs[a], dirs[b]) < FORK_ANGLE));
    if (!close.some((c) => c.some(Boolean))) continue;
    const paths = new Map<number, ReturnType<typeof walk>>();
    const pathOf = (a: number) => {
      let p = paths.get(a);
      if (!p) paths.set(a, p = walk(legs[a], FORK_SCAN_M));
      return p;
    };
    // the fork's height
    const plane = Math.max(...sol.passes.map(({ val }) => val[node]), 0);
    legs.forEach((leg, a) => {
      if (!close[a].some(Boolean)) return;
      const path = pathOf(a);
      // where it is clear of the branches beside it
      let clear = FORK_PIN_MAX_M;
      for (const pt of path) {
        if (pt.s > FORK_PIN_MAX_M) break;
        const apart = legs.every((o, b) => !close[a][b] || distTo(pathOf(b), pt.x, pt.z) > leg.w.half + o.w.half + FORK_CLEAR_M);
        if (apart) { clear = pt.s; break; }
      }
      // beside them, its lift and theirs part: it leaves the fork's height only once clear of them
      let split = false;
      for (const pt of path) {
        if (pt.s > clear || split) break;
        const mine = rawLift(sol, pt.w, pt.d);
        for (let b = 0; b < legs.length && !split; b++) {
          if (!close[a][b]) continue;
          // Compare the lifts at the same distance from the fork. Rounding up to the next
          // sample on a rising branch can make a shared uphill grade look like a split.
          const other = pathOf(b);
          const next = other.findIndex((o) => o.s >= pt.s);
          const after = other[next < 0 ? other.length - 1 : next];
          let paired = rawLift(sol, after.w, after.d);
          if (next > 0 && after.s > pt.s) {
            const before = other[next - 1];
            const prior = rawLift(sol, before.w, before.d);
            paired = prior + (paired - prior) * (pt.s - before.s) / (after.s - before.s);
          }
          if (Math.abs(mine - paired) > FORK_SPLIT_M) split = true;
        }
      }
      if (!split) return;
      // what it climbs to: everything asked along it over the fork's height, and the highest it is
      const over: Array<{ s: number; v: number }> = [];
      let top = -Infinity, topAt = 0;
      for (let k = 0; k < path.length; k++) {
        const pt = path[k], v = rawLift(sol, pt.w, pt.d);
        if (v > top + 1e-6) { top = v; topAt = pt.s; }
        const nx = path[k + 1];
        if (!nx || nx.w !== pt.w) continue;
        const lo = Math.min(pt.d, nx.d), hi = Math.max(pt.d, nx.d);
        for (const ask of pt.w.asks) {
          if (ask.d < lo - 1e-9 || ask.d > hi + 1e-9 || ask.req <= plane) continue;
          over.push({ s: pt.s + ((nx.s - pt.s) * Math.abs(ask.d - pt.d)) / Math.max(1e-9, hi - lo), v: ask.req });
        }
      }
      if (top > plane) over.push({ s: topAt, v: top });
      // in the plane until clear of the others, or as long as leaves it room to climb to each of them
      let pin = clear;
      for (const o of over) pin = Math.min(pin, o.s - (o.v - plane) / FORK_GRADE_MAX);
      pin = Math.max(0, pin);
      // then straight up, steep enough to reach every one of them
      let grade = 0, end = pin;
      for (const o of over) {
        if (o.s <= pin + 1e-6) continue;
        grade = Math.max(grade, (o.v - plane) / (o.s - pin));
        end = Math.max(end, o.s);
      }
      if (over.length) bound(caps, path, end, (s) => (s <= pin ? plane : plane + grade * (s - pin)));
      // and down from it no sooner
      bound(floors, path, pin + plane / LIFT_GRADE, (s) => (s <= pin ? plane : plane - LIFT_GRADE * (s - pin)));
    });
  }
  const boundAt = (c: Bound, d: number): number => (c.d1 > c.d0 ? c.v0 + ((c.v1 - c.v0) * (d - c.d0)) / (c.d1 - c.d0) : c.v0);
  const liftOf = (w: Way, d: number): number => {
    // Network metres and tile-plane metres can differ slightly at the last
    // vertex. Apply fork bounds and landing limits at the same point as rawLift.
    d = Math.max(0, Math.min(w.cum[w.cum.length - 1], d));
    let lift = rawLift(sol, w, d);
    for (const c of floors.get(w) ?? []) if (d >= c.d0 - 1e-9 && d <= c.d1 + 1e-9) lift = Math.max(lift, boundAt(c, d));
    for (const c of caps.get(w) ?? []) if (d >= c.d0 - 1e-9 && d <= c.d1 + 1e-9) lift = Math.min(lift, boundAt(c, d));
    lift = Math.min(lift, landingLimit(w, d));
    return lift < LIFT_EPS_M ? 0 : lift;
  };
  const maxOf = new Map<Way, number>();
  const maxLift = (w: Way): number => {
    let m = maxOf.get(w);
    if (m === undefined) {
      m = 0;
      for (const s of w.stops) m = Math.max(m, liftOf(w, s.d));
      maxOf.set(w, m);
    }
    return m;
  };

  return {
    liftAt: (line, d) => {
      const w = byLine.get(line);
      return w && Number.isFinite(d) ? liftOf(w, d) : 0;
    },
    maxLift: (line) => {
      const w = byLine.get(line);
      return w ? maxLift(w) : 0;
    },
    liftedTags: (tags) => (byTags.get(tags) ?? []).some((w) => maxLift(w) > 0),
    liftNear: (tags, x, z) => {
      let best = Infinity, lift = 0;
      for (const w of byTags.get(tags) ?? []) {
        if (!maxLift(w)) continue;
        for (let i = 0; i + 1 < w.p.length; i++) {
          const [ax, az] = w.p[i], [bx, bz] = w.p[i + 1];
          const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
          const dist = Math.hypot(x - ax - dx * t, z - az - dz * t);
          if (dist < best) {
            best = dist;
            lift = liftOf(w, w.cum[i] + t * (w.cum[i + 1] - w.cum[i]));
          }
        }
      }
      return lift;
    },
  };
}

/** whether a way is lifted d metres along its points; `probes`: where else to look along it (where its lift may begin or end between the probes) */
export type Lifted = ((line: OsmLine, d: number) => boolean) & { probes?: (line: OsmLine) => number[] };

/**
 * Whether a way is lifted off the ground cover `d` metres from its start (ground-cover.ts): a way of
 * the network with its own heights (every sample a number) only where it is a bridge, its approaches
 * lying on the ground pulled up to it, and of a bridge only its stretches in `decks` (road-pull
 * bridgeDecks: where its deck lies DECK_CLEAR_M or more over the pulled ground; a bridge not in it,
 * whole); any other way where the plain levels lift it LIFT_EPS_M or more. From geometry and tags
 * alone, no TIN: every tile that sees the way agrees.
 */
export function coverLifted(roads: RoadSurface | undefined, plain: RoadLevels, decks?: ReadonlyMap<OsmLine, ReadonlyArray<[number, number]>>): Lifted {
  /** the network's ways with heights: whether each is a bridge */
  const own = new Map<OsmLine, boolean>();
  /** a footbridge's approaches (NetWay.approach): lifted only where a deck (never whole, without the decks) */
  const approaches = new Set<OsmLine>();
  if (roads) {
    const { net, z } = roads;
    net.ways.forEach((w) => {
      for (let i = w.first; i < w.first + w.count; i++) if (!Number.isFinite(z[i])) return;
      own.set(w.line, w.bridge);
      if (w.approach) approaches.add(w.line);
    });
  }
  const lifted: Lifted = (line, d) => {
    const bridge = own.get(line);
    if (bridge === undefined) return plain.liftAt(line, d) >= LIFT_EPS_M;
    const runs = bridge ? decks?.get(line) : undefined;
    return runs ? runs.some(([a, b]) => d >= a && d <= b) : bridge && !approaches.has(line);
  };
  // a deck's stretch may be shorter than a probe's step: its ends, and a hair outside them
  lifted.probes = (line) => (own.get(line) ? decks?.get(line) ?? [] : []).flatMap(([a, b]) => [a - 1e-3, a, b, b + 1e-3]);
  return lifted;
}
