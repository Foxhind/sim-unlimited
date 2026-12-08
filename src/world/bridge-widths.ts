import { latLonToEnu } from './geodesy';
import type { OsmLine } from './osm-types';
import { classifyLine, isBridge, isOnewayRoad, osmWidthM, roadLayer, widthFromLanes } from './way-styles';

interface Segment {
  x: number;
  y: number;
  dx: number;
  dy: number;
  length: number;
}

/** Compare the separation along the part of two opposing segments that runs side by side. */
function paired(a: Segment, b: Segment, laneHalf: number, taggedHalf: number): boolean {
  const dot = a.dx * b.dx + a.dy * b.dy;
  if (dot > -0.98) return false;
  const x = b.x - a.x, y = b.y - a.y;
  const along = x * a.dx + y * a.dy;
  const from = Math.max(0, along + dot * b.length), to = Math.min(a.length, along);
  if (to - from < Math.min(a.length, b.length) / 2) return false;
  const across = a.dx * y - a.dy * x;
  const slope = (a.dx * b.dy - a.dy * b.dx) / dot;
  const near = across + (from - along) * slope, far = across + (to - along) * slope;
  return near * far > 0 && Math.min(Math.abs(near), Math.abs(far)) >= laneHalf
    && Math.max(Math.abs(near), Math.abs(far)) < taggedHalf;
}

/** Some divided bridges repeat the entire deck width on both one-way carriageways. */
export function normalizeBridgeWidths(lines: OsmLine[]): OsmLine[] {
  const groups = new Map<string, { line: OsmLine; width: number; laneWidth: number }[]>();
  for (const line of lines) {
    const { tags } = line;
    if (!tags.name || !tags.highway || !isBridge(tags) || !isOnewayRoad(tags)) continue;
    const width = osmWidthM(tags.width), laneWidth = widthFromLanes(tags.lanes);
    if (width === undefined || laneWidth === undefined || width <= 2 * laneWidth) continue;
    const style = classifyLine(tags);
    if (!style || style.path) continue;
    const key = JSON.stringify([tags.name, tags.highway, roadLayer(tags), width]);
    const group = groups.get(key);
    const road = { line, width, laneWidth };
    if (group) group.push(road);
    else groups.set(key, [road]);
  }

  const shared = new Set<OsmLine>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [lon, lat] = group[0].line.points[0];
    const origin = { lon, lat };
    const roads = group.map((road) => {
      const { points, tags } = road.line;
      const xy = points.map(([lon, lat]) => latLonToEnu(origin, lat, lon, 0));
      if (tags.oneway === '-1') xy.reverse();
      const segments = xy.slice(1).flatMap(([x, y], i): Segment[] => {
        const [ax, ay] = xy[i];
        const dx = x - ax, dy = y - ay, length = Math.hypot(dx, dy);
        return length > 0 ? [{ x: ax, y: ay, dx: dx / length, dy: dy / length, length }] : [];
      });
      return { ...road, segments };
    });
    for (const [i, a] of roads.entries()) for (let j = i + 1; j < roads.length; j++) {
      const b = roads[j];
      const laneHalf = (a.laneWidth + b.laneWidth) / 2;
      if (a.segments.some((p) => b.segments.some((q) => paired(p, q, laneHalf, a.width / 2)))) {
        shared.add(a.line);
        shared.add(b.line);
      }
    }
  }
  if (!shared.size) return lines;
  return lines.map((line) => {
    if (!shared.has(line)) return line;
    const tags = { ...line.tags };
    delete tags.width;
    return { ...line, tags };
  });
}
