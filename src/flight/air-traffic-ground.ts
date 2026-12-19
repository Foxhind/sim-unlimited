import { enuToLatLon, latLonToEnu, tileCenter, type LatLon, type Tile } from '../world/geodesy';
import type { LonLat, OsmLine, OsmPoint, OsmTileData } from '../world/osm-types';
import type { AirportRegistry } from './air-traffic-airports';
import type {
  AirportGroundNetwork,
  AirportRecord,
  RunwayEnd,
  TaxiLeg,
  TaxiNode,
} from './air-traffic-types';

const R2D = 180 / Math.PI;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const norm360 = (a: number): number => ((a % 360) + 360) % 360;

export interface TileAerowayData {
  tileKey: string;
  center: LatLon;
  taxiways: OsmLine[];
  aprons: LonLat[][];
  parking: OsmPoint[];
  holdings: OsmPoint[];
}

export function extractTileAeroway(tile: Tile, data: OsmTileData): TileAerowayData | null {
  const taxiways: OsmLine[] = [];
  const aprons: LonLat[][] = [];
  const parking: OsmPoint[] = [];
  const holdings: OsmPoint[] = [];

  for (const l of data.lines) {
    const a = l.tags.aeroway;
    if ((a === 'taxiway' || a === 'taxilane') && l.points.length >= 2) {
      taxiways.push(l);
    } else if (a === 'apron' && l.points.length >= 4) {
      aprons.push(l.points);
    }
  }
  for (const area of data.areas) {
    if (area.tags.aeroway === 'apron' && area.rings[0] && area.rings[0].length >= 3) {
      aprons.push(area.rings[0]);
    }
  }
  for (const pt of data.points) {
    const a = pt.tags.aeroway;
    if (a === 'parking_position') parking.push(pt);
    else if (a === 'holding_position') holdings.push(pt);
  }

  if (taxiways.length === 0 && aprons.length === 0 && parking.length === 0 && holdings.length === 0) {
    return null;
  }
  return {
    tileKey: `${tile.z}/${tile.x}/${tile.y}`,
    center: tileCenter(tile),
    taxiways,
    aprons,
    parking,
    holdings,
  };
}

interface GraphEdge {
  to: number;
  lengthM: number;
  maxSpeedMs: number;
  onRunway: boolean;
}

interface StripExitEntry {
  nodeId: string;
  alongM: number;
}

export class OsmGroundNetwork implements AirportGroundNetwork {
  private readonly nodeIndexById = new Map<string, number>();
  private readonly standList: TaxiNode[];
  private readonly adj: GraphEdge[][];
  private readonly nodeEnu: [number, number][];

  constructor(
    private readonly nodes: TaxiNode[],
    nodeEnu: [number, number][],
    adj: GraphEdge[][],
    private readonly holdShortsByRunwayEnd: Map<string, string[]>,
    private readonly exitsByRunwayEnd: Map<string, StripExitEntry[]>,
  ) {
    this.nodeEnu = nodeEnu;
    this.adj = adj;
    this.standList = nodes.filter((n) => n.kind === 'stand');
    nodes.forEach((n, i) => this.nodeIndexById.set(n.id, i));
  }

  stands(): readonly TaxiNode[] {
    return this.standList;
  }

  holdShortFor(runwayEndId: string): TaxiNode | null {
    const ids = this.holdShortsByRunwayEnd.get(runwayEndId);
    if (!ids || ids.length === 0) return null;
    const idx = this.nodeIndexById.get(ids[0]);
    return idx !== undefined ? this.nodes[idx] : null;
  }

  exitFor(runwayEndId: string, alongM: number): TaxiNode | null {
    const list = this.exitsByRunwayEnd.get(runwayEndId);
    if (!list || list.length === 0) return null;
    // Prefer an exit ahead of current rollout position to avoid a 180-deg backtrack.
    let best: StripExitEntry | null = null;
    let bestScore = Infinity;
    for (const ex of list) {
      const ahead = ex.alongM - alongM;
      const score = ahead >= -40 ? Math.abs(ahead) : 2000 + Math.abs(ahead);
      if (score < bestScore) {
        bestScore = score;
        best = ex;
      }
    }
    if (!best) return null;
    const idx = this.nodeIndexById.get(best.nodeId);
    return idx !== undefined ? this.nodes[idx] : null;
  }

