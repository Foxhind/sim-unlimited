import { must } from '../engine/gl';
import { pointValue, FACADE_BLIND } from '../engine/palette';
import type { GeometryBounds } from './geometry-bounds';
import { buildingWings } from './building-wings';
import type { RoofFrame, XZ } from './roof-shapes';

// Three visible wall corners (foot and eave at each), back eave, two ridge
// endpoints. The final index supplies the flat attributes for each triangle.
export const BUILDING_BOX_INDEX = new Uint16Array([
  0, 1, 2, 1, 3, 2, // long wall
  2, 3, 4, 3, 5, 4, // end wall
  3, 7, 5,          // gable, degenerate on flat roofs
  3, 7, 1, 7, 8, 1, // near roof slope
  7, 5, 6, 7, 8, 6, // far roof slope
]);

export const BUILDING_SILHOUETTE_STRIDE = 14;

/** One instance: centre and vertical span, footprint axes and half-extents, roof base, colours, window code and vertical window range. */
export function pushBuildingSilhouette(
  out: number[], frame: RoofFrame, bottom: number, top: number, roofBase: number, wall: number, roof: number,
  rings?: XZ[][], windows?: { code: number; base: number; height: number },
): void {
  const wings = rings && buildingWings(frame, rings);
  for (const f of wings ?? [frame]) {
    out.push(f.origin[0], bottom, f.origin[1], top, f.u[0], f.u[1], f.halfU, f.halfV,
      roofBase, pointValue(wall), pointValue(roof), windows?.code ?? FACADE_BLIND, windows?.base ?? bottom, windows?.height ?? 0);
  }
}

/** One draw per tile. Use a single plane only if the entire tile is distant and
 * seen at a grazing angle (under 7 degrees) or steeply from above (over 55 degrees). */
export const BUILDING_LOD = { BOX: 0, FACADE: 1, ROOF: 2 } as const;
export function buildingLod(run: number, radius: number, above: number, ortho = false): number {
  if (!ortho && Math.hypot(Math.max(0, run - radius), above) >= 3600) {
    if (above > (run + radius) * 1.43) return BUILDING_LOD.ROOF;
    if (Math.abs(above) < (run - radius) * 0.12) return BUILDING_LOD.FACADE;
  }
  return BUILDING_LOD.BOX;
}

/** Compact only the render instances. The cached footprint records have dimensions
 * but no OSM tags. Keep slender towers and spires even on very small footprints. */
export function compactSilhouettes(data: ArrayBuffer): Float32Array<ArrayBuffer> {
  const a = new Float32Array(data), stride = BUILDING_SILHOUETTE_STRIDE;
  let end = 0;
  for (let i = 0; i < a.length; i += stride) {
    const height = a[i + 3] - a[i + 1], area = 4 * a[i + 6] * a[i + 7];
    if ((height < 12 && area < 24) || (height < 1.5 && area < 120)) continue;
    if (end !== i) a.copyWithin(end, i, i + stride);
    end += stride;
  }
  return a.subarray(0, end);
}

export function uploadBuildingSilhouettes(gl: WebGL2RenderingContext, data: ArrayBuffer, bounds?: GeometryBounds) {
  const instances = compactSilhouettes(data);
  if (!instances.length) return undefined;
  const stride = BUILDING_SILHOUETTE_STRIDE * Float32Array.BYTES_PER_ELEMENT;
  if (bounds) {
    for (let i = 0; i < instances.length; i += BUILDING_SILHOUETTE_STRIDE) {
      const bottom = instances[i + 1], top = instances[i + 3];
      const radius = Math.hypot(instances[i + 6], instances[i + 7]);
      bounds.include(instances[i], bottom, instances[i + 2], radius, 0, top - bottom);
    }
  }
  const vao = must(gl.createVertexArray(), 'building silhouette VAO');
  const buffer = must(gl.createBuffer(), 'building silhouettes');
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, instances, gl.STATIC_DRAW);
  for (let i = 0; i < 4; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, i === 3 ? 2 : 4, gl.FLOAT, false, stride, i * 16);
    gl.vertexAttribDivisor(i, 1);
  }
  gl.bindVertexArray(null);
  return { vao, buffer, count: instances.byteLength / stride };
}
