import { WINDOWS } from '../engine/palette';
import type { XZ } from './roof-shapes';

const REACH_M = 48;
const REACH2 = REACH_M ** 2;
const CELL_M = 16;
/** Sampling interval for long receiving walls, in metres. */
export const BUILDING_LIGHT_STEP_M = 24;

export interface BuildingLightVolume {
  /** Identity shared with the receiving mesh. */
  owner: object;
  rings: XZ[][];
  base: number;
  top: number;
  windowBase: number;
  windowTop: number;
  allNight: boolean;
  /** Window area relative to an ordinary facade. */
  aperture: number;
}

interface Wall {
  volume: BuildingLightVolume;
  x: number;
  z: number;
  dx: number;
  dz: number;
  nx: number;
  nz: number;
  length: number;
  invLength2: number;
}

interface Contribution {
  wall?: Wall;
  dx: number;
  dy: number;
  dz: number;
  weight: number;
}

const cell = (x: number): number => Math.floor(x / CELL_M);
const key = (i: number, j: number): number => i + j * 65536;

/** Approximate a facade's windows by a luminous rectangle and bake one diffuse bounce. */
export function indexBuildingLights(volumes: readonly BuildingLightVolume[]) {
  const sources = new Map<number, Wall[]>();
  const occluders = new Map<number, Wall[]>();
  function add(index: Map<number, Wall[]>, i: number, j: number, wall: Wall): void {
    const id = key(i, j);
    const bin = index.get(id);
    if (bin) bin.push(wall);
    else index.set(id, [wall]);
  }
  for (const volume of volumes) for (const ring of volume.rings) {
    for (let i = 0; i < ring.length; i++) {
      const [x, z] = ring[i], [ex, ez] = ring[(i + 1) % ring.length];
      const dx = ex - x, dz = ez - z;
      const length = Math.hypot(dx, dz);
      if (length < 0.01) continue;
      const emits = volume.aperture > 0 && length >= WINDOWS.MIN_EDGE_M;
      const wall = { volume, x, z, dx, dz, nx: dz / length, nz: -dx / length, length, invLength2: 1 / length ** 2 };
      const x0 = Math.min(x, ex), x1 = Math.max(x, ex), z0 = Math.min(z, ez), z1 = Math.max(z, ez);
      for (let j = cell(z0); j <= cell(z1); j++) {
        for (let k = cell(x0); k <= cell(x1); k++) add(occluders, k, j, wall);
      }
      if (!emits) continue;
      for (let j = cell(z0 - REACH_M); j <= cell(z1 + REACH_M); j++) {
        const bottom = j * CELL_M, top = bottom + CELL_M;
        const gz = Math.max(z0 - top, bottom - z1, 0);
        for (let k = cell(x0 - REACH_M); k <= cell(x1 + REACH_M); k++) {
          const left = k * CELL_M, right = left + CELL_M;
          const gx = Math.max(x0 - right, left - x1, 0);
          const front = wall.nx * ((wall.nx > 0 ? right : left) - x) + wall.nz * ((wall.nz > 0 ? top : bottom) - z);
          if (gx * gx + gz * gz < REACH2 && front > 0.15) add(sources, k, j, wall);
        }
      }
    }
  }

  function blocked(source: Wall, x: number, y: number, z: number, dx: number, dy: number, dz: number): boolean {
    const i0 = cell(Math.min(x, x + dx)), i1 = cell(Math.max(x, x + dx));
    const j0 = cell(Math.min(z, z + dz)), j1 = cell(Math.max(z, z + dz));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const walls = occluders.get(key(i, j));
      if (!walls) continue;
      for (const wall of walls) {
        if (wall === source) continue;
        // Test the height of the ray only where it crosses a footprint edge.
        const det = dx * wall.dz - dz * wall.dx;
        if (Math.abs(det) < 1e-6) continue;
        const ox = wall.x - x, oz = wall.z - z;
        const t = (ox * wall.dz - oz * wall.dx) / det;
        if (t <= 0.002 || t >= 0.998) continue;
        const h = y + t * dy;
        if (h <= wall.volume.base || h >= wall.volume.top) continue;
        const s = (ox * dz - oz * dx) / det;
        if (s >= 0 && s <= 1) return true;
      }
    }
    return false;
  }

  // Most of the bounce comes from the nearest facing walls. Limit visibility work per sample in dense tiles.
  const candidates = (): Contribution[] => Array.from({ length: 3 }, () => ({ dx: 0, dy: 0, dz: 0, weight: 0 }));
  const ordinary = candidates(), allNight = candidates();
  function remember(best: Contribution[], wall: Wall, dx: number, dy: number, dz: number, weight: number): void {
    let i = best.length - 1;
    if (weight <= best[i].weight) return;
    const slot = best[i];
    while (i > 0 && weight > best[i - 1].weight) {
      best[i] = best[i - 1];
      i--;
    }
    slot.wall = wall;
    slot.dx = dx;
    slot.dy = dy;
    slot.dz = dz;
    slot.weight = weight;
    best[i] = slot;
  }
  function visibleWeight(best: readonly Contribution[], x: number, y: number, z: number): number {
    let sum = 0;
    for (const { wall, dx, dy, dz, weight } of best) {
      if (!wall || weight === 0) break;
      if (!blocked(wall, x, y, z, dx, dy, dz)) sum += weight;
    }
    return Math.round(65535 * Math.min(sum, 1));
  }

  return {
    /** Subdivide only walls with a potential source on the outside of their plane. */
    facesLight(owner: object, p: XZ, q: XZ, bottom: number, top: number): boolean {
      const nx = q[1] - p[1], nz = p[0] - q[0];
      const x0 = Math.min(p[0], q[0]) - REACH_M, x1 = Math.max(p[0], q[0]) + REACH_M;
      const z0 = Math.min(p[1], q[1]) - REACH_M, z1 = Math.max(p[1], q[1]) + REACH_M;
      for (let j = cell(Math.min(p[1], q[1])); j <= cell(Math.max(p[1], q[1])); j++) {
        for (let k = cell(Math.min(p[0], q[0])); k <= cell(Math.max(p[0], q[0])); k++) {
          const bin = sources.get(key(k, j));
          if (!bin) continue;
          for (const s of bin) {
            if (s.volume.owner === owner || s.volume.windowTop + REACH_M <= bottom || s.volume.windowBase - REACH_M >= top) continue;
            if (Math.max(s.x, s.x + s.dx) < x0 || Math.min(s.x, s.x + s.dx) > x1 ||
                Math.max(s.z, s.z + s.dz) < z0 || Math.min(s.z, s.z + s.dz) > z1) continue;
            const side = nx * (s.x - p[0]) + nz * (s.z - p[1]);
            if (Math.max(side, side + nx * s.dx + nz * s.dz) > 0 &&
                Math.max(s.nx * (p[0] - s.x) + s.nz * (p[1] - s.z), s.nx * (q[0] - s.x) + s.nz * (q[1] - s.z)) > 0) return true;
          }
        }
      }
      return false;
    },

    /** Packed UNORM16 coefficients for ordinary windows and windows that stay on all night. */
    at(owner: object, x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
      const bin = sources.get(key(cell(x), cell(z)));
      if (!bin) return 0;
      for (const c of ordinary) c.weight = 0;
      for (const c of allNight) c.weight = 0;
      for (const s of bin) {
        const { volume } = s;
        const separation = (x - s.x) * s.nx + (z - s.z) * s.nz;
        if (volume.owner === owner || separation < 0.15 || separation >= REACH_M) continue;
        const t = Math.max(0, Math.min(1, ((x - s.x) * s.dx + (z - s.z) * s.dz) * s.invLength2));
        const dx = s.x + s.dx * t - x, dz = s.z + s.dz * t - z;
        // A roof facing a tall facade receives light from its upper windows.
        const aimY = y + ny * 7;
        const dy = Math.max(volume.windowBase, Math.min(volume.windowTop, aimY)) - y;
        const d2 = dx * dx + dy * dy + dz * dz;
        const facing = nx * dx + ny * dy + nz * dz;
        if (d2 >= REACH2 || facing <= 0) continue;
        const d = Math.sqrt(d2);
        const height = volume.windowTop - volume.windowBase;
        // Solid-angle approximation, softened at very short distances and tapered at the cutoff.
        const weight = volume.aperture * facing * separation / d2 * (1 - d2 / REACH2) ** 2
          * s.length / (s.length + d + 3) * height / (height + d + 3);
        if (weight >= 1 / 1024) remember(volume.allNight ? allNight : ordinary, s, dx, dy, dz, weight);
      }
      return (visibleWeight(ordinary, x, y, z) | (visibleWeight(allNight, x, y, z) << 16)) >>> 0;
    },
  };
}