  route(fromNodeId: string, toNodeId: string): TaxiLeg[] | null {
    const start = this.nodeIndexById.get(fromNodeId);
    const goal = this.nodeIndexById.get(toNodeId);
    if (start === undefined || goal === undefined) return null;
    if (start === goal) {
      const n = this.nodes[start];
      return [{ from: n.id, to: n.id, points: [{ lat: n.lat, lon: n.lon }], maxSpeedMs: 5, onRunway: false }];
    }

    const n = this.nodes.length;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const prevEdge = new Array<GraphEdge | null>(n).fill(null);
    const visited = new Uint8Array(n);
    dist[start] = 0;

    for (let iter = 0; iter < n; iter++) {
      let u = -1;
      let best = Infinity;
      for (let i = 0; i < n; i++) {
        if (!visited[i] && dist[i] < best) {
          best = dist[i];
          u = i;
        }
      }
      if (u < 0 || u === goal) break;
      visited[u] = 1;

      const pu = prev[u];
      let inDx = 0;
      let inDy = 0;
      let hasIn = false;
      if (pu >= 0) {
        inDx = this.nodeEnu[u][0] - this.nodeEnu[pu][0];
        inDy = this.nodeEnu[u][1] - this.nodeEnu[pu][1];
        const l = Math.hypot(inDx, inDy);
        if (l > 1e-3) {
          inDx /= l;
          inDy /= l;
          hasIn = true;
        }
      }

      for (const edge of this.adj[u]) {
        if (visited[edge.to]) continue;
        let penalty = 0;
        if (hasIn) {
          const outDx = this.nodeEnu[edge.to][0] - this.nodeEnu[u][0];
          const outDy = this.nodeEnu[edge.to][1] - this.nodeEnu[u][1];
          const l = Math.hypot(outDx, outDy);
          if (l > 1e-3) {
            const dot = clamp((inDx * outDx + inDy * outDy) / l, -1, 1);
            const turnRad = Math.acos(dot);
            if (turnRad > 0.2) {
              penalty = turnRad * 14;
            }
          }
        }
        const speedWeight = edge.onRunway ? 6.0 : 9 / Math.max(3, edge.maxSpeedMs);
        const cost = edge.lengthM * speedWeight + penalty;
        const alt = dist[u] + cost;
        if (alt < dist[edge.to]) {
          dist[edge.to] = alt;
          prev[edge.to] = u;
          prevEdge[edge.to] = edge;
        }
      }
    }

    if (!Number.isFinite(dist[goal])) return null;

    const chain: { from: number; to: number; edge: GraphEdge }[] = [];
    for (let cur = goal; cur !== start;) {
      const p = prev[cur];
      const e = prevEdge[cur];
      if (p < 0 || !e) return null;
      chain.push({ from: p, to: cur, edge: e });
      cur = p;
    }
    chain.reverse();

    // Group consecutive segments sharing `onRunway` and `maxSpeedMs` so runway entry/exit and apron slowdowns form distinct legs.
    const legs: TaxiLeg[] = [];
    let groupStart = 0;
    while (groupStart < chain.length) {
      const onRunway = chain[groupStart].edge.onRunway;
      const speed = chain[groupStart].edge.maxSpeedMs;
      const pts: LatLon[] = [
        { lat: this.nodes[chain[groupStart].from].lat, lon: this.nodes[chain[groupStart].from].lon },
      ];
      let groupEnd = groupStart;
      while (groupEnd < chain.length && chain[groupEnd].edge.onRunway === onRunway && chain[groupEnd].edge.maxSpeedMs === speed) {
        const toNode = this.nodes[chain[groupEnd].to];
        pts.push({ lat: toNode.lat, lon: toNode.lon });
        groupEnd++;
      }
      legs.push({
        from: this.nodes[chain[groupStart].from].id,
        to: this.nodes[chain[groupEnd - 1].to].id,
        points: simplifyLegPoints(pts),
        maxSpeedMs: speed,
        onRunway,
      });
      groupStart = groupEnd;
    }
    return legs;
  }
}

type Pt = [number, number];

function distToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): { dist: number; t: number; qx: number; qy: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 1e-9 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
  const qx = ax + dx * t;
  const qy = ay + dy * t;
  return { dist: Math.hypot(px - qx, py - qy), t, qx, qy };
}

/** Removes micro-kink vertices (< 3 m spacing or < 1.5 m lateral deviation from chord). */
function simplifyLegPoints(pts: LatLon[]): LatLon[] {
  if (pts.length <= 2) return pts;
  const origin = pts[0];
  const enu: Pt[] = pts.map((p) => {
    const [e, n] = latLonToEnu(origin, p.lat, p.lon, 0);
    return [e, n];
  });
  const out: LatLon[] = [pts[0]];
  let prevIdx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = enu[i];
    const prev = enu[prevIdx];
    if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 3.0) continue;
    const next = enu[i + 1];
    if (distToSeg(p[0], p[1], prev[0], prev[1], next[0], next[1]).dist < 1.5) continue;
    out.push(pts[i]);
    prevIdx = i;
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function segIntersection(a: Pt, b: Pt, c: Pt, d: Pt): { t: number; u: number; x: number; y: number } | null {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-6) return null;
  const qpx = c[0] - a[0];
  const qpy = c[1] - a[1];
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98) {
    return { t, u, x: a[0] + t * rx, y: a[1] + t * ry };
  }
  return null;
}

function polyArea(ring: readonly Pt[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) * 0.5;
}

