import earcut from 'earcut';
import { colour, snowy } from '../engine/palette';
import { constrainedDelaunay, type Pt, type Tri } from './contours';
import type { SolidMesh } from './crane-mesher';
import type { Vec3 } from './geodesy';
import { signedOutlineDistance } from './level-outline';
import type { LonLat } from './osm-types';

const clamp = (x: number): number => Math.max(0, Math.min(1, x));
const smooth = (x: number): number => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};

function random(x: number, z: number, seed: number): number {
  let h = Math.imul(x, 0x1b873593) ^ Math.imul(z, 0x85ebca6b) ^ seed;
  h = Math.imul(h ^ (h >>> 16), 0xc2b2ae35);
  return ((h ^ (h >>> 13)) >>> 0) / 0x100000000;
}

function noise(x: number, z: number, seed: number): number {
  const a = Math.floor(x), b = Math.floor(z);
  const u = smooth(x - a), v = smooth(z - b);
  const p = random(a, b, seed) * (1 - u) + random(a + 1, b, seed) * u;
  const q = random(a, b + 1, seed) * (1 - u) + random(a + 1, b + 1, seed) * u;
  return p * (1 - v) + q * v;
}

function ridgeProfile(u: number, spacing: number, seed: number): number {
  const cell = Math.floor(u / spacing);
  let ridge = 0;
  for (let k = cell - 1; k <= cell + 1; k++) {
    const apex = (k + 0.20 + 0.55 * random(k, 1, seed)) * spacing;
    const width = (0.46 + 0.27 * random(k, 2, seed)) * spacing;
    const flank = 1 - smooth((Math.abs(u - apex) / width - 0.22) / 0.78);
    ridge = Math.max(ridge, flank * (0.68 + 0.32 * random(k, 3, seed)));
  }
  return ridge;
}

/** Cuts a face along a dipping bedding plane without changing its silhouette. */
function cut(poly: Vec3[], plane: number, level: (p: Vec3) => number, sign: number): Vec3[] {
  const kept: Vec3[] = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i], da = level(a) - plane, db = level(b) - plane;
    if ((da * sign >= 0) !== (db * sign >= 0)) {
      const t = da / (da - db);
      kept.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
    if (db * sign >= 0) kept.push(b);
  }
  return kept;
}

/**
 * A dolomite-style massif within the surveyed footprint. A crown with several summits rises
 * from a steep escarpment; a wider apron connects its foot to the surrounding terrain.
 */
