import { EARTH_R } from './geodesy';
import { signedOutlineDistance } from './level-outline';
import { parseLength } from './osm-length';
import { outlineKey, type BuildingFoundation, type LonLat, type OsmArea, type OsmBuilding, type OsmLine } from './osm-types';
import { roofFrame } from './roof-shapes';

export interface BoardingBridgeOutline {
  fixed: LonLat[];
  tunnel: LonLat[];
  cab: LonLat[];
  entry?: LonLat;
  /** The entry of this outline shares an edge with the terminal footprint. */
  connected?: boolean;
}

export const isJetBridge = (tags: Record<string, string>): boolean => tags.aeroway === 'jet_bridge';
export const isAirportTerminal = (tags: Record<string, string>): boolean => tags.aeroway === 'terminal' || tags.building === 'terminal';

const LAT_M = EARTH_R * Math.PI / 180;
const MIN_RUN_M = 12, MAX_RUN_M = 60;
const MIN_ENTRY_M = 2, MAX_WIDTH_M = 8;
const DEFAULT_WIDTH_M = 3.2;
const APRON_REACH_M = 6;
const SAME_OUTLINE_M = 0.8;

const sub = ([x, y]: LonLat, [a, b]: LonLat): LonLat => [x - a, y - b];
const dot = ([x, y]: LonLat, [a, b]: LonLat): number => x * a + y * b;
const norm = (v: LonLat): LonLat => { const m = Math.hypot(...v) || 1; return [v[0] / m, v[1] / m]; };
const lerp = (a: LonLat, b: LonLat, t: number): LonLat => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
const same = (a: LonLat, b: LonLat): boolean => a[0] === b[0] && a[1] === b[1];
const open = (ring: LonLat[]): LonLat[] => ring.length > 1 && same(ring[0], ring[ring.length - 1]) ? ring.slice(0, -1) : ring;
const close = (ring: LonLat[]): LonLat[] => [...open(ring), ring[0]];

function projection([lon, lat]: LonLat) {
  const lonM = LAT_M * Math.cos(lat * Math.PI / 180);
  return {
    toM: ([x, y]: LonLat): LonLat => [(x - lon) * lonM, (y - lat) * LAT_M],
    toLL: ([x, y]: LonLat): LonLat => [lon + x / lonM, lat + y / LAT_M],
  };
}

/** Both halves share the two cut vertices, and the far ring starts at the new joint. */
function cutAcross(ring: LonLat[], station: (p: LonLat) => number): [LonLat[], LonLat[]] | undefined {
  const near: LonLat[] = [], far: LonLat[] = [];
  let cuts = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const x = station(a), y = station(b);
    (x <= 0 ? near : far).push(a);
    if ((x <= 0) === (y <= 0)) continue;
    const p = lerp(a, b, x / (x - y));
    if (x !== 0 && y !== 0) near.push(p);
    far.push(x === 0 ? a : y === 0 ? b : p);
    cuts++;
  }
  return cuts === 2 && near.length >= 3 && far.length >= 3 ? [near, far] : undefined;
}

function fromOutline(ring: LonLat[], along: (p: LonLat) => number, length: number): BoardingBridgeOutline | undefined {
  const first = cutAcross(ring, (p) => along(p) - length * 0.52);
  const second = first && cutAcross(first[1], (p) => along(p) - length + Math.min(3, length * 0.19));
  return first && second ? { fixed: first[0], tunnel: second[0], cab: second[1] } : undefined;
}

function sliceWidth(ring: LonLat[], station: number): number {
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [a, x] = ring[i], [b, y] = ring[(i + 1) % ring.length];
    if ((a > station) === (b > station)) continue;
    const q = x + (y - x) * (station - a) / (b - a);
    low = Math.min(low, q);
    high = Math.max(high, q);
  }
  return high - low;
}

interface TerminalCut {
  start: LonLat;
  end: LonLat;
  tip: LonLat;
  interior: number[];
  bridge: OsmBuilding;
}

