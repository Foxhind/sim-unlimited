import type { LonLat, OsmLine } from './osm-types';
import { classifyLine, isBridge, isTunnel } from './way-styles';

type XZ = [number, number];
type Range = [number, number];
type RoadSegment = { a: XZ; b: XZ; half: number };

export function pipeCrossingRoads(lines: OsmLine[], project: (p: LonLat) => XZ): RoadSegment[] {
  const roads: RoadSegment[] = [];
  for (const { points, tags } of lines) {
    if (!tags.highway || isBridge(tags) || isTunnel(tags) || Number(tags.layer) < 0) continue;
    const style = classifyLine(tags);
    if (!style || style.path) continue;
    const half = style.width / 2 + (style.shoulder ?? 0);
    const path = points.map(project);
    for (let i = 1; i < path.length; i++) roads.push({ a: path[i - 1], b: path[i], half });
  }
  return roads;
}

/** Road crossings measured along the entire pipe, including across its mapped bends. */
export function pipeCrossings(path: XZ[], distances: number[], roads: RoadSegment[], radius: number): Range[] {
  const spans: Range[] = [];
  for (let i = 1; i < path.length; i++) {
    const [x, z] = path[i - 1], [bx, bz] = path[i];
    const dx = bx - x, dz = bz - z, length = distances[i] - distances[i - 1];
    if (length < 0.01) continue;
    for (const { a, b, half } of roads) {
      if (Math.max(x, bx) < Math.min(a[0], b[0]) || Math.min(x, bx) > Math.max(a[0], b[0]) ||
          Math.max(z, bz) < Math.min(a[1], b[1]) || Math.min(z, bz) > Math.max(a[1], b[1])) continue;
      const rx = b[0] - a[0], rz = b[1] - a[1], den = dx * rz - dz * rx;
      if (Math.abs(den) < 1e-6) continue;
      const ax = a[0] - x, az = a[1] - z;
      const t = (ax * rz - az * rx) / den, u = (ax * dz - az * dx) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      const centre = distances[i - 1] + length * t;
      // A skew crossing needs a longer span. Add room for the elbows outside the shoulder.
      const reach = (half + 1 + 2 * radius) * length * Math.hypot(rx, rz) / Math.abs(den);
      spans.push([centre - reach, centre + reach]);
    }
  }
  const merged: Range[] = [];
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1] + 2 * radius) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}
