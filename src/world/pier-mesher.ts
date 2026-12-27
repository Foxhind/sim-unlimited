import { isLaidSurface, pavingRamp, pavingSegment, surfaceMaterial } from './surface-materials';
import earcut from 'earcut';
import { colourOf, type RGB } from '../engine/palette';
import { parseLength } from './building-mesher';
import { latLonToEnu, tileCenter, type Tile } from './geodesy';
import type { LonLat, OsmArea, OsmLine } from './osm-types';
import type { HeightSampler } from './terrain-source';

/**
 * Piers, pontoons, breakwaters and groynes (man_made=pier | breakwater | groyne), mapped as lines
 * (a width across them) or as areas: solid bodies over the water, drawn with the buildings.
 * A pier is a flat deck DECK_M over the sea (a hair over the ground where it runs ashore) on sides
 * down into the water; a breakwater or a groyne a mound of rock, its crest CREST_M over the sea,
 * its flanks sloping out to the full width under the water.
 */
export const PIER = {
  /** a pier's deck over the sea, and over the ground where it runs ashore */
  DECK_M: 1.2,
  ASHORE_M: 0.3,
  /** a pier's sides and a mound's flanks go this far under the water (and the ground) */
  SINK_M: 1.5,
  /** width without a `width` tag: a pontoon's */
  WIDTH_M: 2.5,
  CONCRETE: [196, 192, 184] as RGB,
} as const;

export const MOUND = {
  /** a breakwater's and a groyne's crest over the sea */
  CREST_M: { breakwater: 2.5, groyne: 1.2 } as Record<string, number>,
  WIDTH_M: { breakwater: 10, groyne: 5 } as Record<string, number>,
  /** the crest's share of the full width */
  CREST_SHARE: 0.4,
  ROCK: [138, 134, 126] as RGB,
} as const;

export type PierKind = 'pier' | 'breakwater' | 'groyne';

export function pierKind(tags: Record<string, string>): PierKind | undefined {
  const m = tags.man_made;
  return m === 'pier' || m === 'breakwater' || m === 'groyne' ? m : undefined;
}

/** the width of a pier or a mound mapped as a line, metres */
export function pierWidth(tags: Record<string, string>): number {
  const kind = pierKind(tags);
  const w = parseLength(tags.width);
  if (w !== undefined && w > 0.5 && w < 200) return w;
  return kind === 'pier' || !kind ? PIER.WIDTH_M : MOUND.WIDTH_M[kind];
}

function pierColour(tags: Record<string, string>): number {
  if (pierKind(tags) !== 'pier') return colourOf(MOUND.ROCK);
  return surfaceMaterial(tags.surface) ?? colourOf(PIER.CONCRETE);
}

export interface PierMeshData {
  /** interleaved pos + normal (stride 6), as the building mesh */
  vertices: Float32Array;
  ramps: Uint32Array;
}

type XZ = [number, number];
type V3 = [number, number, number];

