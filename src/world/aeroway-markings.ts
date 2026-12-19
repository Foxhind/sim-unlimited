import { ZEBRA_WHITE, ZEBRA_YELLOW } from '../engine/palette';
import { junctionShape, MAX_TRIM_M } from './junctions';
import { ribbonGeom, type P2 } from './ribbon-shapes';

export const SQUARE_ENDS = { capStart: false, capEnd: false } as const;

export function apronServiceWidth(oneway: boolean): number {
  return oneway ? 3.5 : 7;
}

interface ApronRoute {
  path: P2[];
  distances: number[];
  half: number;
  layer: number;
}

/** Unmarked junction spans along each route, in the same lattice units as its cumulative distances. */
export function apronJunctionCuts<T extends ApronRoute>(routes: T[], latticePerMetre: number): Map<T, [number, number][]> {
  const nodes = new Map<string, { route: T; index: number }[]>();
  for (const route of routes) route.path.forEach(([x, y], index) => {
    const key = `${x},${y}|${route.layer}`;
    const ends = nodes.get(key);
    if (ends) ends.push({ route, index });
    else nodes.set(key, [{ route, index }]);
  });

  const cuts = new Map<T, [number, number][]>(), maxTrim = MAX_TRIM_M * latticePerMetre;
  for (const node of nodes.values()) {
    const degree = node.reduce((n, { route, index }) => n + (index > 0 ? 1 : 0) + (index < route.path.length - 1 ? 1 : 0), 0);
    if (degree < 3) continue;
    const approaches = node.flatMap(({ route, index }) => {
      const distance = route.distances[index];
      return [-1, 1].flatMap((step) => {
        const path = [route.path[index]];
        for (let i = index + step; i >= 0 && i < route.path.length; i += step) {
          path.push(route.path[i]);
          if (Math.abs(route.distances[i] - distance) >= maxTrim) break;
        }
        return path.length > 1 ? [{ route, distance, step, arm: { c: path, half: route.half * latticePerMetre, shoulder: 0, maxTrim } }] : [];
      });
    });
    const shape = junctionShape(approaches.map(({ arm }) => arm), approaches[0].arm.c[0], latticePerMetre);
    if (!shape) continue;
    approaches.forEach(({ route, distance, step }, i) => {
      const end = distance + step * shape.trims[i];
      const span: [number, number] = [Math.min(distance, end), Math.max(distance, end)];
      const list = cuts.get(route);
      if (list) list.push(span);
      else cuts.set(route, [span]);
    });
  }
  for (const spans of cuts.values()) spans.sort((a, b) => a[0] - b[0]);
  return cuts;
}

/** Paint dimensions in metres for marking the aeroway shapes mapped in OSM. */
const TAXI_CENTER_M = 0.3;
const RUNWAY = {
  CENTER_M: 0.9, DASH_M: 30, GAP_M: 20,
  EDGE_M: 0.9, EDGE_INSET_M: 1,
  THRESHOLD_INSET_M: 6, THRESHOLD_LENGTH_M: 30,
} as const;

/** Triangles in tile lattice coordinates. The whole way sets the phase of the runway paint. */
export function aerowayMarkings(path: P2[], runway: boolean, width: number, latticePerMetre: number): { tris: P2[]; ramp: number } | undefined {
  if (path.length < 2) return undefined;
  if (!runway) {
    const { tris } = ribbonGeom(path, TAXI_CENTER_M / 2, SQUARE_ENDS, latticePerMetre);
    return { tris, ramp: ZEBRA_YELLOW };
  }

  const [ax, ay] = path[0], [bx, by] = path[path.length - 1];
  const span = Math.hypot(bx - ax, by - ay), length = span / latticePerMetre;
  if (length < 100) return undefined;
  const ex = (bx - ax) / length, ey = (by - ay) / length;
  const tris: P2[] = [];
  const at = (s: number, t: number): P2 => [ax + ex * s - ey * t, ay + ey * s + ex * t];
  const stripe = (start: number, end: number, across: number, stripeWidth: number): void => {
    const a = at(start, across - stripeWidth / 2), b = at(start, across + stripeWidth / 2);
    const c = at(end, across + stripeWidth / 2), d = at(end, across - stripeWidth / 2);
    tris.push(a, b, c, a, c, d);
  };

  const end = RUNWAY.THRESHOLD_INSET_M;
  const edgeOffset = width / 2 - RUNWAY.EDGE_INSET_M;
  if (edgeOffset > 2) {
    for (const side of [-1, 1]) stripe(end, length - end, side * edgeOffset, RUNWAY.EDGE_M);
  }

  const band = Math.min(1.8, width / 12), pitch = 2 * band;
  const thresholdFar = end + RUNWAY.THRESHOLD_LENGTH_M;
  for (let across = pitch; across + band < edgeOffset; across += pitch) {
    for (const side of [-1, 1]) {
      stripe(end, thresholdFar, side * across, band);
      stripe(length - thresholdFar, length - end, side * across, band);
    }
  }

  const step = RUNWAY.DASH_M + RUNWAY.GAP_M;
  const count = Math.max(1, Math.floor((length - 2 * thresholdFar + RUNWAY.GAP_M) / step));
  const dash = Math.min(RUNWAY.DASH_M, length - 2 * thresholdFar);
  const first = (length - ((count - 1) * step + dash)) / 2;
  for (let i = 0; i < count; i++) stripe(first + i * step, first + i * step + dash, 0, RUNWAY.CENTER_M);
  return { tris, ramp: ZEBRA_WHITE };
}
