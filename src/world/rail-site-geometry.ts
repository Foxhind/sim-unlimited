import { clipRing, clipSegment } from './clip';
import type { SolidMesh } from './crane-mesher';
import { enuToLatLon, latLonToEnu, tileBounds, tileCenter, type Tile, type Vec3 } from './geodesy';
import type { LonLat, OsmLine } from './osm-types';
import type { P2 } from './ribbon-shapes';
import type { HeightSampler } from './terrain-source';
import { classifyLine, isBridge, isTunnel, RAIL_KINDS, roadLayer } from './way-styles';

export type RailHeight = (line: OsmLine, at: LonLat, d: number) => number;

export const mixPoint = (a: P2, b: P2, t: number): P2 =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const dot = (a: P2, b: P2): number => a[0] * b[0] + a[1] * b[1];
export const delta = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
export const shift = (a: P2, dir: P2, metres: number): P2 => [a[0] + metres * dir[0], a[1] + metres * dir[1]];
export const across = ([x, z]: P2): P2 => [-z, x];
export const above = ([x, z]: P2, y: number): Vec3 => [x, y, z];

export function visibleRailSite(tags: Record<string, string>): boolean {
  return tags.indoor !== 'yes' && !['indoor', 'underground', 'underwater'].includes(tags.location) &&
    !(Number(tags.layer) < 0) && !isTunnel(tags);
}

export interface SiteSegment {
  line: OsmLine;
  a: P2;
  b: P2;
  llA: LonLat;
  llB: LonLat;
  dir: P2;
  length: number;
  d: number;
  layer: number;
  raised: boolean;
  half: number;
  path: boolean;
}

export function onSegment(p: P2, seg: SiteSegment): number {
  return Math.max(0, Math.min(1, dot(delta(p, seg.a), seg.dir) / seg.length));
}

export function railSiteGeometry(tile: Tile, lines: readonly OsmLine[], ground: HeightSampler, railHeight: RailHeight, useRoads: boolean) {
  const centre = tileCenter(tile), bounds = tileBounds(tile);
  const project = ([lon, lat]: LonLat): P2 => {
    const [x, north] = latLonToEnu(centre, lat, lon, 0);
    return [x, -north];
  };
  const geographic = ([x, z]: P2): LonLat => {
    const { lon, lat } = enuToLatLon(centre, x, -z, 0);
    return [lon, lat];
  };
  const groundAt = (p: P2): number => Math.max(0, ground(...geographic(p)));
  const owns = ([lon, lat]: LonLat): boolean => lon >= bounds.west && lon < bounds.east && lat > bounds.south && lat <= bounds.north;
  const clipped = (poly: P2[]): P2[] => clipRing(poly.map(geographic), bounds).slice(0, -1).map(project);
  const surface = (mesh: SolidMesh, poly: P2[], height: (p: P2) => number, ramp: number): void => {
    const verts = clipped(poly).map((p) => above(p, height(p)));
    for (let i = 1; i + 1 < verts.length; i++) mesh.face([verts[0], verts[i], verts[i + 1]], [0, 1, 0], ramp);
  };

  const cellSize = 40;
  const cell = (m: number): number => Math.floor(m / cellSize);
  const rails = new Map<string, SiteSegment[]>(), roads = new Map<string, SiteSegment[]>();
  const latPad = 130 / 111320;
  const lonPad = latPad / Math.max(0.1, Math.cos(centre.lat * Math.PI / 180));
  const reach = { west: bounds.west - lonPad, east: bounds.east + lonPad, south: bounds.south - latPad, north: bounds.north + latPad };
  for (const line of lines) {
    const { tags, points } = line;
    const track = RAIL_KINDS.has(tags.railway);
    const highway = useRoads && !!tags.highway;
    if ((!track && !highway) || !visibleRailSite(tags)) continue;
    const style = classifyLine(tags);
    const layer = roadLayer(tags), raised = isBridge(tags);
    let a = points[0] && project(points[0]), d = 0;
    for (let i = 1; i < points.length; i++) {
      const b = project(points[i]), [dx, dz] = delta(b, a), length = Math.hypot(dx, dz);
      if (length < 0.01) continue;
      const [llA, llB] = [points[i - 1], points[i]];
      const range = clipSegment(llA, llB, reach);
      if (range) {
        const seg: SiteSegment = { line, a, b, llA, llB, length, dir: [dx / length, dz / length], d, layer, raised,
          half: (style?.width ?? 3) / 2, path: !!style?.path };
        const cells = track && highway && style ? [rails, roads] : track ? [rails] : style ? [roads] : [];
        const count = Math.max(1, Math.ceil((range[1] - range[0]) * length / cellSize));
        for (let step = 0; step < count; step++) {
          const p = mixPoint(a, b, range[0] + (range[1] - range[0]) * step / count);
          const q = mixPoint(a, b, range[0] + (range[1] - range[0]) * (step + 1) / count);
          for (let x = cell(Math.min(p[0], q[0])); x <= cell(Math.max(p[0], q[0])); x++) {
            for (let z = cell(Math.min(p[1], q[1])); z <= cell(Math.max(p[1], q[1])); z++) {
              const key = `${x},${z}`;
              for (const map of cells) {
                let list = map.get(key);
                if (!list) map.set(key, list = []);
                if (list[list.length - 1] !== seg) list.push(seg);
              }
            }
          }
        }
      }
      d += length;
      a = b;
    }
  }
  function nearby([x, z]: P2, range: number, track = true): Set<SiteSegment> {
    const map = track ? rails : roads;
    const found = new Set<SiteSegment>();
    for (let i = cell(x - range); i <= cell(x + range); i++) {
      for (let j = cell(z - range); j <= cell(z + range); j++) {
        for (const seg of map.get(`${i},${j}`) ?? []) found.add(seg);
      }
    }
    return found;
  }
  function nearest(p: P2, range: number, accept: (s: SiteSegment) => boolean, track = true) {
    let distance = range;
    let hit: { seg: SiteSegment; t: number; p: P2; distance: number } | undefined;
    for (const seg of nearby(p, range, track)) {
      if (!accept(seg)) continue;
      const t = onSegment(p, seg), q = mixPoint(seg.a, seg.b, t);
      const next = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (next >= distance) continue;
      distance = next;
      hit = { seg, t, p: q, distance };
    }
    return hit;
  }
  const trackAt = (seg: SiteSegment, t: number): number => railHeight(seg.line, mixPoint(seg.llA, seg.llB, t), seg.d + seg.length * t);
  return { bounds, project, geographic, groundAt, owns, clipped, surface, nearby, nearest, trackAt };
}

export type RailSiteGeometry = ReturnType<typeof railSiteGeometry>;
