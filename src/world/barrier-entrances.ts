import { FENCE_SNAP_M, positive, type RoadLookup, type XZ } from './barrier-fences';
import { isBarrierEntrance, isSurfaceBarrier, isWallBarrier, WAY_BARRIER_VALUES } from './barrier-tags';
import type { LonLat, OsmLine, OsmPoint } from './osm-types';
import { roadLayer } from './way-styles';

const DEFAULT_ENTRANCE_WIDTH_M = 1.25;
type Interval = [number, number];

interface Edge {
  line: OsmLine;
  i: number;
  a: XZ;
  dx: number;
  dz: number;
  lengthSq: number;
  layer: number;
  start: string;
  end: string;
}

function station(edge: Edge, [x, z]: XZ): number {
  return ((x - edge.a[0]) * edge.dx + (z - edge.a[1]) * edge.dz) / edge.lengthSq;
}

function subtractOpenings(line: OsmLine, gaps: Map<number, Interval[]>): OsmLine[] {
  const parts: OsmLine[] = [];
  let points: LonLat[] = [];
  const flush = () => {
    if (points.length >= 2) parts.push({ points, tags: line.tags });
    points = [];
  };
  for (let i = 1; i < line.points.length; i++) {
    const a = line.points[i - 1], b = line.points[i];
    const at = (t: number): LonLat => t === 0 ? a : t === 1 ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const keep = (from: number, to: number) => {
      if (!points.length) points.push(at(from));
      points.push(at(to));
    };
    let from = 0;
    for (const [start, end] of gaps.get(i)?.sort((p, q) => p[0] - q[0]) ?? []) {
      if (start > from) keep(from, start);
      flush();
      from = Math.max(from, end);
    }
    if (from < 1) keep(from, 1);
  }
  flush();
  const a = line.points[0], b = line.points[line.points.length - 1];
  const first = parts[0]?.points, last = parts[parts.length - 1]?.points;
  if (parts.length > 1 && first && last && first[0] === a && last.at(-1) === b && a[0] === b[0] && a[1] === b[1]) {
    parts[0].points = [...last, ...first.slice(1)];
    parts.pop();
  }
  return parts;
}

/** Cut an empty space around each entrance before either barrier mesher sees the line. */
export function cutBarrierEntrances(lines: readonly OsmLine[], points: readonly OsmPoint[],
  project: (p: LonLat) => XZ, roadAt?: RoadLookup): readonly OsmLine[] {
  const entrances = points.filter(({ tags }) => isBarrierEntrance(tags));
  if (!entrances.length) return lines;

  const edges: Edge[] = [];
  const byVertex = new Map<string, Edge[]>();
  const attach = (key: string, edge: Edge) => {
    let list = byVertex.get(key);
    if (!list) byVertex.set(key, list = []);
    list.push(edge);
  };
  for (const line of lines) {
    const { tags, points } = line;
    const wall = isWallBarrier(tags.barrier);
    if ((!wall && !WAY_BARRIER_VALUES.has(tags.barrier)) || !isSurfaceBarrier(tags)) continue;
    const explicit = wall || tags.layer !== undefined || tags.bridge !== undefined;
    const xz = points.map(project);
    for (let i = 1; i < points.length; i++) {
      const a = xz[i - 1], b = xz[i], dx = b[0] - a[0], dz = b[1] - a[1];
      const lengthSq = dx * dx + dz * dz;
      if (lengthSq < 1e-8) continue;
      const start = points[i - 1].join(','), end = points[i].join(',');
      const layer = explicit ? roadLayer(tags) : roadAt?.([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], undefined)?.layer ?? 0;
      const edge = { line, i, a, dx, dz, lengthSq, layer, start, end };
      edges.push(edge);
      attach(start, edge);
      attach(end, edge);
    }
  }

  const gaps = new Map<OsmLine, Map<number, Interval[]>>();
  for (const { at, tags } of entrances) {
    const point = project(at);
    const explicit = tags.layer !== undefined || tags.bridge !== undefined ? roadLayer(tags) : undefined;
    const preferred = explicit ?? roadAt?.(point, undefined)?.layer ?? 0;
    const incident = byVertex.get(at.join(',')) ?? [];
    const snappedLayer = incident.find(({ layer }) => layer === preferred)?.layer ?? (explicit === undefined ? incident[0]?.layer : undefined);
    let seeds = incident.filter(({ layer }) => layer === snappedLayer);
    let centre = point;
    if (!seeds.length) {
      const limit = FENCE_SNAP_M ** 2;
      let nearest = limit, preferredHit = false;
      for (const edge of edges) {
        const preferredLayer = edge.layer === preferred;
        if ((preferredHit || explicit !== undefined) && !preferredLayer) continue;
        const t = Math.max(0, Math.min(1, station(edge, point)));
        const x = edge.a[0] + edge.dx * t, z = edge.a[1] + edge.dz * t;
        const d = (point[0] - x) ** 2 + (point[1] - z) ** 2;
        if (d >= limit || (preferredLayer === preferredHit && d >= nearest)) continue;
        nearest = d;
        preferredHit = preferredLayer;
        seeds = [edge];
        centre = [x, z];
      }
    }
    if (!seeds.length) continue;

    const radiusSq = ((positive(tags.width) ?? DEFAULT_ENTRANCE_WIDTH_M) / 2) ** 2;
    // Follow connected edges inside the opening, including short segments and split ways.
    // A nearby barrier without a shared vertex keeps its geometry.
    const queue = new Set(seeds), layer = seeds[0].layer;
    for (const edge of queue) {
      const t = station(edge, centre);
      const dx = centre[0] - edge.a[0] - t * edge.dx, dz = centre[1] - edge.a[1] - t * edge.dz;
      const disc = radiusSq - dx * dx - dz * dz;
      if (disc <= 0) continue;
      const half = Math.sqrt(disc / edge.lengthSq);
      const from = Math.max(0, t - half), to = Math.min(1, t + half);
      if (from >= to) continue;
      let byEdge = gaps.get(edge.line);
      if (!byEdge) gaps.set(edge.line, byEdge = new Map());
      let ranges = byEdge.get(edge.i);
      if (!ranges) byEdge.set(edge.i, ranges = []);
      ranges.push([from, to]);
      if (from === 0) for (const next of byVertex.get(edge.start) ?? []) if (next.layer === layer) queue.add(next);
      if (to === 1) for (const next of byVertex.get(edge.end) ?? []) if (next.layer === layer) queue.add(next);
    }
  }
  if (!gaps.size) return lines;
  return lines.flatMap((line) => {
    const cut = gaps.get(line);
    return cut ? subtractOpenings(line, cut) : [line];
  });
}
