import type { Pt } from './contours';
import { gridLatLon, tileLattice, tileSizeMeters, type Tile } from './geodesy';
import type { LonLat, OsmLine } from './osm-types';
import type { ChannelGrade, RoadPull } from './road-pull';
import type { RoadNet } from './road-net';
import { isBridge } from './way-styles';
import { latticeSampler } from './terrain-source';

// A narrow valley can disappear entirely in the DEM. Only infer a bed where
// opposing cliff tops persist upstream of an open, substantially lower reach.
const WIDTH_M = 125;
const MIN_PAIRED_M = 100;
const MAX_GAP_M = 180;
const MIN_RISE_M = 40;
const OPEN_REACH_M = 75;
const MAX_GRADE = 0.035;
const MAX_POINTS = 3200;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function smooth(t: number): number {
  t = Math.max(0, Math.min(1, t));
  return t * t * (3 - 2 * t);
}

interface Edge extends Pt { line: OsmLine; dx: number; dy: number; length: number }
interface Section extends Pt { left: Edge; right: Edge; width: number; inside: boolean }
interface Station extends Pt { bed: number; reach: number; weight: number }

export interface GorgeSurface {
  points: Pt[];
  height(x: number, y: number, relief: number, pull: RoadPull, roadAt?: (x: number, y: number) => boolean, channel?: ChannelGrade): number;
}

// Metres east and south. The low side of a cliff runs to its right. Intersect
// the normal to the smoothed river tangent with both inward-facing banks.
// Allow a misplaced channel to stray just outside the top in a tight bend.
function section(edges: Edge[], p: Pt, before: Pt, after: Pt, half: number): Section | undefined {
  const len = Math.hypot(after.x - before.x, after.y - before.y);
  if (len < 1) return;
  const tx = (after.x - before.x) / len, ty = (after.y - before.y) / len;
  let a = WIDTH_M, b = WIDTH_M, left: Edge | undefined, right: Edge | undefined;
  for (const e of edges) {
    const dot = e.dx * tx + e.dy * ty;
    if (Math.abs(dot) < 0.4) continue;
    const x = e.x - p.x, y = e.y - p.y;
    const t = -(x * tx + y * ty) / dot;
    if (t < 0 || t > e.length) continue;
    const d = (y + t * e.dy) * tx - (x + t * e.dx) * ty;
    if (dot > 0 && -d >= -35 && -d < a) { a = -d; left = e; }
    if (dot < 0 && d >= -35 && d < b) { b = d; right = e; }
  }
  const width = a + b;
  if (!left || !right || width < 2 * half + 6 || width > WIDTH_M) return;
  if (left.dx * right.dx + left.dy * right.dy > -0.25) return;
  // Retain meanders that already clear the foot of both walls.
  const offset = (b - a) / 2 * smooth((half + 17 - Math.min(a, b)) / 12);
  return { left, right, x: p.x - ty * offset, y: p.y + tx * offset, width, inside: a > 0 && b > 0 };
}

/** Bucket segments by their bounding boxes with a margin for nearby probes. */
function index<T extends Pt>(size: number) {
  const cells = new Map<number, T[]>();
  const cell = (x: number) => Math.floor(x / 100);
  const stride = cell(size) + 1;
  return {
    add(item: T, x: number, y: number, pad: number) {
      const x0 = cell(Math.max(0, Math.min(item.x, x) - pad)), x1 = cell(Math.min(size, Math.max(item.x, x) + pad));
      const y0 = cell(Math.max(0, Math.min(item.y, y) - pad)), y1 = cell(Math.min(size, Math.max(item.y, y) + pad));
      for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
        const key = i + j * stride;
        const list = cells.get(key);
        if (list) list.push(item);
        else cells.set(key, [item]);
      }
    },
    near: (x: number, y: number) => cells.get(cell(x) + cell(y) * stride),
  };
}

/** Fit only resolved pairs, before rebuilding the network on the corrected water lines.
 * The centreline, covers, bridge clearances and collision surface all use that same fit. */
