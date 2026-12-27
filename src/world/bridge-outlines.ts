import { PARAPET_THICK_M, type DeckRun, type DeckStation } from './bridge-mesher';
import type { GroundCover } from './ground-cover';
import { signedOutlineDistance } from './level-outline';
import type { LonLat, OsmArea, OsmLine } from './osm-types';
import { roadLayer } from './way-styles';

type XZ = [number, number];
const MAX_EXTENSION_M = 35;
const EDGE_TOLERANCE_M = 0.12;
/** Minimum |edgeDir · roadTangent| for an outer outline wall hit to count as a bridge side edge. */
const MIN_WALL_ALIGN = 0.5;
/** Skip widening at sharp bend vertices where the chord-averaged normal is not square to the deck. */
const MIN_BEND_COS = 0.85;
const MAX_BEND_NORMAL_DOT = 0.35;
/** Maximum allowed excursion of a widened edge outside its bridge outline, plus 2% of segment length for gentle curves. */
const EDGE_OUTSIDE_TOLERANCE_M = 0.6;
const EDGE_OUTSIDE_RATIO = 0.02;
/** Maximum width jump per metre of deck next to a locked joint or sharp bend vertex. */
const MAX_TAPER_SLOPE = 0.2;

/** Split the landing at a side path. The slab continues to the approach,
 * but the parapet stops at the path boundary on the affected side. */
export function trimPathCorners(
  stations: DeckStation[], end: 0 | 1, node: LonLat, cover: GroundCover,
  toLattice: (p: LonLat) => XZ, lattice: (x: number, z: number) => XZ,
): void {
  const s = end ? stations.at(-1)! : stations[0], next = end ? stations.at(-2)! : stations[1];
  const dx = next.x - s.x, dz = next.z - s.z;
  const origin = toLattice(node);
  const transverse = (i: number) => {
    const { kind, source } = cover.shapes[i];
    if (kind !== 'path' || !('points' in source)) return false;
    const k = source.points.findIndex(p => p[0] === node[0] && p[1] === node[1]);
    if (k < 0) return false;
    return [source.points[k - 1], source.points[k + 1]].some(p => {
      if (!p) return false;
      const [x, z] = toLattice(p);
      const u = x - origin[0], v = z - origin[1];
      return Math.abs(u * dz - v * dx) > Math.abs(u * dx + v * dz);
    });
  };
  const hitAt = (key: 'l' | 'r' | 'li' | 'ri', offset: number) => {
    const [x, z] = s[key] ?? [s.x + offset * s.nx, s.z + offset * s.nz];
    const p = lattice(x, z), q = lattice(x + dx, z + dz);
    const hit = cover.outside([p, q], cover.shapes.length, transverse)[0]?.[0];
    if (!hit) return;
    const t = Math.hypot(hit[0] - p[0], hit[1] - p[1]) / Math.hypot(q[0] - p[0], q[1] - p[1]);
    // Keep an ordered section even when paths approach from both ends.
    if (t > 1e-5 && t < 0.5) return { t, point: [x + dx * t, z + dz * t] as XZ };
  };
  const inner = s.half - Math.min(PARAPET_THICK_M, s.half * 0.4);
  const edges: Partial<DeckStation> = {};
  const sides = new Set<1 | -1>();
  let t = 0;
  for (const side of [1, -1] as const) {
    const outerKey = side === 1 ? 'l' : 'r', innerKey = side === 1 ? 'li' : 'ri';
    const a = hitAt(outerKey, side * s.half), b = hitAt(innerKey, side * inner);
    if (!a || !b) continue;
    edges[outerKey] = a.point;
    edges[innerKey] = b.point;
    sides.add(side);
    t = Math.max(t, a.t, b.t);
  }
  if (!sides.size) return;
  s.open = sides;
  const mix = (key: 'd' | 'half' | 'ground' | 'groundL' | 'groundR' | 'y') => s[key] + (next[key] - s[key]) * t;
  stations.splice(end ? stations.length - 1 : 1, 0, {
    x: s.x + dx * t, z: s.z + dz * t, nx: s.nx, nz: s.nz, half: mix('half'), d: mix('d'),
    y: mix('y'), ground: mix('ground'), groundL: mix('groundL'), groundR: mix('groundR'), pathEdge: sides, ...edges,
  });
}

