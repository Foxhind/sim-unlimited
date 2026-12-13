import { isEnclosurePoint, isSurfaceBarrier, type PointBarrier } from './barrier-tags';
import { clipSegment } from './clip';
import type { TileBounds } from './geodesy';
import { parseLength } from './osm-length';
import type { LonLat, OsmLine, OsmPoint } from './osm-types';
import { classifyLine, isTunnel, roadLayer } from './way-styles';

export type XZ = [number, number];

export const POINT_BARRIER_SIZES: Record<PointBarrier, [number, number, number]> = {
  bollard: [0.9, 0.18, 0.18], lift_gate: [1.05, 4.4, 0.12], swing_gate: [1.1, 4, 0.09],
  block: [0.65, 0.9, 0.8], cycle_barrier: [1.05, 1.8, 0.07], cattle_grid: [0.035, 3.4, 1.8],
  stile: [1.1, 0.8, 1.35], kissing_gate: [1.1, 1.25, 1.15], chain: [0.85, 3.5, 0.05],
  log: [0.38, 2.2, 0.38], jersey_barrier: [0.85, 2.8, 0.58],
};

export const ROAD_REACH_M = 7;
export const FENCE_SNAP_M = 0.9;
export const DEFAULT_GATE_WIDTH_M = 4;

const CORNER_PROMOTE_M = 0.15;
const ATTACH_ALIGN_MIN = 0.35;
const PARALLEL_ROAD_COS = 0.7;

export interface RoadSegment {
  a: XZ;
  dx: number;
  dz: number;
  length: number;
  width: number;
  layer: number;
}

export type RoadLookup = (xz: XZ, layer: number | undefined) => RoadSegment | undefined;

export interface FenceAttachment {
  center: XZ;
  dir: XZ;
  layer: number;
  atVertex: boolean;
  width: number;
}

export interface EdgeCutout {
  t: number;
  halfAlongM: number;
  attachXZ?: XZ;
  gate?: OsmPoint;
}

export const positive = (value: string | undefined): number | undefined => {
  const m = parseLength(value);
  return m && Number.isFinite(m) ? m : undefined;
};

export function pointBarrierSpan(kind: PointBarrier, tags: Record<string, string>, roadWidth?: number): number {
  const followsRoad = kind === 'lift_gate' || kind === 'swing_gate' || kind === 'chain' || kind === 'cattle_grid';
  const fallbackSpan = followsRoad && roadWidth !== undefined
    ? Math.max(2, Math.min(8, roadWidth + (kind === 'cattle_grid' ? 0 : 0.35)))
    : POINT_BARRIER_SIZES[kind][1];
  return (kind === 'bollard' ? positive(tags.diameter) : undefined) ?? positive(tags.width) ?? fallbackSpan;
}

export function isEnclosureLine(tags: Record<string, string>): boolean {
  return (tags.barrier === 'fence' || tags.barrier === 'wall' || tags.barrier === 'hedge') && isSurfaceBarrier(tags);
}

const mix = ([ax, az]: XZ, [bx, bz]: XZ, t: number): XZ => [ax + (bx - ax) * t, az + (bz - az) * t];

/** Index the paths around road barriers so orientation does not depend on a distant parallel way. */
export function roadsNear(lines: ReadonlyArray<OsmLine>, project: (p: LonLat) => XZ, bounds: TileBounds): RoadLookup {
  const cellM = 32;
  const cells = new Map<string, RoadSegment[]>();
  const padLat = (2 * ROAD_REACH_M) / 111320;
  const padLon = padLat / Math.max(0.08, Math.cos((bounds.south + bounds.north) * Math.PI / 360));
  const reach = { west: bounds.west - padLon, east: bounds.east + padLon, south: bounds.south - padLat, north: bounds.north + padLat };
  for (const { points, tags } of lines) {
    if (!tags.highway || isTunnel(tags) || tags.location === 'underground') continue;
    const style = classifyLine(tags);
    if (!style) continue;
    const layer = roadLayer(tags);
    for (let i = 1; i < points.length; i++) {
      const start = points[i - 1], end = points[i];
      const clip = clipSegment(start, end, reach);
      if (!clip) continue;
      const a = project(mix(start, end, clip[0])), b = project(mix(start, end, clip[1]));
      const x = b[0] - a[0], z = b[1] - a[1], length = Math.hypot(x, z);
      if (length < 0.05) continue;
      const segment = { a, dx: x / length, dz: z / length, length, width: style.width, layer };
      for (let bx = Math.floor((Math.min(a[0], b[0]) - ROAD_REACH_M) / cellM); bx <= Math.floor((Math.max(a[0], b[0]) + ROAD_REACH_M) / cellM); bx++) {
        for (let bz = Math.floor((Math.min(a[1], b[1]) - ROAD_REACH_M) / cellM); bz <= Math.floor((Math.max(a[1], b[1]) + ROAD_REACH_M) / cellM); bz++) {
          const key = `${bx},${bz}`;
          const list = cells.get(key);
          if (list) list.push(segment);
          else cells.set(key, [segment]);
        }
      }
    }
  }
  return ([x, z]: XZ, layer: number | undefined): RoadSegment | undefined => {
    const cell = cells.get(`${Math.floor(x / cellM)},${Math.floor(z / cellM)}`);
    let best: RoadSegment | undefined, distance = ROAD_REACH_M;
    for (const s of cell ?? []) {
      if (layer !== undefined && s.layer !== layer) continue;
      const t = Math.max(0, Math.min(s.length, (x - s.a[0]) * s.dx + (z - s.a[1]) * s.dz));
      const d = Math.hypot(x - s.a[0] - t * s.dx, z - s.a[1] - t * s.dz);
      if (d < distance) { distance = d; best = s; }
    }
    return best;
  };
}