/** the piers and mounds among a tile's lines and areas (clipped to the tile), in its ENU frame (x east, z south) */
export function buildPiers(tile: Tile, lines: ReadonlyArray<OsmLine>, areas: ReadonlyArray<OsmArea>, sampleHeight: HeightSampler): PierMeshData {
  const center = tileCenter(tile);
  const verts: number[] = [];
  const ramps: number[] = [];
  const toXZ = ([lon, lat]: LonLat): XZ => {
    const [e, n] = latLonToEnu(center, lat, lon, 0);
    return [e, -n];
  };
  const tri = (a: V3, b: V3, c: V3, ramp: number): void => {
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const len = Math.hypot(n[0], n[1], n[2]);
    if (len < 1e-9) return;
    n = n.map((v) => v / len);
    for (const p of [a, b, c]) verts.push(p[0], p[1], p[2], n[0], n[1], n[2]);
    ramps.push(ramp, ramp, ramp);
  };
  /** a quad, its normal turned to face `out` (a direction in x, z; y up when omitted) */
  const quad = (a: V3, b: V3, c: V3, d: V3, ramp: number, out?: XZ): void => {
    const nx = (b[1] - a[1]) * (d[2] - a[2]) - (b[2] - a[2]) * (d[1] - a[1]);
    const ny = (b[2] - a[2]) * (d[0] - a[0]) - (b[0] - a[0]) * (d[2] - a[2]);
    const nz = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
    const flip = out ? nx * out[0] + nz * out[1] < 0 : ny < 0;
    if (flip) { tri(a, c, b, ramp); tri(a, d, c, ramp); } else { tri(a, b, c, ramp); tri(a, c, d, ramp); }
  };
  const ground = (lon: number, lat: number): number => sampleHeight(lon, lat);
  /** the top of a pier's deck or a mound's crest over a point */
  const topAt = (kind: PierKind, h: number): number => {
    const over = kind === 'pier' ? PIER.DECK_M : MOUND.CREST_M[kind];
    return h > PIER.ASHORE_M ? h + (kind === 'pier' ? PIER.ASHORE_M : over) : Math.max(h, 0) + over;
  };

  for (const l of lines) {
    const kind = pierKind(l.tags);
    if (!kind || l.points.length < 2) continue;
    const ramp = pierColour(l.tags);
    const laid = isLaidSurface(ramp);
    const w = pierWidth(l.tags);
    const crest = kind === 'pier' ? w / 2 : (w * MOUND.CREST_SHARE) / 2;
    const foot = w / 2;
    const points: { x: number; z: number; top: number; base: number }[] = [];
    for (const point of l.points) {
      const [x, z] = toXZ(point);
      const prev = points.at(-1);
      if (prev && Math.hypot(x - prev.x, z - prev.z) < 1e-3) continue;
      const h = ground(point[0], point[1]);
      points.push({ x, z, top: topAt(kind, h), base: Math.min(h, 0) - PIER.SINK_M });
    }
    const segments = points.slice(1).map((b, i) => {
      const a = points[i];
      const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
      return { sx: -dz / length, sz: dx / length, length };
    });
    const joins = points.map((_, i): XZ | undefined => {
      const prev = segments[i - 1], next = segments[i];
      if (!prev || !next) return; // square ends
      const x = prev.sx + next.sx, z = prev.sz + next.sz;
      const length = Math.hypot(x, z);
      if (length < 1e-6) return; // a reversal uses the segment ends
      const mx = x / length, mz = z / length;
      const along = Math.abs(mx * prev.sz - mz * prev.sx);
      // Share the same mitre across the bend. Keep it short at sharp turns, and
      // reserve room for the other join when both ends of a segment are mitred.
      const scale = Math.min(2 / length, 2, Math.min(prev.length, next.length) * 0.45 / (foot * along));
      return [mx * scale, mz * scale];
    });
    for (const [i, { sx, sz }] of segments.entries()) {
      const a = points[i], b = points[i + 1];
      const [ax, az] = joins[i] ?? [sx, sz], [bx, bz] = joins[i + 1] ?? [sx, sz];
      const A = (s: number, y: number): V3 => [a.x + ax * s, y, a.z + az * s];
      const B = (s: number, y: number): V3 => [b.x + bx * s, y, b.z + bz * s];
      // the deck or the crest
      const deck = laid ? pavingRamp(ramp, pavingSegment([a.x, a.z], [b.x, b.z])) : ramp;
      quad(A(crest, a.top), B(crest, b.top), B(-crest, b.top), A(-crest, a.top), deck);
      // the sides (a pier's straight down, a mound's flanks out to its foot)
      for (const side of [1, -1]) {
        quad(A(side * crest, a.top), B(side * crest, b.top), B(side * foot, b.base), A(side * foot, a.base), ramp, [sx * side, sz * side]);
      }
      if (!joins[i]) quad(A(crest, a.top), A(-crest, a.top), A(-foot, a.base), A(foot, a.base), ramp, [-sz, sx]);
      if (!joins[i + 1]) quad(B(crest, b.top), B(-crest, b.top), B(-foot, b.base), B(foot, b.base), ramp, [sz, -sx]);
    }
  }

  for (const a of areas) {
    const kind = pierKind(a.tags);
    if (!kind) continue;
    const ramp = pierColour(a.tags);
    const rings = a.rings.map((r) => {
      const pts = r.slice();
      if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
      return pts;
    }).filter((r) => r.length >= 3);
    if (!rings.length) continue;
    // one deck level over the whole area: its highest point's
    let h = -Infinity;
    for (const [lon, lat] of rings[0]) h = Math.max(h, ground(lon, lat));
    const top = topAt(kind, h), foot = Math.min(h, 0) - PIER.SINK_M;
    const xz = rings.map((r) => r.map(toXZ));
    const flat: number[] = [], holes: number[] = [];
    const all: XZ[] = [];
    xz.forEach((r, ri) => {
      if (ri > 0) holes.push(all.length);
      for (const p of r) { flat.push(p[0], p[1]); all.push(p); }
    });
    const idx = earcut(flat, holes.length ? holes : undefined, 2);
    for (let i = 0; i < idx.length; i += 3) {
      const p = all[idx[i]], q = all[idx[i + 1]], r = all[idx[i + 2]];
      quadOrTri([p[0], top, p[1]], [q[0], top, q[1]], [r[0], top, r[1]], ramp);
    }
    // Each ring's winding gives the outside of its walls, including along concave edges.
    xz.forEach((r, ri) => {
      const signedArea = r.reduce((area, p, i) => {
        const q = r[(i + 1) % r.length];
        return area + p[0] * q[1] - q[0] * p[1];
      }, 0);
      const out = (signedArea > 0) === (ri === 0) ? 1 : -1;
      for (let i = 0; i < r.length; i++) {
        const p = r[i], q = r[(i + 1) % r.length];
        quad([p[0], top, p[1]], [q[0], top, q[1]], [q[0], foot, q[1]], [p[0], foot, p[1]], ramp, [out * (q[1] - p[1]), out * (p[0] - q[0])]);
      }
    });
  }

  /** a flat face facing up */
  function quadOrTri(a: V3, b: V3, c: V3, ramp: number): void {
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (ny < 0) tri(a, c, b, ramp);
    else tri(a, b, c, ramp);
  }

  return { vertices: new Float32Array(verts), ramps: new Uint32Array(ramps) };
}
