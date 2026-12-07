import { PARAPET_THICK_M, SHARED_DECK, type DeckRun, type DeckStation } from './bridge-mesher';
import { signedOutlineDistance } from './level-outline';
import type { OsmArea } from './osm-types';
import { roadLayer } from './way-styles';

type XZ = [number, number];
const MAX_EXTENSION_M = 35;
const EDGE_TOLERANCE_M = 0.12;

interface Outline {
  rings: XZ[][];
  layer?: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  runs: Set<number>;
}

/** Where the cross-section through this station meets a segment, measured left of the road. */
function section(s: DeckStation, a: XZ, b: XZ): { u: number; t: number } | undefined {
  const ax = a[0] - s.x, az = a[1] - s.z, bx = b[0] - s.x, bz = b[1] - s.z;
  const f = ax * s.nz - az * s.nx, g = bx * s.nz - bz * s.nx;
  if ((f > 0) === (g > 0)) return undefined;
  const t = f / (f - g);
  return { u: (ax + (bx - ax) * t) * s.nx + (az + (bz - az) * t) * s.nz, t };
}

/** Limit widening to the mapped area while leaving each road ribbon on its original profile. */
export function fitBridgeOutlines(runs: DeckRun[], areas: readonly OsmArea[], project: (lon: number, lat: number) => XZ): void {
  const outlines: Outline[] = [];
  for (const a of areas) {
    if (a.tags.man_made !== 'bridge' || (a.rings[0]?.length ?? 0) < 3) continue;
    const rings = a.rings.map((r) => r.map(([lon, lat]) => project(lon, lat)));
    for (const r of rings) if (r[0] && (r[0][0] !== r.at(-1)![0] || r[0][1] !== r.at(-1)![1])) r.push(r[0]);
    const [outer] = rings;
    const box = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const [x, z] of outer) {
      box.minX = Math.min(box.minX, x); box.maxX = Math.max(box.maxX, x);
      box.minZ = Math.min(box.minZ, z); box.maxZ = Math.max(box.maxZ, z);
    }
    outlines.push({ rings, ...box, layer: a.tags.layer === undefined ? undefined : roadLayer(a.tags), runs: new Set() });
  }
  if (!outlines.length) return;

  const matched = runs.map((run, i) => run.stations.map((s) => {
    if (!run.bridge || run.solid) return undefined;
    const outline = outlines.find((o) => (o.layer === undefined || o.layer === run.layer) &&
      s.x >= o.minX - EDGE_TOLERANCE_M && s.x <= o.maxX + EDGE_TOLERANCE_M &&
      s.z >= o.minZ - EDGE_TOLERANCE_M && s.z <= o.maxZ + EDGE_TOLERANCE_M &&
      signedOutlineDistance(o.rings, s.x, s.z) <= EDGE_TOLERANCE_M);
    outline?.runs.add(i);
    return outline;
  }));

  for (const [ri, run] of runs.entries()) for (const [si, s] of run.stations.entries()) {
    const outline = matched[ri][si];
    if (!outline) continue;
    let left = Infinity, right = Infinity;
    for (const ring of outline.rings) for (let i = 1; i < ring.length; i++) {
      const hit = section(s, ring[i - 1], ring[i]);
      if (!hit) continue;
      if (hit.u > 0) left = Math.min(left, hit.u);
      if (hit.u < 0) right = Math.min(right, -hit.u);
    }
    const outerLeft = left, outerRight = right;
    // Several carriageways or paths can share one outline. Split the space between their ribbons.
    for (const oi of outline.runs) {
      if (oi === ri || runs[oi].layer !== run.layer) continue;
      const other = runs[oi].stations;
      for (let i = 1; i < other.length; i++) {
        if (matched[oi][i - 1] !== outline && matched[oi][i] !== outline) continue;
        const a = other[i - 1], b = other[i];
        if (Math.abs(a.nx * s.nx + a.nz * s.nz) < 0.65) continue;
        const hit = section(s, [a.x, a.z], [b.x, b.z]);
        if (!hit || Math.abs(hit.u) < EDGE_TOLERANCE_M || Math.abs(a.y + (b.y - a.y) * hit.t - s.y) > SHARED_DECK.RISE_M) continue;
        const width = a.half + (b.half - a.half) * hit.t;
        const edge = (Math.abs(hit.u) - width + s.half) / 2;
        if (hit.u > 0 && hit.u < outerLeft) left = Math.min(left, edge);
        if (hit.u < 0 && -hit.u < outerRight) right = Math.min(right, edge);
      }
    }
    const widths: XZ = [s.half, s.half];
    const at = (u: number): XZ => [s.x + s.nx * u, s.z + s.nz * u];
    if (left > s.half + EDGE_TOLERANCE_M && left < s.half + MAX_EXTENSION_M) {
      s.l = at(left); s.li = at(left - Math.min(PARAPET_THICK_M, left * 0.4));
      widths[0] = left;
    }
    if (right > s.half + EDGE_TOLERANCE_M && right < s.half + MAX_EXTENSION_M) {
      s.r = at(-right); s.ri = at(-right + Math.min(PARAPET_THICK_M, right * 0.4));
      widths[1] = right;
    }
    if (widths[0] !== s.half || widths[1] !== s.half) {
      s.outlineWidths = widths;
      run.cap = true;
    }
  }
}