interface IncidentEdge {
  line: OsmLine;
  edgeIndex: number;
  end: 0 | 1;
  outwardRay: XZ;
}

interface FenceVertex {
  xz: XZ;
  layer: number;
  rays: XZ[];
  edges: IncidentEdge[];
}

interface IndexedEdge {
  line: OsmLine;
  edgeIndex: number;
  layer: number;
  aXZ: XZ;
  bXZ: XZ;
  dir: XZ;
  length: number;
  aVertex: FenceVertex;
  bVertex: FenceVertex;
}

/** Unit tangent perpendicular to the angle median of rays meeting at a fence vertex. */
function tangentFromRays(rays: XZ[]): XZ {
  const unique: XZ[] = [];
  for (const r of rays) {
    if (!unique.some((u) => u[0] * r[0] + u[1] * r[1] > 0.9999)) unique.push(r);
  }
  if (unique.length <= 1) return unique[0] ?? [1, 0];
  let bestDot = Infinity;
  let rA = unique[0], rB = unique[1];
  for (let i = 0; i < unique.length; i++) {
    for (let j = i + 1; j < unique.length; j++) {
      const dot = unique[i][0] * unique[j][0] + unique[i][1] * unique[j][1];
      if (dot < bestDot) {
        bestDot = dot;
        rA = unique[i];
        rB = unique[j];
      }
    }
  }
  const tx = rB[0] - rA[0], tz = rB[1] - rA[1];
  const tl = Math.hypot(tx, tz);
  return tl < 1e-4 ? rA : [tx / tl, tz / tl];
}

