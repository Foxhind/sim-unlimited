/**
 * A short "tunnel" that is only the passage under the ways crossing over it (the East London line
 * mapped as a tunnel through Thameslink's embankment at South Bermondsey): no hill over it, only
 * them. Drawn as a tunnel it ends at the foot of their embankment, the ground pulled up from its bed
 * to theirs a few metres on (a tent); drawn as what it is, it runs on under them on the ground, and
 * each of them crosses it on a short bridge (road-levels lifts a bridge over what it crosses, by the
 * two beds' heights where it knows them: barely over an embankment's own height).
 *
 * A tunnel is such a passage when it is no longer than what crosses over it is wide, with
 * UNDERPASS_MARGIN_M either side (a tunnel under a hill is longer than the road over it), and it
 * comes out at both ends onto ways of its own kind. Paths keep theirs (a footway's underpass has its
 * stairs and canopy: osm-mesher buildCanopy).
 */
import type { LonLat, OsmLine } from './osm-types';
import { classifyLine, isTunnel, roadLayer } from './way-styles';

/** a passage this much longer than the ways over it are wide, at each end, is still one */
export const UNDERPASS_MARGIN_M = 8;
/** a bridge over the passage reaches this far past its sides */
export const UNDERPASS_SPAN_PAD_M = 2;

const M_LAT = 111320;

/** where segments ab and cd cross: t along ab and u along cd, or undefined */
function cross(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): { t: number; u: number } | undefined {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return undefined;
  const qx = c[0] - a[0], qy = c[1] - a[1];
  const t = (qx * sy - qy * sx) / den, u = (qx * ry - qy * rx) / den;
  // through each other: not where one only touches the other's end
  const e = 1e-6;
  return t > e && t < 1 - e && u > e && u < 1 - e ? { t, u } : undefined;
}

/** the ways with the short passages under others on the ground, and those others on bridges over them */
export function underbridges(lines: OsmLine[]): OsmLine[] {
  const key = (p: LonLat) => `${p[0]},${p[1]}`;
  const carried = (l: OsmLine) => (!!l.tags.highway || !!l.tags.railway) && !!classifyLine(l.tags) && !classifyLine(l.tags)!.path;
  // the ends of the ways on the ground of each kind (roads, railways)
  const groundEnds = new Set<string>();
  for (const l of lines) {
    if (!carried(l) || isTunnel(l.tags)) continue;
    const kind = l.tags.railway ? 'r' : 'h';
    for (const p of l.points) groundEnds.add(`${kind}|${key(p)}`);
  }
  /** per crossing way, where along it (metres) a passage crosses and how far either side its bridge reaches */
  const spans = new Map<OsmLine, { at: number; reach: number }[]>();
  const opened = new Set<OsmLine>();
  for (const tunnel of lines) {
    if (tunnel.tags.location === 'underground' || !carried(tunnel) || !isTunnel(tunnel.tags) || tunnel.points.length < 2) continue;
    const kind = tunnel.tags.railway ? 'r' : 'h';
    const first = tunnel.points[0], last = tunnel.points[tunnel.points.length - 1];
    if (!groundEnds.has(`${kind}|${key(first)}`) || !groundEnds.has(`${kind}|${key(last)}`)) continue;
    // metres round the tunnel's first point
    const kx = M_LAT * Math.cos((first[1] * Math.PI) / 180);
    const xy = (p: LonLat): [number, number] => [(p[0] - first[0]) * kx, (p[1] - first[1]) * M_LAT];
    const tp = tunnel.points.map(xy);
    let length = 0;
    for (let i = 1; i < tp.length; i++) length += Math.hypot(tp[i][0] - tp[i - 1][0], tp[i][1] - tp[i - 1][1]);
    const layer = roadLayer(tunnel.tags), half = classifyLine(tunnel.tags)!.width / 2;
    const over: { line: OsmLine; at: number; width: number }[] = [];
    const own = new Set(tunnel.points.map(key));
    for (const o of lines) {
      if (o === tunnel || !carried(o) || isTunnel(o.tags) || roadLayer(o.tags) <= layer) continue;
      // a way it joins (its own line on, a viaduct it comes out onto) is not over it
      if (o.points.some((p) => own.has(key(p)))) continue;
      const op = o.points.map(xy);
      let along = 0;
      for (let j = 0; j + 1 < op.length; j++) {
        const seg = Math.hypot(op[j + 1][0] - op[j][0], op[j + 1][1] - op[j][1]);
        for (let i = 0; i + 1 < tp.length; i++) {
          const c = cross(tp[i], tp[i + 1], op[j], op[j + 1]);
          if (c) over.push({ line: o, at: along + c.u * seg, width: classifyLine(o.tags)!.width });
        }
        along += seg;
      }
    }
    if (!over.length) continue;
    const covered = over.reduce((s, o) => s + o.width, 0);
    if (length > covered + 2 * UNDERPASS_MARGIN_M) continue;
    opened.add(tunnel);
    for (const o of over) {
      const list = spans.get(o.line) ?? [];
      list.push({ at: o.at, reach: half + UNDERPASS_SPAN_PAD_M });
      spans.set(o.line, list);
    }
  }
  if (!opened.size) return lines;

  const out: OsmLine[] = [];
  for (const l of lines) {
    if (opened.has(l)) {
      const tags = { ...l.tags };
      delete tags.tunnel;
      out.push({ ...l, tags });
      continue;
    }
    const s = spans.get(l);
    if (!s) {
      out.push(l);
      continue;
    }
    out.push(...splitOver(l, s));
  }
  return out;
}

/** a way cut into pieces on the ground and pieces on bridges over the passages (`spans`, metres along it) */
function splitOver(line: OsmLine, spans: { at: number; reach: number }[]): OsmLine[] {
  const first = line.points[0], kx = M_LAT * Math.cos((first[1] * Math.PI) / 180);
  const cum = [0];
  for (let i = 1; i < line.points.length; i++) {
    const a = line.points[i - 1], b = line.points[i];
    cum.push(cum[i - 1] + Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * M_LAT));
  }
  const total = cum[cum.length - 1];
  // the bridged stretches, merged where they meet
  const runs = spans.map((s) => [Math.max(0, s.at - s.reach), Math.min(total, s.at + s.reach)] as [number, number]).sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of runs) {
    const m = merged[merged.length - 1];
    if (m && r[0] <= m[1]) m[1] = Math.max(m[1], r[1]);
    else merged.push([...r]);
  }
  const pointAt = (d: number): LonLat => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const t = cum[i] > cum[i - 1] ? (d - cum[i - 1]) / (cum[i] - cum[i - 1]) : 0;
    const a = line.points[i - 1], b = line.points[i];
    return t <= 0 ? a : t >= 1 ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  /** the way's points from d0 to d1, the cut points at either end */
  const piece = (d0: number, d1: number): LonLat[] => {
    const pts: LonLat[] = [pointAt(d0)];
    for (let i = 0; i < cum.length; i++) if (cum[i] > d0 + 1e-6 && cum[i] < d1 - 1e-6) pts.push(line.points[i]);
    pts.push(pointAt(d1));
    return pts;
  };
  const bridged = { ...line.tags, bridge: 'yes', layer: String(Math.max(1, roadLayer(line.tags))) };
  const out: OsmLine[] = [];
  let at = 0;
  for (const [d0, d1] of merged) {
    if (d0 > at + 1e-3) out.push({ ...line, points: piece(at, d0) });
    out.push({ ...line, points: piece(d0, d1), tags: bridged });
    at = d1;
  }
  if (total > at + 1e-3) out.push({ ...line, points: piece(at, total) });
  return out;
}