function pointInPoly(px: number, py: number, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const hit = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function distToPolyBorder(px: number, py: number, ring: readonly Pt[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    best = Math.min(best, distToSeg(px, py, a[0], a[1], b[0], b[1]).dist);
  }
  return best;
}

interface StripGeom {
  physicalKey: string;
  ends: RunwayEnd[];
  thr: Pt;
  ux: number;
  un: number;
  lenM: number;
  widthM: number;
}

/**
 * Builds a welded ground taxiway network around `airport` from nearby OSM tile aeroway slices.
 * Returns `null` if there are no runways, no usable taxiways, or no reachable stands.
 */
export function buildAirportGroundNetwork(
  airport: AirportRecord,
  tiles: readonly TileAerowayData[],
): OsmGroundNetwork | null {
  if (airport.runways.length === 0 || tiles.length === 0) return null;

  const toEnu = (lat: number, lon: number): Pt => {
    const [e, n] = latLonToEnu(airport, lat, lon, 0);
    return [e, n];
  };
  const toGeo = (e: number, n: number): LatLon => enuToLatLon(airport, e, n, 0);

  // Group runways into physical strips.
  const stripMap = new Map<string, RunwayEnd[]>();
  for (const r of airport.runways) {
    const list = stripMap.get(r.physicalKey);
    if (list) list.push(r);
    else stripMap.set(r.physicalKey, [r]);
  }
  const strips: StripGeom[] = [];
  for (const [physicalKey, ends] of stripMap) {
    const ref = ends[0];
    const thr = toEnu(ref.threshold.lat, ref.threshold.lon);
    const far = toEnu(ref.farEnd.lat, ref.farEnd.lon);
    const dx = far[0] - thr[0];
    const dy = far[1] - thr[1];
    const lenM = Math.hypot(dx, dy) || ref.lenM;
    strips.push({
      physicalKey,
      ends,
      thr,
      ux: dx / lenM,
      un: dy / lenM,
      lenM,
      widthM: ref.widthM,
    });
  }

  const nearAirportOrRunway = (x: number, y: number): boolean => {
    if (Math.hypot(x, y) <= 3500) return true;
    for (const s of strips) {
      const fx = s.thr[0] + s.ux * s.lenM;
      const fy = s.thr[1] + s.un * s.lenM;
      if (distToSeg(x, y, s.thr[0], s.thr[1], fx, fy).dist <= 1200) return true;
    }
    return false;
  };

  // Collect taxiway segments and deduplicate identical/reversed tile overlaps.
  const rawSegs: { a: Pt; b: Pt; speed: number }[] = [];
  const seenSegKeys = new Set<string>();
  const aprons: Pt[][] = [];
  const seenApronKeys = new Set<string>();
  const parkingPts: Pt[] = [];
  const holdingPts: Pt[] = [];

  for (const tile of tiles) {
    for (const line of tile.taxiways) {
      const pts: Pt[] = [];
      for (const [lon, lat] of line.points) {
        const p = toEnu(lat, lon);
        if (pts.length === 0 || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) >= 0.5) {
          pts.push(p);
        }
      }
      if (pts.length < 2) continue;
      if (!pts.some((p) => nearAirportOrRunway(p[0], p[1]))) continue;
      const speed = line.tags.aeroway === 'taxilane' ? 6 : 9;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.5) continue;
        const ka = `${Math.round(a[0])},${Math.round(a[1])}`;
        const kb = `${Math.round(b[0])},${Math.round(b[1])}`;
        const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        if (seenSegKeys.has(key)) continue;
        seenSegKeys.add(key);
        rawSegs.push({ a, b, speed });
      }
    }

    for (const ringLonLat of tile.aprons) {
      const ring = ringLonLat.map(([lon, lat]) => toEnu(lat, lon));
      const area = polyArea(ring);
      if (area < 800) continue;
      let cx = 0;
      let cy = 0;
      for (const [x, y] of ring) { cx += x; cy += y; }
      cx /= ring.length;
      cy /= ring.length;
      if (!nearAirportOrRunway(cx, cy)) continue;
      const aKey = `${Math.round(cx / 10)},${Math.round(cy / 10)},${Math.round(area / 100)}`;
      if (seenApronKeys.has(aKey)) continue;
      seenApronKeys.add(aKey);
      aprons.push(ring);
    }

    for (const pt of tile.parking) {
      const p = toEnu(pt.at[1], pt.at[0]);
      if (nearAirportOrRunway(p[0], p[1])) parkingPts.push(p);
    }
    for (const pt of tile.holdings) {
      const p = toEnu(pt.at[1], pt.at[0]);
      if (nearAirportOrRunway(p[0], p[1])) holdingPts.push(p);
    }
  }

  if (rawSegs.length === 0) return null;

  // Classify endpoint degrees (1 m quantization) so only dangling tips snap/bridge,
  // avoiding cross-stitching interior vertices of curved apron bay fillets into main taxiways.
  const ptKey = (p: Pt): string => `${Math.round(p[0])},${Math.round(p[1])}`;
  const endDegree = new Map<string, number>();
  for (const s of rawSegs) {
    const ka = ptKey(s.a);
    const kb = ptKey(s.b);
    endDegree.set(ka, (endDegree.get(ka) ?? 0) + 1);
    endDegree.set(kb, (endDegree.get(kb) ?? 0) + 1);
  }
  const isTip = (p: Pt): boolean => endDegree.get(ptKey(p)) === 1;

  // Collect only degree-1 endpoints + explicit holdings to split T-junctions.
  const splitAnchors: Pt[] = [];
  const seenAnchorKeys = new Set<string>();
  for (const s of rawSegs) {
    for (const p of [s.a, s.b]) {
      const k = ptKey(p);
      if (endDegree.get(k) === 1 && !seenAnchorKeys.has(k)) {
        seenAnchorKeys.add(k);
        splitAnchors.push(p);
      }
    }
  }
  for (const h of holdingPts) splitAnchors.push(h);

  const splitTs: number[][] = rawSegs.map(() => [0, 1]);
  const extraConnectors: { a: Pt; b: Pt; speed: number }[] = [];

  const cellKey = (cx: number, cy: number): number => ((cx + 32768) << 16) | ((cy + 32768) & 0xffff);
  const gridPush = (grid: Map<number, number[]>, k: number, idx: number): void => {
    const list = grid.get(k);
    if (list) list.push(idx);
    else grid.set(k, [idx]);
  };

  // Spatial hash for T-junction anchor lookup (replaces O(N * A) scan).
  const ANCHOR_CELL = 24;
  const anchorGrid = new Map<number, number[]>();
  for (let aIdx = 0; aIdx < splitAnchors.length; aIdx++) {
    const p = splitAnchors[aIdx];
    gridPush(anchorGrid, cellKey(Math.floor(p[0] / ANCHOR_CELL), Math.floor(p[1] / ANCHOR_CELL)), aIdx);
  }
  const visitedAnchor = new Int32Array(splitAnchors.length);

  // Spatial hash for segment-segment intersections and 6 m tip-gap checks (replaces O(N^2)).
  const SEG_CELL = 32;
  const segGrid = new Map<number, number[]>();
  for (let i = 0; i < rawSegs.length; i++) {
    const s = rawSegs[i];
    const minX = Math.floor((Math.min(s.a[0], s.b[0]) - 6.0) / SEG_CELL);
    const maxX = Math.floor((Math.max(s.a[0], s.b[0]) + 6.0) / SEG_CELL);
    const minY = Math.floor((Math.min(s.a[1], s.b[1]) - 6.0) / SEG_CELL);
    const maxY = Math.floor((Math.max(s.a[1], s.b[1]) + 6.0) / SEG_CELL);
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        gridPush(segGrid, cellKey(cx, cy), i);
      }
    }
  }
  const visitedSeg = new Int32Array(rawSegs.length);

  for (let i = 0; i < rawSegs.length; i++) {
    const s = rawSegs[i];
    const ts = splitTs[i];
    const stamp = i + 1;

    // T-junction endpoint snapping (tightened to 4.0 m to ignore nearby curved bay fillets).
    const aMinX = Math.floor((Math.min(s.a[0], s.b[0]) - 4.0) / ANCHOR_CELL);
    const aMaxX = Math.floor((Math.max(s.a[0], s.b[0]) + 4.0) / ANCHOR_CELL);
    const aMinY = Math.floor((Math.min(s.a[1], s.b[1]) - 4.0) / ANCHOR_CELL);
    const aMaxY = Math.floor((Math.max(s.a[1], s.b[1]) + 4.0) / ANCHOR_CELL);
    for (let cx = aMinX; cx <= aMaxX; cx++) {
      for (let cy = aMinY; cy <= aMaxY; cy++) {
        const bucket = anchorGrid.get(cellKey(cx, cy));
        if (!bucket) continue;
        for (const aIdx of bucket) {
          if (visitedAnchor[aIdx] === stamp) continue;
          visitedAnchor[aIdx] = stamp;
          const p = splitAnchors[aIdx];
          const d = distToSeg(p[0], p[1], s.a[0], s.a[1], s.b[0], s.b[1]);
          if (d.t > 0.02 && d.t < 0.98 && d.dist <= 4.0) {
            ts.push(d.t);
            if (d.dist > 2.2) {
              extraConnectors.push({ a: p, b: [d.qx, d.qy], speed: s.speed });
            }
          }
        }
      }
    }

    // Runway centerline crossing splits
    for (const st of strips) {
      const rEnd: Pt = [st.thr[0] + st.ux * st.lenM, st.thr[1] + st.un * st.lenM];
      const hit = segIntersection(s.a, s.b, st.thr, rEnd);
      if (hit) ts.push(hit.t);
    }

    // Segment-segment crossings and 6 m degree-1 tip-gap checks (e.g. tile-border misalignment).
    const sMinX = Math.floor((Math.min(s.a[0], s.b[0]) - 6.0) / SEG_CELL);
    const sMaxX = Math.floor((Math.max(s.a[0], s.b[0]) + 6.0) / SEG_CELL);
    const sMinY = Math.floor((Math.min(s.a[1], s.b[1]) - 6.0) / SEG_CELL);
    const sMaxY = Math.floor((Math.max(s.a[1], s.b[1]) + 6.0) / SEG_CELL);
    for (let cx = sMinX; cx <= sMaxX; cx++) {
      for (let cy = sMinY; cy <= sMaxY; cy++) {
        const bucket = segGrid.get(cellKey(cx, cy));
        if (!bucket) continue;
        for (const j of bucket) {
          if (j <= i || visitedSeg[j] === stamp) continue;
          visitedSeg[j] = stamp;
          const other = rawSegs[j];
          const hit = segIntersection(s.a, s.b, other.a, other.b);
          if (hit) {
            ts.push(hit.t);
            splitTs[j].push(hit.u);
          }
          for (const p of [s.a, s.b]) {
            if (!isTip(p)) continue;
            for (const q of [other.a, other.b]) {
              if (!isTip(q)) continue;
              const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
              if (d > 2.2 && d <= 6.0) {
                extraConnectors.push({ a: p, b: q, speed: Math.min(s.speed, other.speed) });
              }
            }
          }
        }
      }
    }
  }

  // Partition welding order: main taxiways first, taxilanes second, gap connectors last.
  const mainAtomic: { a: Pt; b: Pt; speed: number }[] = [];
  const laneAtomic: { a: Pt; b: Pt; speed: number }[] = [];
  for (let i = 0; i < rawSegs.length; i++) {
    const s = rawSegs[i];
    const ts = splitTs[i].sort((x, y) => x - y);
    const bucket = s.speed >= 9 ? mainAtomic : laneAtomic;
    let prevT = 0;
    for (const t of ts) {
      if (t - prevT < 1e-4) continue;
      const p0: Pt = [s.a[0] + (s.b[0] - s.a[0]) * prevT, s.a[1] + (s.b[1] - s.a[1]) * prevT];
      const p1: Pt = [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
      if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) >= 0.5) {
        bucket.push({ a: p0, b: p1, speed: s.speed });
      }
      prevT = t;
    }
  }
  const atomicSegs = [...mainAtomic, ...laneAtomic, ...extraConnectors];

  // Graph storage
  const nodes: TaxiNode[] = [];
  const nodeEnu: Pt[] = [];
  const adj: GraphEdge[][] = [];
  const edgeKeys = new Set<string>();

  const WELD_CELL = 8;
  const weldGrid = new Map<number, number[]>();

  const addNode = (kind: TaxiNode['kind'], x: number, y: number, extra?: Partial<TaxiNode>): number => {
    const id = `${kind}_${nodes.length}`;
    const ll = toGeo(x, y);
    const idx = nodes.length;
    nodes.push({ id, kind, lat: ll.lat, lon: ll.lon, ...extra });
    nodeEnu.push([x, y]);
    adj.push([]);
    if (kind === 'taxi') {
      gridPush(weldGrid, cellKey(Math.floor(x / WELD_CELL), Math.floor(y / WELD_CELL)), idx);
    }
    return idx;
  };

  const weldNode = (x: number, y: number, radiusM = 2.5): number => {
    let best = -1;
    let bestD = radiusM;
    const rCells = Math.ceil(radiusM / WELD_CELL);
    const baseX = Math.floor(x / WELD_CELL);
    const baseY = Math.floor(y / WELD_CELL);
    for (let cx = baseX - rCells; cx <= baseX + rCells; cx++) {
      for (let cy = baseY - rCells; cy <= baseY + rCells; cy++) {
        const bucket = weldGrid.get(cellKey(cx, cy));
        if (!bucket) continue;
        for (const i of bucket) {
          const d = Math.hypot(nodeEnu[i][0] - x, nodeEnu[i][1] - y);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
      }
    }
    return best >= 0 ? best : addNode('taxi', x, y);
  };

  const addEdge = (u: number, v: number, maxSpeedMs: number, onRunway = false): void => {
    if (u === v) return;
    const key = u < v ? `${u}|${v}|${onRunway ? 1 : 0}` : `${v}|${u}|${onRunway ? 1 : 0}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    const len = Math.hypot(nodeEnu[v][0] - nodeEnu[u][0], nodeEnu[v][1] - nodeEnu[u][1]);
    adj[u].push({ to: v, lengthM: len, maxSpeedMs, onRunway });
    adj[v].push({ to: u, lengthM: len, maxSpeedMs, onRunway });
  };

  for (const seg of atomicSegs) {
    const u = weldNode(seg.a[0], seg.a[1]);
    const v = weldNode(seg.b[0], seg.b[1]);
    addEdge(u, v, seg.speed, false);
  }

  // Runway connectors, hold-shorts, and centerline edges.
  const holdShortsByRunwayEnd = new Map<string, string[]>();
  const exitsByRunwayEnd = new Map<string, StripExitEntry[]>();
  const taxiCountBeforeRunway = nodes.length;

  const projectToStrip = (s: StripGeom, x: number, y: number): { along: number; cross: number } => {
    const dx = x - s.thr[0];
    const dy = y - s.thr[1];
    return {
      along: dx * s.ux + dy * s.un,
      cross: dx * s.un - dy * s.ux,
    };
  };

  for (const strip of strips) {
    const touchDist = Math.max(28, strip.widthM * 0.85);
    const holdDist = Math.max(35, strip.widthM * 0.5 + 22);
    const connectors: { nodeIdx: number; along: number }[] = [];

    for (let i = 0; i < taxiCountBeforeRunway; i++) {
      const [nx, ny] = nodeEnu[i];
      const pr = projectToStrip(strip, nx, ny);
      if (pr.along < -80 || pr.along > strip.lenM + 80 || Math.abs(pr.cross) > touchDist) continue;

      // Connect this taxiway node to an on-centerline runway_exit node.
      const clampedAlong = clamp(pr.along, 0, strip.lenM);
      let rx = connectors.find((c) => Math.abs(c.along - clampedAlong) < 12)?.nodeIdx ?? -1;
      if (rx < 0) {
        const cx = strip.thr[0] + strip.ux * clampedAlong;
        const cy = strip.thr[1] + strip.un * clampedAlong;
        rx = addNode('runway_exit', cx, cy, { runwayEndId: strip.ends[0].id });
        connectors.push({ nodeIdx: rx, along: clampedAlong });
      }
      addEdge(i, rx, 9, false);

      // Walk outward from runway along taxiway branches to place a hold_short node.
      const branch = adj[i].filter((e) => nodes[e.to].kind === 'taxi');
      for (const e of branch) {
        const [vx, vy] = nodeEnu[e.to];
        const vp = projectToStrip(strip, vx, vy);
        if (Math.abs(vp.cross) <= Math.abs(pr.cross) + 2) continue;

        let hx = vx;
        let hy = vy;
        if (Math.abs(vp.cross) > holdDist) {
          const frac = (holdDist - Math.abs(pr.cross)) / Math.max(1e-3, Math.abs(vp.cross) - Math.abs(pr.cross));
          hx = nx + (vx - nx) * clamp(frac, 0.15, 0.9);
          hy = ny + (vy - ny) * clamp(frac, 0.15, 0.9);
        }
        // Prefer explicit OSM holding_position if nearby.
        for (const hp of holdingPts) {
          if (Math.hypot(hp[0] - hx, hp[1] - hy) < 30) {
            hx = hp[0];
            hy = hp[1];
            break;
          }
        }
        // Pick nearest runway end for this hold_short.
        let bestEnd = strip.ends[0];
        let bestEndDist = Infinity;
        for (const end of strip.ends) {
          const ep = toEnu(end.threshold.lat, end.threshold.lon);
          const d = Math.hypot(hx - ep[0], hy - ep[1]);
          if (d < bestEndDist) {
            bestEndDist = d;
            bestEnd = end;
          }
        }
        const hsIdx = addNode('hold_short', hx, hy, { runwayEndId: bestEnd.id });
        addEdge(i, hsIdx, 7, false);
        addEdge(hsIdx, e.to, 9, false);
        const list = holdShortsByRunwayEnd.get(bestEnd.id) ?? [];
        list.push(nodes[hsIdx].id);
        holdShortsByRunwayEnd.set(bestEnd.id, list);
      }
    }

    if (connectors.length === 0) continue;

    // Ensure threshold entry nodes exist 45m down each runway end so lineup/back-taxi can reach them.
    for (const end of strip.ends) {
      const ep = toEnu(end.threshold.lat, end.threshold.lon);
      const ef = toEnu(end.farEnd.lat, end.farEnd.lon);
      const edx = ef[0] - ep[0];
      const edy = ef[1] - ep[1];
      const el = Math.hypot(edx, edy) || 1;
      const entryAlong = clamp(projectToStrip(strip, ep[0] + (edx / el) * 45, ep[1] + (edy / el) * 45).along, 0, strip.lenM);
      if (!connectors.some((c) => Math.abs(c.along - entryAlong) < 30)) {
        const ex = strip.thr[0] + strip.ux * entryAlong;
        const ey = strip.thr[1] + strip.un * entryAlong;
        const entryIdx = addNode('runway_entry', ex, ey, { runwayEndId: end.id });
        connectors.push({ nodeIdx: entryIdx, along: entryAlong });
      }
    }

    connectors.sort((a, b) => a.along - b.along);
    for (let k = 0; k < connectors.length - 1; k++) {
      addEdge(connectors[k].nodeIdx, connectors[k + 1].nodeIdx, 12, true);
    }

    // Populate exit and hold_short lookups for every RunwayEnd on this strip.
    for (const end of strip.ends) {
      const endThr = toEnu(end.threshold.lat, end.threshold.lon);
      const endFar = toEnu(end.farEnd.lat, end.farEnd.lon);
      const edx = endFar[0] - endThr[0];
      const edy = endFar[1] - endThr[1];
      const elen = Math.hypot(edx, edy) || end.lenM;
      const eux = edx / elen;
      const eun = edy / elen;

      const exitEntries: StripExitEntry[] = [];
      for (const c of connectors) {
        if (nodes[c.nodeIdx].kind !== 'runway_exit') continue;
        const [cx, cy] = nodeEnu[c.nodeIdx];
        const alongM = (cx - endThr[0]) * eux + (cy - endThr[1]) * eun;
        exitEntries.push({ nodeId: nodes[c.nodeIdx].id, alongM });
      }
      exitsByRunwayEnd.set(end.id, exitEntries);

      // Sort/assign hold-shorts nearest to this threshold (including fallback from opposite end if single connector).
      const allStripHolds: { id: string; dist: number }[] = [];
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].kind !== 'hold_short') continue;
        const belongsToStrip = strip.ends.some((se) => se.id === nodes[i].runwayEndId);
        if (!belongsToStrip) continue;
        const d = Math.hypot(nodeEnu[i][0] - endThr[0], nodeEnu[i][1] - endThr[1]);
        allStripHolds.push({ id: nodes[i].id, dist: d });
      }
      allStripHolds.sort((a, b) => a.dist - b.dist);
      if (allStripHolds.length > 0) {
        holdShortsByRunwayEnd.set(end.id, allStripHolds.map((h) => h.id));
      } else {
        // Fallback: pick the taxi node adjacent to a runway connector farthest from the centerline.
        let bestTaxi = -1;
        let bestCross = -1;
        for (const c of connectors) {
          for (const e of adj[c.nodeIdx]) {
            if (nodes[e.to].kind !== 'taxi') continue;
            const p = projectToStrip(strip, nodeEnu[e.to][0], nodeEnu[e.to][1]);
            if (Math.abs(p.cross) > bestCross) {
              bestCross = Math.abs(p.cross);
              bestTaxi = e.to;
            }
          }
        }
        if (bestTaxi >= 0) {
          const hsIdx = addNode('hold_short', nodeEnu[bestTaxi][0], nodeEnu[bestTaxi][1], { runwayEndId: end.id });
          addEdge(bestTaxi, hsIdx, 7, false);
          holdShortsByRunwayEnd.set(end.id, [nodes[hsIdx].id]);
        }
      }
    }
  }

  // Stand synthesis: 1) explicit parking_position, 2) apron polygons, 3) dead-end taxiway fallback.
  const minDistToRunways = (x: number, y: number): number => {
    let best = Infinity;
    for (const st of strips) {
      const fx = st.thr[0] + st.ux * st.lenM;
      const fy = st.thr[1] + st.un * st.lenM;
      best = Math.min(best, distToSeg(x, y, st.thr[0], st.thr[1], fx, fy).dist - st.widthM * 0.5);
    }
    return best;
  };

  const nearestTaxiNode = (x: number, y: number, maxDistM: number): number => {
    let best = -1;
    let bestD = maxDistM;
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].kind !== 'taxi') continue;
      const d = Math.hypot(nodeEnu[i][0] - x, nodeEnu[i][1] - y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  };

  for (const p of parkingPts) {
    const conn = nearestTaxiNode(p[0], p[1], 80);
    if (conn < 0) continue;
    const hdg = norm360(Math.atan2(nodeEnu[conn][0] - p[0], nodeEnu[conn][1] - p[1]) * R2D);
    const sIdx = addNode('stand', p[0], p[1], { headingDeg: hdg, maxWingspanM: 45 });
    addEdge(sIdx, conn, 5, false);
  }

  for (const ring of aprons) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    // Find nearest taxiway node to this apron.
    let apronConn = -1;
    let apronConnDist = 65;
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].kind !== 'taxi') continue;
      const [nx, ny] = nodeEnu[i];
      const d = pointInPoly(nx, ny, ring) ? 0 : distToPolyBorder(nx, ny, ring);
      if (d < apronConnDist) {
        apronConnDist = d;
        apronConn = i;
      }
    }
    if (apronConn < 0) continue;

    const candidates: { x: number; y: number; edgeDist: number }[] = [];
    for (let x = minX + 16; x <= maxX - 16; x += 42) {
      for (let y = minY + 16; y <= maxY - 16; y += 42) {
        if (!pointInPoly(x, y, ring)) continue;
        const edgeDist = distToPolyBorder(x, y, ring);
        if (edgeDist < 12) continue;
        if (minDistToRunways(x, y) < 35) continue;
        candidates.push({ x, y, edgeDist });
      }
    }
    // Pick up to 8 well-spaced stands per apron, preferring deeper interior space first.
    candidates.sort((a, b) => b.edgeDist - a.edgeDist);
    const chosen: Pt[] = [];
    for (const c of candidates) {
      if (chosen.length >= 8) break;
      if (chosen.some((p) => Math.hypot(p[0] - c.x, p[1] - c.y) < 38)) continue;
      if (nodes.some((n, idx) => n.kind === 'stand' && Math.hypot(nodeEnu[idx][0] - c.x, nodeEnu[idx][1] - c.y) < 38)) continue;
      const conn = nearestTaxiNode(c.x, c.y, 220);
      const targetIdx = conn >= 0 ? conn : apronConn;
      const hdg = norm360(Math.atan2(nodeEnu[targetIdx][0] - c.x, nodeEnu[targetIdx][1] - c.y) * R2D);
      const maxSpan = clamp(c.edgeDist * 1.8, 18, 100);
      const sIdx = addNode('stand', c.x, c.y, { headingDeg: hdg, maxWingspanM: maxSpan });
      addEdge(sIdx, targetIdx, 5, false);
      chosen.push([c.x, c.y]);
    }
  }

  // Dead-end taxiway spur fallback if no apron/explicit stands were created.
  if (!nodes.some((n) => n.kind === 'stand')) {
    for (let i = 0; i < taxiCountBeforeRunway; i++) {
      if (nodes[i].kind !== 'taxi' || adj[i].length !== 1) continue;
      const [nx, ny] = nodeEnu[i];
      if (minDistToRunways(nx, ny) < 40) continue;
      const nb = adj[i][0].to;
      const hdg = norm360(Math.atan2(nodeEnu[nb][0] - nx, nodeEnu[nb][1] - ny) * R2D);
      nodes[i].kind = 'stand';
      nodes[i].headingDeg = hdg;
      nodes[i].maxWingspanM = 22;
    }
  }

  const net = new OsmGroundNetwork(nodes, nodeEnu, adj, holdShortsByRunwayEnd, exitsByRunwayEnd);
  if (net.stands().length === 0) return null;

  // Validation gate: at least one stand must route to at least one runway hold-short.
  let hasValidRoute = false;
  for (const r of airport.runways) {
    const hs = net.holdShortFor(r.id);
    if (!hs) continue;
    for (const s of net.stands()) {
      if (net.route(s.id, hs.id)) {
        hasValidRoute = true;
        break;
      }
    }
    if (hasValidRoute) break;
  }
  return hasValidRoute ? net : null;
}

const MAX_COLLECTED_TILES = 96;

function geoDistM(a: LatLon, b: LatLon): number {
  const [e, n] = latLonToEnu(a, b.lat, b.lon, 0);
  return Math.hypot(e, n);
}

/**
 * Collects aeroway data from streamed z14 OSM tiles and incrementally builds/updates
 * `OsmGroundNetwork` instances for nearby airports in `AirportRegistry`.
 */
export class AirportGroundCollector {
  private readonly tiles = new Map<string, TileAerowayData>();
  private readonly builtSignature = new Map<string, string>();

  /** Extracts and stores aeroway features for a tile without rebuilding nearby airport graphs yet. */
  storeTile(tile: Tile, data: OsmTileData, focus?: LatLon): LatLon | null {
    const slice = extractTileAeroway(tile, data);
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    if (!slice) return null;
    this.tiles.set(key, slice);
    this.evictIfNeeded(focus ?? slice.center);
    return slice.center;
  }

  ingestTile(tile: Tile, data: OsmTileData, registry: AirportRegistry, focus?: LatLon): boolean {
    const center = this.storeTile(tile, data, focus);
    if (!center) return false;
    return this.rebuildNear(center, registry);
  }

  rebuildNear(center: LatLon, registry: AirportRegistry, radiusM = 4500): boolean {
    let attached = false;
    for (const ap of registry.airportsNear(center, radiusM)) {
      if (this.rebuildAirport(ap, registry)) attached = true;
    }
    return attached;
  }

  rebuildAirport(airport: AirportRecord, registry: AirportRegistry): boolean {
    const nearbyKeys: string[] = [];
    const nearby: TileAerowayData[] = [];
    for (const [key, t] of this.tiles) {
      if (geoDistM(airport, t.center) <= 4500) {
        nearbyKeys.push(key);
        nearby.push(t);
      }
    }
    if (nearby.length === 0) return false;
    const rwyKeys = airport.runways.map((r) => r.id).sort().join(',');
    const sig = `${nearbyKeys.sort().join(',')}|${rwyKeys}`;
    if (this.builtSignature.get(airport.id) === sig) return false;
    this.builtSignature.set(airport.id, sig);
    const net = buildAirportGroundNetwork(airport, nearby);
    if (!net) return false;
    registry.attachGroundNetwork(airport.id, net);
    return true;
  }

  private evictIfNeeded(center: LatLon): void {
    if (this.tiles.size <= MAX_COLLECTED_TILES) return;
    let farthestKey: string | undefined;
    let farthestD = -1;
    for (const [k, v] of this.tiles) {
      const d = geoDistM(center, v.center);
      if (d > farthestD) {
        farthestD = d;
        farthestKey = k;
      }
    }
    if (farthestKey) this.tiles.delete(farthestKey);
  }
}
