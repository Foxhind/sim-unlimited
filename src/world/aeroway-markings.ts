import { ZEBRA_WHITE, ZEBRA_YELLOW } from '../engine/palette';
import { ribbonGeom, type P2 } from './ribbon-shapes';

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
    const { tris } = ribbonGeom(path, TAXI_CENTER_M / 2, { capStart: false, capEnd: false }, latticePerMetre);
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
