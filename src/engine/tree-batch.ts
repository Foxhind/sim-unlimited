import type { vec3, vec4 } from 'gl-matrix';
import { TREE_STRIDE } from '../world/props-mesher';
import { SLOPE_ASPECT_ATTR } from './palette';
import { must } from './gl';
import { detailedTree, SPRAY_LAYER, TREE_DETAIL } from './tree-detail';

export interface TreeRun {
  rows: Float32Array;
  slopes?: Int8Array;
  type: number;
}

export interface DetailDraw {
  vao: WebGLVertexArrayObject;
  first: number;
  vertices: number;
  count: number;
  layer: number;
}

const stride = TREE_STRIDE + 1;

/** Transform the eye into the tile frame once. Copy only the nearby rows
 * of the visible prefix, preserving yaw, clearance, colour and climate. */
export function collectTrees(run: TreeRun, count: number, offset: vec4, eye: vec3, out: Float32Array): number {
  const c = Math.cos(offset[3]),
    s = Math.sin(offset[3]);
  const dx = eye[0] - offset[0],
    dz = eye[2] - offset[2];
  const x = dx * c + dz * s,
    z = dz * c - dx * s,
    y = eye[1] - offset[1];
  const limit = (TREE_DETAIL.end + 0.1) ** 2;
  let n = 0;
  const rows = run.rows;
  for (let i = 0; i < count; i++) {
    const start = i * TREE_STRIDE;
    if ((rows[start] - x) ** 2 + (rows[start + 1] - y) ** 2 + (rows[start + 2] - z) ** 2 > limit) continue;
    for (let k = 0; k < TREE_STRIDE; k++) out[n * stride + k] = rows[start + k];
    // Type is constant within a run. Reuse its slot for the original thinning rank.
    out[n * stride + 5] = i;
    out[n * stride + TREE_STRIDE] = Math.max(-1, (run.slopes?.[i] ?? 0) / 127);
    n++;
  }
  return n;
}

/** One shared stream for all nearby trees, consumed immediately by the
 * caller. Tile VAOs and their shuffled far-distance runs stay untouched. */
export class TreeBatch {
  private staging = new Float32Array(0);
  private stream?: WebGLBuffer;
  private readonly draws: DetailDraw[] = [];

  prepare(gl: WebGL2RenderingContext, run: TreeRun, count: number, offset: vec4, eye: vec3): DetailDraw | undefined {
    if (this.staging.length < count * stride) this.staging = new Float32Array(count * stride);
    const n = collectTrees(run, count, offset, eye, this.staging);
    if (!n) return;
    if (!this.stream) this.init(gl);
    const draw = this.draws[run.type];
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stream!);
    gl.bufferData(gl.ARRAY_BUFFER, this.staging, gl.STREAM_DRAW, 0, n * stride);
    draw.count = n;
    return draw;
  }

  private init(gl: WebGL2RenderingContext): void {
    const vao = must(gl.createVertexArray(), 'near trees');
    gl.bindVertexArray(vao);
    const shapes = SPRAY_LAYER.map((_, type) => detailedTree(type));
    const geometry = new Float32Array(shapes.reduce((n, shape) => n + shape.length, 0));
    let start = 0;
    shapes.forEach((shape, type) => {
      geometry.set(shape, start);
      this.draws.push({
        vao,
        first: start / TREE_DETAIL.stride,
        vertices: shape.length / TREE_DETAIL.stride,
        count: 0,
        layer: SPRAY_LAYER[type],
      });
      start += shape.length;
    });
    const attributes = (layout: number[][], width: number, divisor: number) => {
      for (const [loc, size, at] of layout) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, width * 4, at * 4);
        gl.vertexAttribDivisor(loc, divisor);
      }
    };
    gl.bindBuffer(gl.ARRAY_BUFFER, must(gl.createBuffer(), 'near tree geometry'));
    gl.bufferData(gl.ARRAY_BUFFER, geometry, gl.STATIC_DRAW);
    attributes(
      [
        [0, 3, 0],
        [1, 3, 3],
        [2, 1, 6],
        [8, 3, 7],
      ],
      TREE_DETAIL.stride,
      0,
    );
    this.stream = must(gl.createBuffer(), 'near tree instances');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stream);
    attributes(
      [
        [3, 3, 0],
        [4, 2, 3],
        [9, 1, 5],
        [5, 1, 6],
        [6, 1, 7],
        [7, 1, 8],
        [SLOPE_ASPECT_ATTR, 1, TREE_STRIDE],
      ],
      stride,
      1,
    );
    gl.bindVertexArray(null);
  }
}