/** A path's mapped junction is on the street axis. End its raised part at the
 * actual asphalt boundary, including the two sides of each parapet. */
export function trimPathLanding(
  stations: DeckStation[], end: 0 | 1, path: OsmLine, cover: GroundCover,
  toLattice: (p: LonLat) => XZ, lattice: (x: number, z: number) => XZ, groundAt: (x: number, z: number) => number,
): boolean {
  const first = end ? stations.at(-1)! : stations[0];
  const road = (i: number) => cover.shapes[i].kind === 'carriageway' && cover.shapes[i].source !== path;
  const outside = (a: XZ, b: XZ) => cover.outside([a, b], cover.shapes.length, road);
  const start = lattice(first.x, first.z);
  const street = cover.shapes[cover.locate(...start, i => !road(i))]?.source;
  if (!street || !('points' in street)) return false;
  // A crossing in plan alone can be an overpass. The shared node can be
  // internal to an approach, before the point where it starts to rise.
  const nodes = new Set(street.points.map(p => p.join(',')));
  if (!path.points.some(p => nodes.has(p.join(',')) && !outside(start, toLattice(p)).length)) return false;

  const sign = end ? -1 : 1;
  const at = (i: number) => stations[end ? stations.length - 1 - i : i];
  for (let i = 1; i < stations.length; i++) {
    const a = at(i - 1), b = at(i);
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const nx = sign * dz / len, nz = -sign * dx / len;
    const p = lattice(a.x, a.z), q = lattice(b.x, b.z);
    const hit = outside(p, q)[0]?.[0];
    if (!hit) continue;
    // A continuation already meets the end section at the pavement boundary.
    if (i === 1 && hit[0] === p[0] && hit[1] === p[1]) return false;
    const fraction = Math.hypot(hit[0] - p[0], hit[1] - p[1]) / Math.hypot(q[0] - p[0], q[1] - p[1]);
    const x = a.x + fraction * dx, z = a.z + fraction * dz;
    const half = a.half + fraction * (b.half - a.half);
    // Cast parallel to the path on both sides of the centre hit. At a
    // skew crossing one corner reaches the street before the other.
    const edge = (offset: number): XZ => {
      const point = (d: number): XZ => [x + offset * nx + dx * d / len, z + offset * nz + dz * d / len];
      const reach = Math.max(half, Math.abs(a.d - first.d) + fraction * len, (1 - fraction) * len);
      const from = lattice(...point(-reach)), to = lattice(...point(reach));
      const scale = 2 * reach / Math.hypot(to[0] - from[0], to[1] - from[1]);
      let best = Infinity;
      for (const [exit] of outside(from, to)) {
        if (exit[0] === from[0] && exit[1] === from[1]) continue;
        const d = Math.hypot(exit[0] - from[0], exit[1] - from[1]) * scale - reach;
        if (Math.abs(d) < Math.abs(best)) best = d;
      }
      return point(Number.isFinite(best) ? best : 0);
    };
    const l = edge(half), r = edge(-half), inner = half - Math.min(half * 0.4, PARAPET_THICK_M);
    const ground = groundAt(x, z);
    const landing: DeckStation = {
      x, z, nx, nz, half, l, r, li: edge(inner), ri: edge(-inner), d: a.d + fraction * (b.d - a.d),
      ground, groundL: groundAt(...l), groundR: groundAt(...r), y: ground, landing: 'street',
    };
    // A station immediately outside the road can still lie behind the
    // farther corner. Skip it to keep both edges in travel order.
    const ahead = ([u, v]: XZ) => ((u - x) * dx + (v - z) * dz) / len;
    const past = Math.max(0, ahead(l), ahead(r)) + 1e-3;
    while (i < stations.length && ahead([at(i).x, at(i).z]) <= past) i++;
    stations.splice(end ? stations.length - i : 0, i, landing);
    return true;
  }
  stations.length = 0;
  return true;
}

interface Outline {
  source: OsmArea;
  rings: XZ[][];
  layer?: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  runs: Set<number>;
}

