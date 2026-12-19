import { latLonToEnu } from './geodesy';
import { parseLength } from './osm-length';
import type { LonLat, OsmBuilding, OsmLine } from './osm-types';
import { ribbonGeom } from './ribbon-shapes';
import type { XZ } from './roof-shapes';
import { classifyLine, isBridge, isTunnel } from './way-styles';

const MOUTH_TOLERANCE_M = 0.75;
const EPS = 1e-6;
type Span = [number, number];
type FacadeSpan = [number, number, number];
const SOLID_FACADE: readonly FacadeSpan[] = [[0, 1, -Infinity]];

const at = (p: XZ, q: XZ, t: number): XZ => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
const dir = (a: XZ, b: XZ, length: number): XZ => [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
const distance = (a: XZ, b: XZ): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * Where the line origin + t·dir runs inside a ring: [t0, t1] intervals in order (even-odd over the
 * ring's edges; a vertex on the line counted once, by the half-open edge test).
 */
export function lineInside(origin: XZ, dir: XZ, ring: readonly XZ[]): [number, number][] {
  const ts: number[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    // signed distances of the edge's ends across the line
    const da = (a[0] - origin[0]) * dir[1] - (a[1] - origin[1]) * dir[0];
    const db = (b[0] - origin[0]) * dir[1] - (b[1] - origin[1]) * dir[0];
    if ((da > 0) === (db > 0)) continue;
    const s = da / (da - db);
    const x = a[0] + (b[0] - a[0]) * s, z = a[1] + (b[1] - a[1]) * s;
    ts.push((x - origin[0]) * dir[0] + (z - origin[1]) * dir[1]);
  }
  ts.sort((p, q) => p - q);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < ts.length; i += 2) if (ts[i + 1] - ts[i] > 1e-6) out.push([ts[i], ts[i + 1]]);
  return out;
}

/** The segment's spans inside the building, with courtyards subtracted by even-odd parity. */
export function footprintSpans(p: XZ, q: XZ, rings: readonly (readonly XZ[])[]): Span[] {
  const length = distance(p, q);
  if (length < EPS) return [];
  const unit = dir(p, q, length);
  const crossings = rings.flatMap((ring) => lineInside(p, unit, ring).flat()).sort((a, b) => a - b);
  const spans: Span[] = [];
  for (let i = 0; i + 1 < crossings.length; i += 2) {
    const start = Math.max(0, crossings[i]), end = Math.min(length, crossings[i + 1]);
    if (end - start > EPS) spans.push([start / length, end / length]);
  }
  return spans;
}

function distanceToWalls(p: XZ, rings: readonly (readonly XZ[])[]): number {
  let nearest = Infinity;
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dz = b[1] - a[1], lengthSq = dx * dx + dz * dz;
    if (lengthSq < EPS) continue;
    const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / lengthSq;
    nearest = Math.min(nearest, distance(p, at(a, b, Math.max(0, Math.min(1, t)))));
  }
  return nearest;
}

function runsThrough(points: XZ[], rings: readonly (readonly XZ[])[]): boolean {
  const last = points.length - 1;
  if (last <= 0 || distance(points[0], points[last]) <= 2 * MOUTH_TOLERANCE_M
    || distanceToWalls(points[0], rings) > MOUTH_TOLERANCE_M || distanceToWalls(points[last], rings) > MOUTH_TOLERANCE_M) return false;
  let hasInterior = false;
  for (let i = 0; i < last; i++) {
    const p = points[i], q = points[i + 1], length = distance(p, q);
    if (length < EPS) continue;
    const spans = footprintSpans(p, q, rings);
    if (spans.length !== 1) return false;
    const [[from, to]] = spans;
    if (from * length > (i === 0 ? MOUTH_TOLERANCE_M : EPS)
      || (1 - to) * length > (i === last - 1 ? MOUTH_TOLERANCE_M : EPS)) return false;
    hasInterior ||= distanceToWalls(at(p, q, (from + to) / 2), rings) > MOUTH_TOLERANCE_M;
  }
  return hasInterior;
}

function surfaceRoad(tags: Record<string, string>): boolean {
  return !!tags.highway && tags.location !== 'underground' && tags.indoor !== 'yes' && !isBridge(tags)
    && tags.highway !== 'steps' && !(Number(tags.layer) < 0);
}

function buildingAtLayer(road: Record<string, string>, building: Record<string, string>): boolean {
  return Number(road.layer || 0) === Number(building.layer || 0) && building.building !== 'roof' && building['building:part'] !== 'roof';
}

