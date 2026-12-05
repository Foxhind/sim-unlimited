import { SLAB_THICK_M } from './bridge-mesher';
import type { Vec3 } from './geodesy';
import type { OsmLine } from './osm-types';

const CELL_M = 24;
const BASE_CLEARANCE_M = 0.05;

export type OverheadBlocker = (from: Vec3, to: Vec3, radius: number, baseY: number, owner: OsmLine['tags']) => boolean;

interface Soffit {
  a: Vec3;
  dyB: number;
  dyC: number;
  ux: number;
  uz: number;
  vx: number;
  vz: number;
  owner?: OsmLine['tags'];
}

/** Slab undersides in tile ENU, indexed for the poles and arms built in the same tile. */
export class DeckClearance {
  private readonly cells = new Map<string, Soffit[]>();

  add(a: Vec3, b: Vec3, c: Vec3, owner?: OsmLine['tags']): void {
    const bx = b[0] - a[0], bz = b[2] - a[2], cx = c[0] - a[0], cz = c[2] - a[2];
    const det = bx * cz - bz * cx;
    if (Math.abs(det) < 1e-8) return;
    // Gradients of the barycentric weights of b and c in the horizontal plane.
    const face = { a, dyB: b[1] - a[1], dyC: c[1] - a[1], ux: cz / det, uz: -cx / det, vx: -bz / det, vz: bx / det, owner };
    const minX = Math.floor(Math.min(a[0], b[0], c[0]) / CELL_M), maxX = Math.floor(Math.max(a[0], b[0], c[0]) / CELL_M);
    const minZ = Math.floor(Math.min(a[2], b[2], c[2]) / CELL_M), maxZ = Math.floor(Math.max(a[2], b[2], c[2]) / CELL_M);
    for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
      const key = `${x},${z}`;
      const bin = this.cells.get(key);
      if (bin) bin.push(face);
      else this.cells.set(key, [face]);
    }
  }

  readonly blocks: OverheadBlocker = (from, to, radius, baseY, owner) => {
    if (this.cells.size === 0) return false;
    const minX = Math.floor((Math.min(from[0], to[0]) - radius) / CELL_M), maxX = Math.floor((Math.max(from[0], to[0]) + radius) / CELL_M);
    const minZ = Math.floor((Math.min(from[2], to[2]) - radius) / CELL_M), maxZ = Math.floor((Math.max(from[2], to[2]) + radius) / CELL_M);
    for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
      for (const face of this.cells.get(`${x},${z}`) ?? []) {
        if (face.owner !== owner && intersects(face, from, to, radius, baseY)) return true;
      }
    }
    return false;
  };
}

/** Clip a pole or arm against a slab prism, allowing for the member's thickness. */
function intersects(s: Soffit, from: Vec3, to: Vec3, radius: number, baseY: number): boolean {
  const fx = from[0] - s.a[0], fz = from[2] - s.a[2], tx = to[0] - s.a[0], tz = to[2] - s.a[2];
  const u0 = s.ux * fx + s.uz * fz, u1 = s.ux * tx + s.uz * tz;
  const v0 = s.vx * fx + s.vz * fz, v1 = s.vx * tx + s.vz * tz;
  let lo = 0, hi = 1;
  const clip = (a: number, b: number): boolean => {
    if (a < 0 && b < 0) return false;
    if (a < 0) lo = Math.max(lo, a / (a - b));
    else if (b < 0) hi = Math.min(hi, a / (a - b));
    return lo <= hi;
  };
  const um = radius * Math.hypot(s.ux, s.uz), vm = radius * Math.hypot(s.vx, s.vz);
  const wm = radius * Math.hypot(s.ux + s.vx, s.uz + s.vz);
  if (!clip(u0 + um, u1 + um) || !clip(v0 + vm, v1 + vm) || !clip(1 - u0 - v0 + wm, 1 - u1 - v1 + wm)) return false;
  const y0 = s.a[1] + s.dyB * u0 + s.dyC * v0, y1 = s.a[1] + s.dyB * u1 + s.dyC * v1;
  const h0 = from[1] - y0, h1 = to[1] - y1;
  return clip(y0 - baseY - BASE_CLEARANCE_M, y1 - baseY - BASE_CLEARANCE_M) &&
    clip(h0 + radius, h1 + radius) && clip(SLAB_THICK_M + radius - h0, SLAB_THICK_M + radius - h1);
}
