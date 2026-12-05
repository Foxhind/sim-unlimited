import { thinFaces } from './far-lod';
import { latLonToEnu, tileBounds, tileCenter, type Tile } from './geodesy';
import type { mat4, vec3, vec4 } from 'gl-matrix';
import type { GeometryBounds } from './geometry-bounds';
import { WINDOW_ATTR_FLOATS } from './building-mesher';

/** Maximum sampled displacement of the simplified surface, metres. */
export const SURFACE_LOD_ERROR_M = 0.035;
export const SURFACE_LOD_VERSION = 1;
const RIM_TOLERANCE_M = 0.006;
const MAX_EDGE_M = 100;
const PAINT_UV_TOLERANCE_M = 0.008;
const ENTER_MEDIUM_PX = 0.55;
const KEEP_MEDIUM_PX = 0.7;

/** Estimate the error at the nearest depth of the tile, with hysteresis during camera motion. */
export function useMediumSurface(
  bounds: GeometryBounds, offset: vec4, eye: vec3, view: mat4, proj: mat4, height: number, wasMedium: boolean,
): boolean {
  const pixelsPerUnit = height * Math.abs(proj[5]) / 2;
  const budget = wasMedium ? KEEP_MEDIUM_PX : ENTER_MEDIUM_PX;
  if (proj[15] === 1) return SURFACE_LOD_ERROR_M * pixelsPerUnit <= budget;
  const cos = Math.cos(offset[3]), sin = Math.sin(offset[3]);
  const vx = view[2] * cos + view[10] * sin, vz = view[10] * cos - view[2] * sin, vy = view[6];
  const radius = Math.hypot(Math.max(Math.abs(bounds.minX), Math.abs(bounds.maxX)), Math.max(Math.abs(bounds.minZ), Math.abs(bounds.maxZ)));
  const farthest = Math.hypot(offset[0] - eye[0], offset[2] - eye[2]) + radius;
  const minY = bounds.minY - farthest * farthest / (2 * 6371000);
  const nearestDepth = -(view[2] * offset[0] + vy * offset[1] + view[10] * offset[2] + view[14]
    + vx * (vx >= 0 ? bounds.maxX : bounds.minX) + vz * (vz >= 0 ? bounds.maxZ : bounds.minZ)
    + vy * (vy >= 0 ? bounds.maxY : minY));
  // An error in depth also moves vertices across the screen towards its edges.
  const edgeFactor = Math.hypot(1, 1 / proj[0], 1 / proj[5]);
  return nearestDepth * budget >= SURFACE_LOD_ERROR_M * pixelsPerUnit * edgeFactor;
}

/**
 * Thin the already-welded surface. Material, depth, lighting and paint seams split the vertices
 * in this index, so each patch simplifies independently. The index refers to the same streams as
 * the full mesh, keeping its ramps, normals, depth layers and lane/track shader data.
 */
export function surfaceLod(
  tile: Tile, vertices: ArrayBuffer, indexBuffer: ArrayBuffer, rampsBuffer: ArrayBuffer,
  levelsBuffer: ArrayBuffer, roadAttrs?: ArrayBuffer,
): ArrayBuffer {
  const full = new Uint32Array(indexBuffer);
  if (full.length < 12) return new ArrayBuffer(0);
  const verticesF32 = new Float32Array(vertices), ramps = new Uint32Array(rampsBuffer);
  const n = verticesF32.length / 6;
  const levels = new Float32Array(levelsBuffer);
  const paint = roadAttrs?.byteLength === n * WINDOW_ATTR_FLOATS * 4 ? new Float32Array(roadAttrs) : undefined;
  const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n), locked = new Uint8Array(n);
  const u = paint && new Float32Array(n), v = paint && new Float32Array(n);
  const { north, south, west, east } = tileBounds(tile), center = tileCenter(tile);
  const rim = [[north, west], [north, east], [south, east], [south, west]].map(([lat, lon]) => {
    const [e, n] = latLonToEnu(center, lat, lon, 0);
    return [e, -n];
  });
  const edges = rim.map(([x, z], i) => {
    const [nx, nz] = rim[(i + 1) % rim.length], dx = nx - x, dz = nz - z, length = Math.hypot(dx, dz);
    return { x, z, px: -dz / length, pz: dx / length };
  });
  for (let i = 0; i < n; i++) {
    x[i] = verticesF32[i * 6];
    y[i] = verticesF32[i * 6 + 1];
    z[i] = verticesF32[i * 6 + 2];
    // Keep steep features and all vertices along the interfaces between tiles.
    if (verticesF32[i * 6 + 4] < 0.96 || edges.some(e => (x[i] - e.x) * e.px + (z[i] - e.z) * e.pz < 0.5)) locked[i] = 1;
    if (paint && u && v) {
      u[i] = paint[i * WINDOW_ATTR_FLOATS];
      v[i] = paint[i * WINDOW_ATTR_FLOATS + 1];
    }
  }
  const sameClass = (a: number, b: number) => {
    if (ramps[a] !== ramps[b] || levels[a] !== levels[b]) return false;
    const aa = a * WINDOW_ATTR_FLOATS, bb = b * WINDOW_ATTR_FLOATS;
    return !paint || (paint[aa + 2] === paint[bb + 2] && paint[aa + 3] === paint[bb + 3] && paint[aa + 4] === paint[bb + 4]);
  };
  for (let i = 0; i < full.length; i += 3) {
    const a = full[i], b = full[i + 1], c = full[i + 2];
    if (!sameClass(a, b) || !sameClass(a, c)) locked[a] = locked[b] = locked[c] = 1;
  }
  const { faces } = thinFaces({
    x, y, z, locked: i => locked[i] === 1, faces: full, colour: new Uint8Array(full.length / 3),
    attributes: u && v ? [{ values: u, tolerance: PAINT_UV_TOLERANCE_M }, { values: v, tolerance: PAINT_UV_TOLERANCE_M }] : undefined,
  }, SURFACE_LOD_ERROR_M, MAX_EDGE_M, RIM_TOLERANCE_M);
  // A second index is only worth keeping when it cuts a useful fraction of the mesh.
  return faces.length <= full.length * 0.92 ? faces.buffer as ArrayBuffer : new ArrayBuffer(0);
}