/** The abutment nodes identify deck members even when their layer tags differ from the outline's. */
export function bridgeOutlineAtEnds(areas: readonly OsmArea[]): (start: LonLat, end: LonLat) => OsmArea | undefined {
  const key = ([lon, lat]: LonLat): string => `${lon},${lat}`;
  const atNode = new Map<string, Set<OsmArea>>();
  for (const area of areas) {
    if (area.tags.man_made !== 'bridge' || (area.rings[0]?.length ?? 0) < 3) continue;
    for (const node of area.rings[0]) {
      const k = key(node);
      const outlines = atNode.get(k) ?? new Set<OsmArea>();
      outlines.add(area);
      atNode.set(k, outlines);
    }
  }
  return (start, end) => {
    const a = key(start), b = key(end);
    if (a === b) return undefined;
    const first = atNode.get(a), last = atNode.get(b);
    if (!first || !last) return undefined;
    const shared = [...first].filter((outline) => last.has(outline));
    return shared.length === 1 ? shared[0] : undefined;
  };
}

/** Where the cross-section through this station meets a segment, measured left of the road. */
function section(s: DeckStation, a: XZ, b: XZ): { u: number; t: number } | undefined {
  const ax = a[0] - s.x, az = a[1] - s.z, bx = b[0] - s.x, bz = b[1] - s.z;
  const f = ax * s.nz - az * s.nx, g = bx * s.nz - bz * s.nx;
  if ((f > 0) === (g > 0)) return undefined;
  const t = f / (f - g);
  return { u: (ax + (bx - ax) * t) * s.nx + (az + (bz - az) * t) * s.nz, t };
}