function terminalCuts(ring: LonLat[], aprons: LonLat[][][], mapped: OsmBuilding[]): TerminalCut[] {
  if (ring.length < 6 || (!aprons.length && !mapped.length)) return [];
  const { toM, toLL } = projection(ring[0]);
  const local = ring.map(toM), n = local.length;
  const ccw = local.reduce((area, [x, y], i) => {
    const [a, b] = local[(i + 1) % n];
    return area + x * b - a * y;
  }, 0) > 0;
  const span = MAX_RUN_M * 2 + MAX_WIDTH_M * 3;
  const airside = aprons.map((area) => area.map((loop) => loop.map(toM)));
  const tagged = mapped.map((b) => b.rings.map((loop) => loop.map(toM)));
  const candidates: (TerminalCut & { score: number })[] = [];
  const nextAt = (i: number) => local[i % n];
  for (let i = 0; i < n; i++) {
    const a = local[i], incoming = norm(sub(a, nextAt(i + n - 1)));
    let perimeter = 0;
    for (let j = i + 1; j < i + n - 2; j++) {
      const b = nextAt(j);
      perimeter += Math.hypot(...sub(b, nextAt(j - 1)));
      if (perimeter > span) break;
      if (j < i + 3 || perimeter < MIN_RUN_M * 2) continue;
      const width = Math.hypot(...sub(b, a));
      if (width < MIN_ENTRY_M || width > MAX_WIDTH_M) continue;
      const wall = norm(sub(b, a)), outgoing = norm(sub(nextAt(j + 1), b));
      if (Math.min(dot(wall, incoming), dot(wall, outgoing)) < 0.72) continue;
      // The two edges of the terminal wall must line up across the entrance of the protrusion.
      const path = Array.from({ length: j - i + 1 }, (_, k) => ring[(i + k) % n]);
      const origin = lerp(a, b, 0.5), acrossWall: LonLat = [-wall[1], wall[0]];
      const points = path.map(toM);
      const signed = points.map((p) => dot(sub(p, origin), acrossWall) * (ccw ? -1 : 1));
      const depth = Math.max(...signed);
      if (depth < MIN_RUN_M || depth > MAX_RUN_M || Math.min(...signed) < -0.6) continue;
      const tips = points.filter((_, k) => signed[k] >= depth - 2.5);
      const tip = tips.reduce<LonLat>(([x, y], p) => [x + p[0] / tips.length, y + p[1] / tips.length], [0, 0]);
      const axis = norm(sub(tip, origin)), normal: LonLat = [-axis[1], axis[0]];
      // Measure across the corridor at several stations. A slight bend moves its centre, not its width.
      const profile = points.map((p): LonLat => [dot(sub(p, origin), axis), dot(sub(p, origin), normal)]);
      const length = Math.max(...profile.map(([d]) => d));
      const narrow = Math.max(width, ...[0.15, 0.35, 0.55, 0.75, 0.9].map((t) => sliceWidth(profile, length * t)));
      if (narrow > MAX_WIDTH_M || depth < 3.5 * narrow) continue;
      if (!airside.some((area) => signedOutlineDistance(area, ...tip) <= APRON_REACH_M) &&
        !tagged.some((bridge) => signedOutlineDistance(bridge, ...tip) <= 3)) continue;
      const along = (p: LonLat) => dot(sub(toM(p), origin), axis);
      const outline = fromOutline(path, along, length);
      if (!outline) continue;
      candidates.push({ start: path[0], end: path[path.length - 1], tip: toLL(tip), score: depth,
        interior: path.slice(1, -1).map((_, k) => (i + k + 1) % n),
        bridge: { rings: [close(path)], tags: {}, boardingBridge: { ...outline, connected: true } } });
    }
  }
  const used = new Set<number>();
  return candidates.sort((a, b) => b.score - a.score).filter(({ interior }) => {
    if (interior.some((i) => used.has(i) || used.has((i + 1) % n) || used.has((i + n - 1) % n))) return false;
    for (const i of interior) used.add(i);
    return true;
  });
}

const distanceTo = (rings: LonLat[][][], p: LonLat): number => rings.reduce((d, r) => Math.min(d, signedOutlineDistance(r, ...p)), Infinity);

function reverseBridge(terminals: LonLat[][][], aprons: LonLat[][][], start: LonLat, end: LonLat): boolean {
  const a = distanceTo(terminals, start), b = distanceTo(terminals, end);
  if (Math.min(a, b) <= 4 && Math.abs(a - b) > 1) return b < a;
  // Some maps do not have a terminal footprint. Its end is usually farther from the apron.
  return distanceTo(aprons, start) + 1 < distanceTo(aprons, end);
}