export function emitRockMassif(mesh: SolidMesh, rings: LonLat[][], base: number, height: number, seed: number,
  ground: (x: number, z: number) => number): boolean {
  const boundary = rings.flat();
  const outer = rings[0];
  const [x0, z0, x1, z1] = outer.reduce(([a, b, c, d], [x, z]) =>
    [Math.min(a, x), Math.min(b, z), Math.max(c, x), Math.max(d, z)], [Infinity, Infinity, -Infinity, -Infinity]);
  const step = Math.max(2.4, Math.min(8, height * 0.021), Math.sqrt((x1 - x0) * (z1 - z0) / 1200));
  const closed = rings.map((ring) => [...ring, ring[0]]);
  const sites: Pt[] = boundary.map(([x, y]) => ({ x, y }));
  const depths = boundary.map(() => 0);
  const edges: [number, number][] = [];
  const holes: number[] = [];
  let offset = 0;
  for (const ring of rings) {
    if (offset) holes.push(offset);
    for (let i = 0; i < ring.length; i++) edges.push([offset + i, offset + (i + 1) % ring.length]);
    offset += ring.length;
  }

  let deepest = 0;
  for (let j = 0; z0 + j * step < z1; j++) for (let i = 0; x0 + i * step < x1; i++) {
    const x = x0 + (i + 0.22 + 0.56 * random(i, j, seed)) * step;
    const z = z0 + (j + 0.22 + 0.56 * random(j, i, seed ^ 421)) * step;
    const d = -signedOutlineDistance(closed, x, z);
    if (d <= step * 0.08) continue;
    deepest = Math.max(deepest, d);
    sites.push({ x, y: z });
    depths.push(d);
  }
  if (sites.length === boundary.length) {
    const indices = earcut(boundary.flat(), holes, 2);
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = indices.slice(i, i + 3).map((v) => boundary[v]);
      const x = (a[0] + b[0] + c[0]) / 3, y = (a[1] + b[1] + c[1]) / 3;
      const d = -signedOutlineDistance(closed, x, y);
      if (d <= 0) continue;
      deepest = Math.max(deepest, d);
      sites.push({ x, y });
      depths.push(d);
    }
  }
  if (!deepest) return false;
  let tris: Tri[];
  try {
    const fitted = constrainedDelaunay(sites, edges);
    if (fitted.missing || !fitted.tris.length) return false;
    tris = fitted.tris;
  } catch {
    // Nearly touching rings can make the constraint insertion fail.
    return false;
  }

  const ox = (x0 + x1) / 2, oz = (z0 + z1) / 2;
  const [xx, xz, zz] = outer.reduce(([a, b, c], [x, z]) => {
    const u = x - ox, v = z - oz;
    return [a + u * u, b + u * v, c + v * v];
  }, [0, 0, 0]);
  const axis = Math.atan2(2 * xz, xx - zz) / 2;
  const ax = Math.cos(axis), az = Math.sin(axis);
  const length = Math.abs(ax) * (x1 - x0) + Math.abs(az) * (z1 - z0);
  const spacing = Math.max(step * 3.6, Math.min(height * 0.26, length * 0.35));
  const ridgeSpacing = Math.max(spacing * 2, length * 0.43);
  const apronWidth = Math.min(deepest * 0.36, height * 0.28);
  const cliffWidth = Math.max(step * 1.2, Math.min(deepest * 0.27, height * 0.13));
  const samples = sites.map(({ x, y: z }, i) => {
    const u = (x - ox) * ax + (z - oz) * az;
    const v = (z - oz) * ax - (x - ox) * az;
    const tower = ridgeProfile(u, spacing, seed);
    const ridge = ridgeProfile(u, ridgeSpacing, seed ^ 1607);
    const fractured = noise(u / (0.36 * spacing), v / (0.42 * spacing), seed);
    const grit = noise(x / (2 * step), z / (2 * step), seed ^ 8191) - 0.5;
    const d = depths[i];
    const toe = Math.min(height * 0.30, Math.max(0, ground(x, z) - base));
    const talus = Math.min(d * (0.61 + 0.36 * fractured), height * 0.17) + grit * Math.min(d * 0.12, 2.5);
    const joint = smooth((noise(u / (0.17 * spacing), v / spacing, seed ^ 593) - 0.62) / 0.32);
    const lip = apronWidth * (0.67 + 0.51 * fractured) + (grit * 0.6 + joint * 0.46) * cliffWidth;
    const wall = smooth((d - lip) / cliffWidth);
    const crown = smooth((d - lip - cliffWidth * 0.45) / Math.max(step, deepest * 0.45));
    const shoulder = height * (0.21 + 0.10 * fractured) * smooth((d - lip * 0.34) / Math.max(step, lip * 1.14));
    const crest = height * (0.43 + 0.28 * ridge + 0.20 * tower + 0.12 * fractured + 0.078 * grit -
      0.11 * joint - 0.13 * (1 - crown));
    return { x, z, wall, relief: (toe + talus + shoulder) * (1 - wall) + crest * wall };
  });
  const peak = samples.reduce((a, b) => a.relief > b.relief ? a : b);
  const lift = height - peak.relief;
  const top: Vec3[] = samples.map(({ x, z, wall, relief }) => [
    x, base + Math.min(height, Math.max(0, relief + lift * wall / Math.max(0.01, peak.wall))), z,
  ]);
  top[samples.indexOf(peak)][1] = base + height;

  // Bed heights jitter slightly; each band keeps the same dip through every face.
  const unit = Math.max(4.5, height / 17);
  const dipX = (random(8, 3, seed) - 0.5) * 0.28, dipZ = (random(6, 1, seed) - 0.5) * 0.34;
  const level = ([x, y, z]: Vec3) => (y - base - (x - ox) * dipX - (z - oz) * dipZ) / unit;
  const bed = (i: number) => i + 0.45 * random(i, 8, seed);
  for (const { a, b, c } of tris) {
    const p = [top[a], top[b], top[c]];
    const x = (p[0][0] + p[1][0] + p[2][0]) / 3, z = (p[0][2] + p[1][2] + p[2][2]) / 3;
    if (signedOutlineDistance(closed, x, z) >= 0) continue;
    const wall = (samples[a].wall + samples[b].wall + samples[c].wall) / 3;
    const tone = (noise(x / (step * 1.3), z / (step * 1.3), seed ^ 8191) - 0.5) * 29;
    const relativeHeight = ((p[0][1] + p[1][1] + p[2][1]) / 3 - base) / height;
    if (wall < 0.24 && relativeHeight < 0.31) {
      mesh.face(p, [0, 1, 0], snowy(colour(157 + tone, 152 + tone, 138 + tone)));
      continue;
    }
    const levels = p.map(level);
    const low = Math.floor(Math.min(...levels)) - 1, high = Math.floor(Math.max(...levels));
    for (let i = low; i <= high; i++) {
      const face = cut(cut(p, bed(i), level, 1), bed(i + 1), level, -1);
      const shade = tone + (random(i, 11, seed) - 0.5) * 15;
      const warm = random(i, 12, seed) * 11;
      const ramp = snowy(colour(145 + shade + warm, 147 + shade + warm * 0.5, 142 + shade - warm * 0.38));
      for (let j = 1; j + 1 < face.length; j++) mesh.face([face[0], face[j], face[j + 1]], [0, 1, 0], ramp);
    }
  }
  const skirt = snowy(colour(134, 132, 116));
  for (const [a, b] of edges) {
    const p = top[a], q = top[b];
    const bottom: Vec3 = [p[0], base, p[2]], end: Vec3 = [q[0], base, q[2]];
    const out: Vec3 = [q[2] - p[2], 0, p[0] - q[0]];
    const size = Math.hypot(out[0], out[2]);
    if (size < 1e-6) continue;
    const x = (p[0] + q[0]) / 2 + out[0] * 0.02 / size, z = (p[2] + q[2]) / 2 + out[2] * 0.02 / size;
    const normal = signedOutlineDistance(closed, x, z) < 0 ? out.map((v) => -v) as Vec3 : out;
    mesh.face([bottom, end, p], normal, skirt);
    mesh.face([end, q, p], normal, skirt);
  }
  return true;
}