/** Span along the station's cross-section axis where a non-parallel segment enters the section strip. */
function segmentOverlapAlongRay(s: DeckStation, a: DeckStation, b: DeckStation): [number, number] | undefined {
  const w = Math.max(a.half, b.half) + EDGE_TOLERANCE_M;
  const ax = a.x - s.x, az = a.z - s.z, bx = b.x - s.x, bz = b.z - s.z;
  const au = ax * s.nx + az * s.nz, av = -ax * s.nz + az * s.nx;
  const bu = bx * s.nx + bz * s.nz, bv = -bx * s.nz + bz * s.nx;
  const dv = bv - av;
  let t0 = 0, t1 = 1;
  if (Math.abs(dv) < 1e-6) {
    if (Math.abs(av) > w) return undefined;
  } else {
    const p0 = (-w - av) / dv, p1 = (w - av) / dv;
    t0 = Math.max(0, Math.min(p0, p1));
    t1 = Math.min(1, Math.max(p0, p1));
    if (t0 > t1) return undefined;
  }
  const u0 = au + (bu - au) * t0, u1 = au + (bu - au) * t1;
  return [Math.min(u0, u1), Math.max(u0, u1)];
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
    outlines.push({ source: a, rings, ...box, layer: a.tags.layer === undefined ? undefined : roadLayer(a.tags), runs: new Set() });
  }
  if (!outlines.length) return;

  const matched = runs.map((run, i) => run.stations.map((s) => {
    if (!run.bridge || run.solid) return undefined;
    const outline = outlines.find((o) => (run.outline ? o.source === run.outline : o.layer === undefined || o.layer === run.layer) &&
      s.x >= o.minX - EDGE_TOLERANCE_M && s.x <= o.maxX + EDGE_TOLERANCE_M &&
      s.z >= o.minZ - EDGE_TOLERANCE_M && s.z <= o.maxZ + EDGE_TOLERANCE_M &&
      signedOutlineDistance(o.rings, s.x, s.z) <= EDGE_TOLERANCE_M);
    outline?.runs.add(i);
    return outline;
  }));

  for (const [ri, run] of runs.entries()) {
    const st = run.stations;
    const proposed: Array<[number | undefined, number | undefined]> = st.map(() => [undefined, undefined]);
    const locked: boolean[] = st.map(() => false);
    for (const [si, s] of st.entries()) {
      const outline = matched[ri][si];
      if (!outline) continue;
      // Preserve mitred joints and end sections already cut to the street.
      if (s.landing === 'street' || (si === 0 && run.joined?.[0]) || (si === st.length - 1 && run.joined?.[1])) {
        locked[si] = true;
        continue;
      }
      if (si > 0 && si + 1 < st.length) {
        const a = st[si - 1], b = st[si + 1];
        const dx0 = s.x - a.x, dz0 = s.z - a.z, l0 = Math.hypot(dx0, dz0);
        const dx1 = b.x - s.x, dz1 = b.z - s.z, l1 = Math.hypot(dx1, dz1);
        if (l0 > 1e-6 && l1 > 1e-6) {
          const tx0 = dx0 / l0, tz0 = dz0 / l0, tx1 = dx1 / l1, tz1 = dz1 / l1;
          if (tx0 * tx1 + tz0 * tz1 < MIN_BEND_COS ||
            Math.abs(tx0 * s.nx + tz0 * s.nz) > MAX_BEND_NORMAL_DOT ||
            Math.abs(tx1 * s.nx + tz1 * s.nz) > MAX_BEND_NORMAL_DOT) {
            locked[si] = true;
            continue;
          }
        }
      }

      const tx = -s.nz, tz = s.nx;
      let left = Infinity, right = Infinity;
      let leftAlign = 0, rightAlign = 0;
      for (const ring of outline.rings) for (let i = 1; i < ring.length; i++) {
        const p = ring[i - 1], q = ring[i];
        const hit = section(s, p, q);
        if (!hit) continue;
        const ex = q[0] - p[0], ez = q[1] - p[1], elen = Math.hypot(ex, ez) || 1;
        const align = Math.abs(ex * tx + ez * tz) / elen;
        if (hit.u > 0 && hit.u < left) { left = hit.u; leftAlign = align; }
        if (hit.u < 0 && -hit.u < right) { right = -hit.u; rightAlign = align; }
      }
      const at = (u: number): XZ => [s.x + s.nx * u, s.z + s.nz * u];
      const rayInside = (signedU: number): boolean => {
        const dist = Math.abs(signedU);
        if (!Number.isFinite(dist) || dist <= EDGE_TOLERANCE_M) return false;
        const fracs = dist > s.half * 2 ? [0.25, 0.5, 0.75] : [0.5];
        return fracs.every((f) => {
          const [px, pz] = at(signedU * f);
          return signedOutlineDistance(outline.rings, px, pz) <= EDGE_TOLERANCE_M;
        });
      };
      if (!rayInside(left)) left = Infinity;
      if (!rayInside(-right)) right = Infinity;

      const outerLeft = left, outerRight = right;
      let splitLeft = false, splitRight = false;
      // Split between adjacent ribbons (including opposite legs of a hairpin) and stop before branching arms.
      for (const oi of outline.runs) {
        if (runs[oi].layer !== run.layer && (!run.group || runs[oi].group !== run.group)) continue;
        const other = runs[oi].stations;
        for (let i = 1; i < other.length; i++) {
          if (oi === ri && (i === si || i - 1 === si)) continue;
          if (matched[oi][i - 1] !== outline && matched[oi][i] !== outline) continue;
          const a = other[i - 1], b = other[i];
          const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
          if (len < 1e-6) continue;
          const segNx = dz / len, segNz = -dx / len;
          if (Math.abs(segNx * s.nx + segNz * s.nz) >= 0.65) {
            // A skew bank clips the sidewalk and the adjacent carriageway at
            // slightly different stations. Keep their divider through the cut.
            const extend = run.group && run.group === runs[oi].group && oi !== ri;
            const before = extend && i === 1 ? (s.half + a.half) / len : 0;
            const after = extend && i === other.length - 1 ? (s.half + b.half) / len : 0;
            const hit = section(s, [a.x - before * dx, a.z - before * dz], [b.x + after * dx, b.z + after * dz]);
            if (!hit || Math.abs(hit.u) < EDGE_TOLERANCE_M) continue;
            const t = Math.max(0, Math.min(1, hit.t * (1 + before + after) - before));
            const width = a.half + (b.half - a.half) * t;
            const edge = (Math.abs(hit.u) - width + s.half) / 2;
            if (hit.u > 0 && hit.u < outerLeft && edge < left) { left = edge; splitLeft = true; }
            if (hit.u < 0 && -hit.u < outerRight && edge < right) { right = edge; splitRight = true; }
          } else {
            const span = segmentOverlapAlongRay(s, a, b);
            if (!span) continue;
            const [uLo, uHi] = span;
            const w = Math.max(a.half, b.half);
            if (uHi > EDGE_TOLERANCE_M && uLo < outerLeft) {
              const edge = Math.max(0, uLo - w);
              if (edge < left) { left = edge; splitLeft = true; }
            }
            if (-uLo > EDGE_TOLERANCE_M && -uHi < outerRight) {
              const edge = Math.max(0, -uHi - w);
              if (edge < right) { right = edge; splitRight = true; }
            }
          }
        }
      }
      if (!splitLeft && leftAlign < MIN_WALL_ALIGN) left = Infinity;
      if (!splitRight && rightAlign < MIN_WALL_ALIGN) right = Infinity;
      if (left > s.half + EDGE_TOLERANCE_M && left < s.half + MAX_EXTENSION_M) proposed[si][0] = left;
      if (right > s.half + EDGE_TOLERANCE_M && right < s.half + MAX_EXTENSION_M) proposed[si][1] = right;
    }

    const edgeOf = (si: number, side: 0 | 1): XZ => {
      const s = st[si], w = proposed[si][side];
      const sign = side === 0 ? 1 : -1;
      if (w !== undefined) return [s.x + s.nx * w * sign, s.z + s.nz * w * sign];
      return (side === 0 ? s.l : s.r) ?? [s.x + s.nx * s.half * sign, s.z + s.nz * s.half * sign];
    };
    const widthOf = (si: number, side: 0 | 1): number => proposed[si][side] ?? st[si].half;

    for (const side of [0, 1] as const) {
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i + 1 < st.length; i++) {
          if (proposed[i][side] === undefined && proposed[i + 1][side] === undefined) continue;
          const a = st[i], b = st[i + 1];
          const dx = b.x - a.x, dz = b.z - a.z, segLen = Math.hypot(dx, dz);
          const ea = edgeOf(i, side), eb = edgeOf(i + 1, side);
          if ((eb[0] - ea[0]) * dx + (eb[1] - ea[1]) * dz <= 0) {
            proposed[i][side] = undefined;
            proposed[i + 1][side] = undefined;
            continue;
          }
          const outline = matched[ri][i];
          if (!outline || outline !== matched[ri][i + 1]) continue;
          const wa = widthOf(i, side), wb = widthOf(i + 1, side);
          const outsideLimit = Math.max(EDGE_OUTSIDE_TOLERANCE_M, segLen * EDGE_OUTSIDE_RATIO);
          const leaves = [0.25, 0.5, 0.75].some((f) =>
            signedOutlineDistance(outline.rings, ea[0] + (eb[0] - ea[0]) * f, ea[1] + (eb[1] - ea[1]) * f) > outsideLimit);
          const steep = segLen > 1e-6 && Math.abs(wb - wa) > segLen * MAX_TAPER_SLOPE &&
            ((locked[i] && proposed[i + 1][side] !== undefined) || (locked[i + 1] && proposed[i][side] !== undefined));
          if (leaves || steep) {
            if (wa >= wb) proposed[i][side] = undefined;
            else proposed[i + 1][side] = undefined;
          }
        }
      }
    }

    for (const [si, s] of st.entries()) {
      const [left, right] = proposed[si];
      const widths: XZ = [s.half, s.half];
      const at = (u: number): XZ => [s.x + s.nx * u, s.z + s.nz * u];
      if (left !== undefined) {
        s.laneL = s.li;
        s.l = at(left); s.li = at(left - Math.min(PARAPET_THICK_M, left * 0.4));
        widths[0] = left;
      }
      if (right !== undefined) {
        s.laneR = s.ri;
        s.r = at(-right); s.ri = at(-right + Math.min(PARAPET_THICK_M, right * 0.4));
        widths[1] = right;
      }
      if (widths[0] !== s.half || widths[1] !== s.half) {
        s.outlineWidths = widths;
      }
    }
  }
}