function mappedLine(line: OsmLine, terminals: OsmBuilding[], aprons: LonLat[][][]): OsmBuilding | undefined {
  if (line.points.length < 2) return undefined;
  const { toM, toLL } = projection(line.points[0]);
  const path = line.points.map(toM).filter((p, i, pts) => !i || Math.hypot(...sub(p, pts[i - 1])) > 0.02);
  if (path.length < 2 || same(path[0], path[path.length - 1])) return undefined;
  const terminalRings = terminals.map((b) => b.rings.map((r) => close(r).map(toM)));
  if (reverseBridge(terminalRings, aprons.map((rs) => rs.map((r) => r.map(toM))), path[0], path[path.length - 1])) path.reverse();
  const segments = path.slice(1).map((p, i) => Math.hypot(...sub(p, path[i])));
  const length = segments.reduce((a, b) => a + b, 0);
  if (length < 2) return undefined;
  const half = Math.max(0.7, Math.min(5, (parseLength(line.tags.width) ?? DEFAULT_WIDTH_M) / 2));
  const hinge = length * 0.32, cabStart = length - Math.min(3, length * 0.22);
  const stations = [0, hinge, cabStart, length];
  let distance = 0;
  segments.forEach((segment, i) => {
    distance += segment;
    if (i < segments.length - 1 && stations.every((d) => Math.abs(d - distance) > 0.01)) stations.push(distance);
  });
  stations.sort((a, b) => a - b);
  const at = (d: number): LonLat => {
    let i = 0;
    while (i < segments.length - 1 && d > segments[i]) d -= segments[i++];
    return lerp(path[i], path[i + 1], d / segments[i]);
  };
  const centers = stations.map(at);
  const sides = centers.map((p, i) => {
    const a = i > 0 ? norm(sub(p, centers[i - 1])) : norm(sub(centers[1], p));
    const b = i < centers.length - 1 ? norm(sub(centers[i + 1], p)) : a;
    const bisector = dot(a, b) < -0.4 ? b : norm([a[0] + b[0], a[1] + b[1]]);
    const w = half * (stations[i] > cabStart ? 1.18 : 1) / Math.max(0.65, dot(a, bisector));
    return [toLL([p[0] - bisector[1] * w, p[1] + bisector[0] * w]), toLL([p[0] + bisector[1] * w, p[1] - bisector[0] * w])];
  });
  const section = (start: number, end: number) => {
    const part = sides.slice(start, end + 1);
    return part.map((pair) => pair[0]).concat(part.map((pair) => pair[1]).reverse());
  };
  const h = stations.indexOf(hinge), c = stations.indexOf(cabStart), end = sides.length - 1;
  return { rings: [close(section(0, end))], tags: line.tags,
    boardingBridge: { fixed: section(0, h), tunnel: section(h, c), cab: section(c, end) } };
}

function mappedArea(area: OsmArea, terminals: OsmBuilding[], aprons: LonLat[][][]): OsmBuilding | undefined {
  const ring = open(area.rings[0] ?? []);
  if (ring.length < 3) return undefined;
  const { toM, toLL } = projection(ring[0]);
  const pts = ring.map(toM), frame = roofFrame(pts, {});
  const [x, y] = frame.origin, [dx, dy] = frame.u;
  const start: LonLat = [x - dx * frame.halfU, y - dy * frame.halfU];
  const end: LonLat = [x + dx * frame.halfU, y + dy * frame.halfU];
  const reverse = reverseBridge(terminals.map((b) => b.rings.map((r) => close(r).map(toM))),
    aprons.map((rs) => rs.map((r) => r.map(toM))), start, end);
  const along = (p: LonLat) => dot(sub(toM(p), reverse ? end : start), frame.u) * (reverse ? -1 : 1);
  // Start walking at the terminal end so the cuts in the shell have the same winding as the outline.
  const root = ring.reduce((i, p, j) => along(p) < along(ring[i]) ? j : i, 0);
  const outline = fromOutline([...ring.slice(root), ...ring.slice(0, root)], along, frame.halfU * 2);
  return outline && { rings: area.rings, tags: area.tags, boardingBridge: { ...outline, entry: toLL(reverse ? end : start) } };
}