export function fitGorges(tile: Tile, lines: OsmLine[], net: RoadNet, source: ArrayLike<number>) {
  if (!lines.some((l) => l.tags.natural === 'cliff')) return;
  const channels = net.ways.filter((w) => w.water && !w.tunnel && !isBridge(w.line.tags) &&
    (w.line.tags.waterway === 'river' || w.line.tags.waterway === 'stream') && w.half < WIDTH_M / 2);
  if (!channels.length) return;
  const size = tileSizeMeters(tile), project = tileLattice(tile, size);
  const point = (p: LonLat): Pt => { const [x, y] = project(p); return { x, y }; };
  const world = (x: number, y: number): LonLat => {
    const p = gridLatLon(tile, x, y, size);
    return [p.lon, p.lat];
  };
  const inset = (x: number, y: number) => Math.min(x, y, size - x, size - y);
  const cliffs = index<Edge>(size), edges: Edge[] = [];
  for (const line of lines) if (line.tags.natural === 'cliff') {
    const pts = line.points.map(point);
    for (let i = 1; i < pts.length; i++) {
      const { x, y } = pts[i - 1], dx = pts[i].x - x, dy = pts[i].y - y;
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      const edge = { x, y, line, dx: dx / length, dy: dy / length, length };
      edges.push(edge);
      cliffs.add(edge, pts[i].x, pts[i].y, WIDTH_M);
    }
  }
  const moved = new Map<string, LonLat>();
  const spans = index<Station & { end: Station }>(size);
  const active = new Set<OsmLine>();
  const rivers = new Set<OsmLine>();
  for (const way of channels) {
    // OSM waterways run downstream. Scan from the mouth towards the head.
    const samples = net.samples.slice(way.first, way.first + way.count).reverse();
    const pts = samples.map((s) => point([s.lon, s.lat]));
    const dist = (a: number, b: number) => samples[a].d - samples[b].d;
    const dem = (i: number) => source[way.first + way.count - 1 - i];
    const pairs = pts.map((p, i) => {
      if (inset(p.x, p.y) < 35) return;
      const near = cliffs.near(p.x, p.y);
      if (!near) return;
      return section(near, p, pts[Math.max(0, i - 8)], pts[Math.min(pts.length - 1, i + 8)], way.half);
    });
    for (let start = 0; start < pairs.length; start++) {
      if (!pairs[start]) continue;
      let last = start, paired = 0, inside = 0, high = -Infinity;
      for (let j = start + 1; j < pairs.length && dist(last, j) <= MAX_GAP_M; j++) {
        const pair = pairs[j];
        if (!pair) continue;
        if (pairs[j - 1]) {
          paired += dist(j - 1, j);
          if (pair.inside) inside += dist(j - 1, j);
        }
        if (dist(start, j) < 350) high = Math.max(high, dem(j));
        last = j;
      }
      const mouth = start;
      start = last;
      if (paired < MIN_PAIRED_M || paired < dist(mouth, last) * 0.5 || inside < paired * 0.5) continue;
      let outlet = mouth;
      while (outlet > 0 && dist(outlet, mouth) < OPEN_REACH_M) outlet--;
      const datum = dem(outlet);
      if (dist(outlet, mouth) < OPEN_REACH_M / 2 || !(datum > 0 && high - datum >= MIN_RISE_M)) continue;

      rivers.add(way.line);
      const fade = Math.min(800, dist(mouth, last) * 0.45);
      let lower = outlet;
      while (lower > 0 && dist(lower, outlet) < OPEN_REACH_M) lower--;
      const slope = (datum - dem(lower)) / dist(lower, outlet);
      const grade = Number.isFinite(slope) ? Math.max(0, Math.min(MAX_GRADE, slope)) : MAX_GRADE;
      // Across a short interruption of the rims, interpolate between the
      // two reliable cross sections instead of following a spurious bend.
      const centres: Pt[] = [];
      let previous = mouth;
      for (let j = mouth; j <= last; j++) {
        const q = pairs[j];
        if (!q) continue;
        active.add(q.left.line);
        active.add(q.right.line);
        const a = pairs[previous]!;
        for (let k = previous + 1; k < j; k++) {
          const t = dist(previous, k) / dist(previous, j);
          centres[k] = { x: mix(a.x, q.x, t), y: mix(a.y, q.y, t) };
        }
        centres[j] = q;
        previous = j;
      }
      let prev: Station | undefined;
      for (let i = lower; i <= last; i++) {
        const p = pts[i];
        const weight = smooth(dist(lower, i) / Math.max(1, dist(lower, outlet))) * smooth(dist(i, last) / fade);
        const pair = pairs[i];
        // Smooth cross-section centres, including gaps where a tributary cuts
        // the rim. Fade the displacement at each end and at the tile boundary.
        let dx = 0, dy = 0, sum = 0;
        for (let j = Math.max(mouth, i - 12); j <= Math.min(last, i + 12); j++) {
          const q = centres[j];
          const k = smooth(1 - Math.abs(dist(j, i)) / 55);
          sum += k;
          dx += k * (q.x - p.x);
          dy += k * (q.y - p.y);
        }
        const f = weight * smooth(dist(mouth, i) / 45) * smooth((inset(p.x, p.y) - 40) / 15) / Math.max(2, sum);
        const x = p.x + dx * f, y = p.y + dy * f;
        const s = samples[i];
        if (Math.hypot(x - p.x, y - p.y) > 0.1 && inset(x, y) > 45) moved.set(`${s.lon},${s.lat}`, world(x, y));
        const end = { x, y, bed: datum + grade * dist(outlet, i), reach: (pair?.width ?? 80) / 2, weight };
        if (prev) spans.add({ ...prev, end }, x, y, WIDTH_M);
        prev = end;
      }
    }
  }
  if (!active.size) return;
  // Do not detach a ford, a crossing or a culvert from its approaches.
  for (const l of lines) if (!l.tags.waterway || l.tags.tunnel || isBridge(l.tags)) {
    for (const p of l.points) moved.delete(String(p));
  }
  // A tributary and the waterway it meets must keep their common node.
  let shifted = false;
  for (const l of lines) if (l.tags.waterway) {
    if (!l.points.some((p) => moved.has(String(p)))) continue;
    l.points = l.points.map((p) => moved.get(String(p)) ?? p);
    shifted = true;
  }

  function profile(x: number, y: number) {
    const near = spans.near(x, y);
    if (!near) return;
    let best = Infinity, bed = 0, weight = 0;
    for (const a of near) {
      const b = a.end, dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
      if (d >= best) continue;
      best = d;
      bed = mix(a.bed, b.bed, t);
      weight = mix(a.weight, b.weight, t) * smooth((mix(a.reach, b.reach, t) + 50 - d) / 40);
    }
    if (!weight) return;
    let d = Infinity;
    for (const e of cliffs.near(x, y) ?? []) {
      if (!active.has(e.line)) continue;
      const u = x - e.x, v = y - e.y, t = Math.min(e.length, Math.max(0, u * e.dx + v * e.dy));
      const r = Math.hypot(u - t * e.dx, v - t * e.dy);
      if (r < Math.abs(d)) d = e.dx * v > e.dy * u ? r : -r;
    }
    if (Number.isFinite(d)) return { bed, weight, d };
  }

  function grade(net: RoadNet, source: ArrayLike<number>, h: Float64Array) {
    const dem = Float64Array.from(source);
    net.samples.forEach((s, i) => {
      const { x, y } = point([s.lon, s.lat]);
      const way = net.ways[s.way];
      if (way.tunnel || way.line.tags.railway || (way.water && isBridge(way.line.tags))) return;
      const p = profile(x, y);
      if (!p || (p.d <= 0 && !rivers.has(way.line))) return;
      const w = p.weight * smooth((inset(x, y) - 45) / 25);
      dem[i] = mix(dem[i], Math.min(dem[i], p.bed), w);
      h[i] = mix(h[i], Math.min(h[i], p.bed), w);
      // The downstream blend can reintroduce a bump from the smoothing
      // window. Keep the fitted reach draining all the way to its outlet.
      if (w > 0 && i > way.first && rivers.has(way.line)) h[i] = Math.min(h[i], h[i - 1]);
    });
    return dem;
  }

  function surface(grid: number, heights: Float32Array): GorgeSurface {
    const step = size / grid, sample = latticeSampler(heights, tile, grid);
    const points: Pt[] = [];
    for (const e of edges) {
      if (!active.has(e.line)) continue;
      const count = Math.ceil(e.length / 8);
      for (let k = 0; k < count && points.length + 6 <= MAX_POINTS; k++) {
        const x = e.x + e.dx * k * e.length / count, y = e.y + e.dy * k * e.length / count;
        if (inset(x, y) < 0 || !profile(x, y)) continue;
        for (const d of [-18, 0, 3, 6, 10, 14]) {
          const along = d > 0 ? 2 * Math.sin(x * 0.57 + y * 0.83 + d) : 0;
          const u = x + e.dx * along - e.dy * d, v = y + e.dy * along + e.dx * d;
          if (inset(u, v) > 1) points.push({ x: u / step, y: v / step });
        }
      }
    }
    const height: GorgeSurface['height'] = (i, j, relief, pull, roadAt, channel) => {
      const x = i * step, y = j * step;
      const p = profile(x, y);
      if (!p || p.d <= -50) return pull.surface(i, j, relief, roadAt, channel);
      const { d, bed } = p;
      const w = p.weight * smooth(inset(x, y) / 45);
      // Lower the underlying relief first. A bank or a bridge landing can
      // suppress water at a vertex, but should never expose the old DEM there.
      const base = mix(relief, Math.min(relief, bed + 2), w * smooth(d / 14));
      const pulled = pull.surface(i, j, base, roadAt, channel);
      if (d >= 14) return pulled;
      const bank = smooth((1 - pull.weight(i, j)) / 0.045);
      if (!bank) return pulled;
      // Recover the lip from the high side of the blurred DEM, keeping the
      // measured terrain beyond it. Irregular ledges stay inside the rock band.
      const shoulder = Math.max(sample(...world(x + 45, y)), sample(...world(x - 45, y)),
        sample(...world(x, y - 45)), sample(...world(x, y + 45)));
      const joints = Math.sin(x * 0.27 + y * 0.34) + Math.cos(x * 0.53 - y * 0.41);
      const lip = mix(relief, Math.max(relief, shoulder), 0.8 * smooth(1 + d / 50));
      const ledge = Math.sin(1.3 * d + 0.08 * x - 0.07 * y);
      const wall = smooth((d + joints * 1.55 + ledge) / 13);
      const h = mix(lip, Math.min(bed + 2, relief), wall);
      return mix(pulled, h, w * smooth(1 + d / 50) * bank);
    };
    return { points, height };
  }
  return { grade, surface, shifted };
}