/** Older archives omit covered=yes. Two mouths on the same footprint and a way inside it identify the passage. */
export function normalizeBuildingPassages(lines: OsmLine[], buildings: OsmBuilding[]): OsmLine[] {
  if (!lines.some(({ tags }) => tags.tunnel === 'yes' && surfaceRoad(tags))) return lines;
  const footprints = buildings.flatMap(({ rings, tags, boardingBridge }) => {
    const ring = rings[0];
    if (!ring || ring.length < 3 || boardingBridge) return [];
    // Cheap geographic prefilter before testing the actual wall positions in metres.
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const [lon, lat] of ring) {
      west = Math.min(west, lon); east = Math.max(east, lon);
      south = Math.min(south, lat); north = Math.max(north, lat);
    }
    return [{ rings, tags, west, east, south, north }];
  });
  return lines.map((line) => {
    const { tags, points } = line;
    if (tags.tunnel !== 'yes' || tags.covered === 'no' || !surfaceRoad(tags) || points.length < 2 || !classifyLine(tags)) return line;
    const [lon, lat] = points[0];
    const lonPad = 0.00001 / Math.max(0.01, Math.cos(lat * Math.PI / 180));
    const latPad = 0.00001;
    const project = ([x, y]: LonLat): XZ => {
      const [east, north] = latLonToEnu({ lat, lon }, y, x, 0);
      return [east, -north];
    };
    const first = points[0], last = points[points.length - 1];
    const building = footprints.some((b) => buildingAtLayer(tags, b.tags)
      && [first, last].every(([x, y]) => x >= b.west - lonPad && x <= b.east + lonPad && y >= b.south - latPad && y <= b.north + latPad)
      && runsThrough(points.map(project), b.rings.map((ring) => ring.map(project))));
    return building ? { ...line, tags: { ...tags, tunnel: 'building_passage' } } : line;
  });
}

export function isCoveredRoad({ tags }: OsmLine): boolean {
  return surfaceRoad(tags) && !isTunnel(tags) && (tags.tunnel === 'building_passage' || tags.covered === 'yes');
}

export function passageRibbon(line: OsmLine, points: XZ[], rings: XZ[][], building: Record<string, string>) {
  if (!buildingAtLayer(line.tags, building) || !runsThrough(points, rings)) return undefined;
  const style = classifyLine(line.tags);
  if (!style) return undefined;
  const half = style.width / 2 + (style.shoulder ?? 0);
  const first = points[0], last = points[points.length - 1];
  const startDir = dir(points[1], first, distance(points[1], first));
  const endDir = dir(points[points.length - 2], last, distance(points[points.length - 2], last));
  // Continue the ribbon past the mapped mouths so its edges reach an oblique facade.
  const reach = 2 * half + MOUTH_TOLERANCE_M;
  const start: XZ = [first[0] + startDir[0] * reach, first[1] + startDir[1] * reach];
  const end: XZ = [last[0] + endDir[0] * reach, last[1] + endDir[1] * reach];
  const { tris, outline } = ribbonGeom([start, ...points.slice(1, -1), end], half, { capStart: false, capEnd: false }, 1);
  const triangles: XZ[][] = [];
  for (let i = 0; i < tris.length; i += 3) triangles.push(tris.slice(i, i + 3));
  const height = parseLength(line.tags['maxheight:physical']) ?? parseLength(line.tags.maxheight) ?? 0;
  return { triangles, outline, clearance: height > 0 ? height : style.path ? 2.7 : 4 };
}

export interface BuildingPassage {
  triangles: XZ[][];
  outline: XZ[][];
  top: number;
}

/** Partition a facade edge by the clearance to leave beneath it. Keep facade coordinates on the original edge. */
export function facadeSpans(p: XZ, q: XZ, passages: BuildingPassage[]): readonly FacadeSpan[] {
  if (!passages.length) return SOLID_FACADE;
  const openings = passages.flatMap(({ triangles, top }) => triangles.flatMap((tri) =>
    footprintSpans(p, q, [tri]).map(([lo, hi]) => ({ lo, hi, top }))));
  if (!openings.length) return SOLID_FACADE;
  const ends = [0, ...openings.flatMap(({ lo, hi }) => [lo, hi]), 1].sort((a, b) => a - b);
  const spans: FacadeSpan[] = [];
  for (let i = 0; i + 1 < ends.length; i++) {
    const lo = ends[i], hi = ends[i + 1];
    if (hi - lo < EPS) continue;
    const middle = (lo + hi) / 2;
    let top = -Infinity;
    for (const opening of openings) if (opening.lo < middle && opening.hi > middle) top = Math.max(top, opening.top);
    const previous = spans[spans.length - 1];
    if (previous?.[2] === top) previous[1] = hi;
    else spans.push([lo, hi, top]);
  }
  return spans;
}

/** The part of a floor triangle under a convex piece of the passage ribbon. */
export function clipPassageCeiling(triangle: XZ[], clip: XZ[]): XZ[] {
  const side = (a: XZ, b: XZ, p: XZ) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const sign = Math.sign(side(clip[0], clip[1], clip[2]));
  if (!sign) return [];
  let poly = triangle;
  for (let k = 0; k < clip.length && poly.length; k++) {
    const a = clip[k], b = clip[(k + 1) % clip.length];
    const next: XZ[] = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const dp = sign * side(a, b, p), dq = sign * side(a, b, q);
      if (dp >= 0) next.push(p);
      if ((dp < 0) !== (dq < 0)) next.push(at(p, q, dp / (dp - dq)));
    }
    poly = next;
  }
  return poly;
}
