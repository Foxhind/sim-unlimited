import type { XZ } from './roof-shapes';

type Point = [number, number, number];
type Face = { normal: Point; side: number; panel: number };
type Edge = { a: number; b: number; faces: Face[] };
type RoofFaces = { vertices: number[]; start: number; end: number; panelStarts?: number[] };

const HALF_WIDTH_M = 0.18;
const CROWN_M = 0.085;
const LIP_M = 0.012;
const TILE_LENGTH_M = 0.36;
const CREASE_COS = Math.cos(10 * Math.PI / 180);

function pointKey(p: Point): string {
  return p.map((m) => Math.round(m * 10000)).join(',');
}

/** Find the breaks in the emitted roof, then put one curved tile row over each break. */
export function roofTileCaps(
  surfaces: RoofFaces[], corners: XZ[],
  panel: (a: Point[], b: Point[], phaseA: number, phaseB: number) => void,
): void {
  const points: Point[] = [];
  const ids = new Map<string, number>();
  const pointId = (p: Point): number => {
    const key = pointKey(p);
    let id = ids.get(key);
    if (id === undefined) {
      id = points.push(p) - 1;
      ids.set(key, id);
    }
    return id;
  };
  const seams: Edge[] = [];
  for (const { vertices, start, end, panelStarts } of surfaces) {
    // Pair faces within the roof or the overhangs. The wall contour joins those two meshes.
    const edges = new Map<string, Edge>();
    let panelIndex = 0;
    for (let i = start; i < end; i += 18) {
      while (panelStarts && panelStarts[panelIndex] <= i) panelIndex++;
      const normal: Point = [vertices[i + 3], vertices[i + 4], vertices[i + 5]];
      if (normal[1] <= 1e-4) continue;
      const triangle = [i, i + 6, i + 12].map((j) => pointId([vertices[j], vertices[j + 1], vertices[j + 2]]));
      for (let j = 0; j < 3; j++) {
        const p = triangle[j], q = triangle[(j + 1) % 3];
        const a = Math.min(p, q), b = Math.max(p, q);
        const key = `${a}:${b}`;
        let edge = edges.get(key);
        if (!edge) {
          edge = { a, b, faces: [] };
          edges.set(key, edge);
        }
        const [ax, , az] = points[a], [bx, , bz] = points[b], [cx, , cz] = points[triangle[(j + 2) % 3]];
        edge.faces.push({ normal, panel: panelIndex, side: (bx - ax) * (cz - az) - (bz - az) * (cx - ax) });
      }
    }
    for (const edge of edges.values()) {
      if (edge.faces.length !== 2) continue;
      const [a, b] = edge.faces;
      // A warped roof or eave panel can have differently tilted triangles within one face.
      if (panelStarts && a.panel === b.panel) continue;
      if (a.side * b.side >= 0) continue;
      if (a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2] < CREASE_COS) seams.push(edge);
    }
  }

  const byPoint: Edge[][] = [];
  for (const edge of seams) {
    (byPoint[edge.a] ??= []).push(edge);
    (byPoint[edge.b] ??= []).push(edge);
  }
  const used = new Set<Edge>();
  const other = (edge: Edge, id: number) => edge.a === id ? edge.b : edge.a;
  // Keep the joints evenly spaced through cuts made by the footprint triangulation.
  const continueRow = (edge: Edge, at: number): number => {
    while (byPoint[at].length === 2) {
      const next = byPoint[at].find((e) => e !== edge)!;
      if (used.has(next)) break;
      const a = points[other(edge, at)], b = points[at], c = points[other(next, at)];
      const u = b.map((v, i) => v - a[i]), v = c.map((value, i) => value - b[i]);
      const cos = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v));
      if (cos < 0.999999 || edge.faces.some(({ normal }) => !next.faces.some((face) =>
        Math.hypot(normal[0] - face.normal[0], normal[1] - face.normal[1], normal[2] - face.normal[2]) < 0.015))) break;
      used.add(next);
      at = other(next, at);
      edge = next;
    }
    return at;
  };

  for (const edge of seams) {
    if (used.has(edge)) continue;
    used.add(edge);
    const a = points[continueRow(edge, edge.a)], b = points[continueRow(edge, edge.b)];
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const run = Math.hypot(dx, dz);
    if (run < 0.01) continue;
    const nx = -dz / run, nz = dx / run;
    const slope = (sign: number): number => {
      const face = edge.faces.find(({ side }) => side * sign > 0)!;
      return -(nx * face.normal[0] + nz * face.normal[2]) / face.normal[1];
    };
    const left = slope(-1), right = slope(1);
    const halfWidth = Math.min(HALF_WIDTH_M, run / 2);
    const count = Math.max(1, Math.round(Math.hypot(run, dy) / TILE_LENGTH_M));
    const section = (t: number, width: number): Point[] => [-1, -0.5, 0, 0.5, 1].map((across) => {
      const offset = across * width;
      const fall = offset * (across < 0 ? left : right);
      const crown = CROWN_M * width / HALF_WIDTH_M;
      const arc = crown * (1 - across * across);
      const height = Math.max(fall + arc * 0.45, fall * Math.abs(across) + arc);
      return [a[0] + dx * t + nx * offset, a[1] + dy * t + LIP_M + height, a[2] + dz * t + nz * offset];
    });
    // Taper the wings at a corner so a hip tile does not hang over either eave.
    const atCorner = ([x, , z]: Point) => corners.some(([cx, cz]) => Math.hypot(x - cx, z - cz) < 0.002);
    const taper = Math.min(halfWidth / run, 0.45);
    const tipA = atCorner(a), tipB = atCorner(b);
    const steps = [0, ...(tipA ? [taper] : []), ...(tipB ? [1 - taper] : []), 1];
    for (let j = 1; j < steps.length; j++) {
      const t = steps[j - 1], u = steps[j];
      panel(section(t, tipA && t === 0 ? 0 : halfWidth), section(u, tipB && u === 1 ? 0 : halfWidth), t * count, u * count);
    }
  }
}