function trimFoundation(ring: LonLat[], cuts: TerminalCut[]): LonLat[] {
  const { toM } = projection(ring[0]);
  const points = open(ring), n = points.length;
  const projected = points.map(toM);
  const near = (p: LonLat) => {
    const at = toM(p);
    let distance = SAME_OUTLINE_M, index = -1;
    projected.forEach((q, i) => {
      const d = Math.hypot(...sub(q, at));
      if (d < distance) { distance = d; index = i; }
    });
    return index;
  };
  const remove = new Set<number>();
  for (const cut of cuts) {
    const i = near(cut.start), j = near(cut.end);
    if (i < 0 || j < 0 || i === j) continue;
    const tip = toM(cut.tip);
    const arc = (a: number, b: number) => Array.from({ length: (b - a + n - 1) % n }, (_, k) => (a + k + 1) % n);
    const first = arc(i, j), second = arc(j, i);
    const tipDistance = (arc: number[]) => Math.min(...arc.map((k) => Math.hypot(...sub(projected[k], tip))));
    const a = tipDistance(first), b = tipDistance(second);
    if (Math.min(a, b) > 5) continue;
    for (const k of a < b ? first : second) remove.add(k);
  }
  return close(points.filter((_, i) => !remove.has(i)));
}

export function separateTerminalBridges(buildings: OsmBuilding[], terminals: OsmBuilding[], areas: OsmArea[], bridgeAreas: OsmArea[],
  bridgeLines: OsmLine[], foundations: BuildingFoundation[] | undefined): { buildings: OsmBuilding[]; foundations: BuildingFoundation[] | undefined } {
  if (!terminals.length && !bridgeAreas.length && !bridgeLines.length) return { buildings, foundations };
  const aprons = areas.filter(({ tags }) => tags.aeroway === 'apron').map((a) => a.rings.map(close));
  const mapped = bridgeAreas.map((a) => mappedArea(a, terminals, aprons)).filter((b) => b !== undefined);
  const matches = (b: OsmBuilding, ring: LonLat[]) => {
    const { toM } = projection(ring[0]);
    const r = [ring.map(toM)], outline = b.boardingBridge!;
    const center = (section: LonLat[]) => lerp(section[0], section[section.length - 1], 0.5);
    return [center(outline.tunnel), center(outline.cab)].every((p) => signedOutlineDistance(r, ...toM(p)) <= SAME_OUTLINE_M);
  };
  for (const line of bridgeLines) {
    const b = mappedLine(line, terminals, aprons);
    if (b && !mapped.some((p) => matches(b, close(p.rings[0])))) mapped.push(b);
  }
  const inferred: OsmBuilding[] = [];
  const cutFoundations = new Map<string, { key: string; cuts: TerminalCut[] }>();
  buildings = buildings.map((terminal) => {
    const ring = terminal.rings[0];
    if (!isAirportTerminal(terminal.tags) || !ring?.length) return terminal;
    const points = open(ring), cuts = terminalCuts(points, aprons, mapped);
    if (!cuts.length) return terminal;
    const remove = new Set(cuts.flatMap((c) => c.interior));
    const shortened = close(points.filter((_, i) => !remove.has(i)));
    cutFoundations.set(outlineKey(ring), { key: outlineKey(shortened), cuts });
    for (const { bridge } of cuts) {
      const i = mapped.findIndex((b) => matches(b, bridge.rings[0]));
      if (i >= 0) {
        // Use the tagged bridge's metadata, and keep its detailed footprint from the terminal outline.
        const [tagged] = mapped.splice(i, 1);
        bridge.tags = tagged.tags;
      }
      inferred.push(bridge);
    }
    return { ...terminal, rings: [shortened, ...terminal.rings.slice(1)] };
  });
  return {
    buildings: buildings.concat(mapped, inferred),
    foundations: cutFoundations.size ? foundations?.map((f) => {
      const related = (f.buildingOutlines ?? [outlineKey(f.rings[0])]).map((key) => ({ key, entry: cutFoundations.get(key) }));
      const cuts = related.flatMap(({ entry }) => entry?.cuts ?? []);
      return cuts.length ? { rings: [trimFoundation(f.rings[0], cuts), ...f.rings.slice(1)],
        buildingOutlines: related.map(({ key, entry }) => entry?.key ?? key) } : f;
    }) : foundations,
  };
}