/** Match point barriers (and gates) onto fence/wall lines for angle-median orientation and mesh cutouts. */
export function indexFenceBarriers(
  lines: ReadonlyArray<OsmLine>,
  points: ReadonlyArray<OsmPoint>,
  toXZ: (at: LonLat) => XZ,
  roadAt?: RoadLookup,
): { byPoint: Map<OsmPoint, FenceAttachment>; cutouts: Map<OsmLine, Map<number, EdgeCutout[]>> } {
  const byPoint = new Map<OsmPoint, FenceAttachment>();
  const cutouts = new Map<OsmLine, Map<number, EdgeCutout[]>>();
  const candidates = points.filter(({ tags }) => isEnclosurePoint(tags));
  if (!candidates.length) return { byPoint, cutouts };

  const vertices = new Map<string, FenceVertex>();
  const byCoord = new Map<string, FenceVertex[]>();
  const edges: IndexedEdge[] = [];

  const getVertex = (pt: LonLat, xz: XZ, layer: number): FenceVertex => {
    const coordKey = pt.join(',');
    const key = `${layer}:${coordKey}`;
    let v = vertices.get(key);
    if (!v) {
      v = { xz, layer, rays: [], edges: [] };
      vertices.set(key, v);
      const list = byCoord.get(coordKey);
      if (list) list.push(v);
      else byCoord.set(coordKey, [v]);
    }
    return v;
  };

  for (const line of lines) {
    if (!isEnclosureLine(line.tags) || line.points.length < 2) continue;
    const layer = roadLayer(line.tags);
    const ptsXZ = line.points.map(toXZ);
    for (let i = 1; i < line.points.length; i++) {
      const aXZ = ptsXZ[i - 1], bXZ = ptsXZ[i];
      const dx = bXZ[0] - aXZ[0], dz = bXZ[1] - aXZ[1];
      const length = Math.hypot(dx, dz);
      if (length < 0.05) continue;
      const dir: XZ = [dx / length, dz / length];
      const opp: XZ = [-dir[0], -dir[1]];
      const aVertex = getVertex(line.points[i - 1], aXZ, layer);
      const bVertex = getVertex(line.points[i], bXZ, layer);
      aVertex.rays.push(dir);
      aVertex.edges.push({ line, edgeIndex: i, end: 0, outwardRay: dir });
      bVertex.rays.push(opp);
      bVertex.edges.push({ line, edgeIndex: i, end: 1, outwardRay: opp });
      edges.push({ line, edgeIndex: i, layer, aXZ, bXZ, dir, length, aVertex, bVertex });
    }
  }
  if (!edges.length) return { byPoint, cutouts };

  const addCutout = (line: OsmLine, edgeIndex: number, cutout: EdgeCutout) => {
    let byEdge = cutouts.get(line);
    if (!byEdge) cutouts.set(line, byEdge = new Map());
    let list = byEdge.get(edgeIndex);
    if (!list) byEdge.set(edgeIndex, list = []);
    list.push(cutout);
  };

  for (const pt of candidates) {
    const isGate = pt.tags.barrier === 'gate';
    const isGap = pt.tags.barrier === 'entrance';
    const isBollard = pt.tags.barrier === 'bollard';
    const explicitLayer = pt.tags.layer !== undefined || pt.tags.bridge !== undefined ? roadLayer(pt.tags) : undefined;
    const pXZ = toXZ(pt.at);
    const road = roadAt?.(pXZ, explicitLayer);
    const verticesAt = byCoord.get(pt.at.join(','));
    const coordList = isGap ? verticesAt?.filter((v) => v.edges.some(({ line }) => line.tags.barrier === 'hedge')) : verticesAt;
    let matchedVertex = explicitLayer !== undefined
      ? coordList?.find((v) => v.layer === explicitLayer)
      : coordList?.find((v) => v.layer === (road?.layer ?? 0)) ?? coordList?.[0];

    let matchedEdge: { edge: IndexedEdge; t: number; center: XZ } | undefined;
    if (!matchedVertex && !isBollard) {
      const targetLayer = explicitLayer ?? road?.layer ?? 0;
      let bestDist = FENCE_SNAP_M;
      for (const edge of edges) {
        if (edge.layer !== targetLayer) continue;
        if (isGap && edge.line.tags.barrier !== 'hedge') continue;
        if (!isGate && road && Math.abs(road.dx * edge.dir[0] + road.dz * edge.dir[1]) >= PARALLEL_ROAD_COS) continue;
        const [ax, az] = edge.aXZ, [bx, bz] = edge.bXZ;
        if (pXZ[0] < Math.min(ax, bx) - bestDist || pXZ[0] > Math.max(ax, bx) + bestDist ||
          pXZ[1] < Math.min(az, bz) - bestDist || pXZ[1] > Math.max(az, bz) + bestDist) continue;
        const t = Math.max(0, Math.min(1, ((pXZ[0] - ax) * edge.dir[0] + (pXZ[1] - az) * edge.dir[1]) / edge.length));
        const cx = ax + edge.dir[0] * edge.length * t, cz = az + edge.dir[1] * edge.length * t;
        const dist = Math.hypot(pXZ[0] - cx, pXZ[1] - cz);
        if (dist >= bestDist) continue;
        bestDist = dist;
        matchedEdge = { edge, t, center: [cx, cz] };
      }
      if (matchedEdge) {
        const along = matchedEdge.t * matchedEdge.edge.length;
        if (along < CORNER_PROMOTE_M) matchedVertex = matchedEdge.edge.aVertex;
        else if (matchedEdge.edge.length - along < CORNER_PROMOTE_M) matchedVertex = matchedEdge.edge.bVertex;
      }
    }

    if (!matchedVertex && !matchedEdge) continue;
    const width = isGap ? (positive(pt.tags.width) ?? 1.25) : isGate
      ? (positive(pt.tags.width) ?? DEFAULT_GATE_WIDTH_M)
      : pointBarrierSpan(pt.tags.barrier as PointBarrier, pt.tags, road?.width);
    const gate = isGate ? pt : undefined;

    if (matchedVertex) {
      const dir = tangentFromRays(matchedVertex.rays);
      const center = matchedVertex.xz;
      byPoint.set(pt, { center, dir, layer: matchedVertex.layer, atVertex: true, width });
      const halfM = width / 2;
      for (const inc of matchedVertex.edges) {
        if (isGap && inc.line.tags.barrier !== 'hedge') continue;
        const dot = inc.outwardRay[0] * dir[0] + inc.outwardRay[1] * dir[1];
        const attached = !isGate && Math.abs(dot) >= ATTACH_ALIGN_MIN;
        const sign = dot >= 0 ? 1 : -1;
        const attachXZ: XZ | undefined = attached
          ? [center[0] + dir[0] * sign * halfM, center[1] + dir[1] * sign * halfM]
          : undefined;
        const halfAlongM = attached ? halfM * Math.abs(dot) : halfM;
        addCutout(inc.line, inc.edgeIndex, { t: inc.end, halfAlongM, attachXZ, gate });
      }
    } else if (matchedEdge) {
      const { edge, t, center } = matchedEdge;
      byPoint.set(pt, { center, dir: edge.dir, layer: edge.layer, atVertex: false, width });
      addCutout(edge.line, edge.edgeIndex, { t, halfAlongM: width / 2, gate });
    }
  }

  return { byPoint, cutouts };
}
