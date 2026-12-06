import { must } from '../engine/gl';
import { pointValue } from '../engine/palette';
import type { GeometryBounds } from './geometry-bounds';
import type { RoofFrame } from './roof-shapes';

export const BUILDING_SILHOUETTE_STRIDE = 11;

/** One instance: centre and vertical span, footprint axes and half-extents, roof base and colours. */
export function pushBuildingSilhouette(
  out: number[], frame: RoofFrame, bottom: number, top: number, roofBase: number, wall: number, roof: number,
): void {
  out.push(frame.origin[0], bottom, frame.origin[1], top, frame.u[0], frame.u[1], frame.halfU, frame.halfV,
    roofBase, pointValue(wall), pointValue(roof));
}

export function uploadBuildingSilhouettes(gl: WebGL2RenderingContext, data: ArrayBuffer, bounds?: GeometryBounds) {
  if (data.byteLength === 0) return undefined;
  const stride = BUILDING_SILHOUETTE_STRIDE * Float32Array.BYTES_PER_ELEMENT;
  if (bounds) {
    const instances = new Float32Array(data);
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
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  for (let i = 0; i < 3; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, i === 2 ? 3 : 4, gl.FLOAT, false, stride, i * 16);
    gl.vertexAttribDivisor(i, 1);
  }
  gl.bindVertexArray(null);
  return { vao, buffer, count: data.byteLength / stride };
}
