import { VINE } from '../world/landuse-mesher';
import type { vec3, vec4 } from 'gl-matrix';
import { EARTH_R } from '../world/geodesy';
import { CHRISTMAS_TREE, INSTANCE, TREE_RADII, TREE_STRIDE } from '../world/props-mesher';
import { weld } from '../world/weld';
import { SLOPE_ASPECT_ATTR } from './palette';
import { must } from './gl';
import { detailedTree, MIDDLE_SPRAY_LAYER, SPRAY_LAYER, texturedRange, TREE_BRANCH_RANGE, TREE_DETAIL } from './tree-detail';

export interface TreeRun {
  rows: Float32Array;
  slopes?: Int8Array;
  type: number;
}

export interface DetailDraw {
  vao: WebGLVertexArrayObject;
  /** First element and element count in the shared triangle index. */
  first: number;
  vertices: number;
  count: number;
  layer: number;
}

export interface DetailDraws {
  near?: DetailDraw;
  middle?: DetailDraw;
}

interface TreeRows {
  data: Float32Array;
  count: number;
}

interface DetailBatch extends TreeRows {
  draws: DetailDraw[];
  stream?: WebGLBuffer;
}

const stride = TREE_STRIDE + 1;

function copyTreeRow(run: TreeRun, out: TreeRows, start: number, index: number): void {
  const dest = out.count++ * stride;
  for (let k = 0; k < TREE_STRIDE; k++) out.data[dest + k] = run.rows[start + k];
  // Type is constant within a run. Reuse its slot for the original thinning rank.
  out.data[dest + 5] = index;
  out.data[dest + TREE_STRIDE] = Math.max(-1, (run.slopes?.[index] ?? 0) / 127);
}

/** Partition the visible prefix in one scan, including both models in the transition band. */
export function collectTrees(run: TreeRun, count: number, offset: vec4, eye: vec3, near: TreeRows, middle: TreeRows,
  planes?: readonly Float32Array[], detailScale = 1): void {
  const vine = run.type === INSTANCE.VINE;
  detailScale = texturedRange(run.type, detailScale);
  const nearEnd2 = (TREE_DETAIL.end * detailScale + 0.1) ** 2;
  const middleStart2 = (TREE_DETAIL.full * detailScale - 0.1) ** 2;
  const middleEnd2 = (TREE_DETAIL.middleEnd * detailScale + 0.1) ** 2;
  const c = Math.cos(offset[3]),
    s = Math.sin(offset[3]);
  const dx = eye[0] - offset[0],
    dz = eye[2] - offset[2];
  const x = dx * c + dz * s,
    z = dz * c - dx * s,
    y = eye[1] - offset[1];
  near.count = middle.count = 0;
  const rows = run.rows;
  // Both textured levels end before tree thinning starts to widen the crown.
  // Enclose the trunk below ground as well as the crown at every yaw.
  const radius = run.type === INSTANCE.CHRISTMAS_TREE ? CHRISTMAS_TREE.RADIUS : TREE_RADII[run.type];
  const extent = vine ? VINE.span / 2 : Math.hypot(radius, 0.6);
  instances: for (let i = 0; i < count; i++) {
    const start = i * TREE_STRIDE;
    const horizontal2 = (rows[start] - x) ** 2 + (rows[start + 2] - z) ** 2;
    const dist2 = horizontal2 + (rows[start + 1] - y) ** 2;
    if (dist2 > middleEnd2) continue;
    const h = rows[start + 3];
    if (planes) {
      const radius = vine
        ? Math.hypot(h * extent, VINE.halfWidth, 1.25 + Math.abs(rows[start + 8]) / 2)
        : h * extent + 0.05;
      const wx = offset[0] + rows[start] * c - rows[start + 2] * s;
      const wz = offset[2] + rows[start] * s + rows[start + 2] * c;
      const wy = offset[1] + rows[start + 1] + (vine ? 0.9 : h * 0.5) - horizontal2 / (2 * EARTH_R);
      // Depth is assigned separately by the shaders. Only the side planes apply.
      for (let j = 0; j < 4 && j < planes.length; j++) {
        const p = planes[j];
        if (p[0] * wx + p[1] * wy + p[2] * wz + p[3] < -radius) continue instances;
      }
    }
    const scale = Math.min(1, Math.max(TREE_BRANCH_RANGE.minScale, h / TREE_BRANCH_RANGE.referenceHeight));
    if (dist2 <= nearEnd2 * scale * scale) copyTreeRow(run, near, start, i);
    if (dist2 >= middleStart2 * scale * scale) copyTreeRow(run, middle, start, i);
  }
}

/** Reusable instance streams for the two textured levels. The caller draws them before the next run. */
export class TreeBatch {
  private readonly near: DetailBatch = { data: new Float32Array(0), count: 0, draws: [] };
  private readonly middle: DetailBatch = { data: new Float32Array(0), count: 0, draws: [] };
  private readonly result: DetailDraws = {};

  prepare(gl: WebGL2RenderingContext, run: TreeRun, count: number, offset: vec4, eye: vec3, planes: readonly Float32Array[], detailScale: number): DetailDraws | undefined {
    if (this.near.data.length < count * stride) this.near.data = new Float32Array(count * stride);
    if (this.middle.data.length < count * stride) this.middle.data = new Float32Array(count * stride);
    collectTrees(run, count, offset, eye, this.near, this.middle, planes, detailScale);
    if (!this.near.count && !this.middle.count) return;
    this.result.near = this.upload(gl, this.near, run.type, 'near');
    this.result.middle = this.upload(gl, this.middle, run.type, 'middle');
    return this.result;
  }

  private upload(gl: WebGL2RenderingContext, batch: DetailBatch, type: number, level: 'near' | 'middle'): DetailDraw | undefined {
    if (!batch.count) return;
    if (!batch.stream) this.init(gl, batch, level);
    const draw = batch.draws[type];
    gl.bindBuffer(gl.ARRAY_BUFFER, batch.stream!);
    gl.bufferData(gl.ARRAY_BUFFER, batch.data, gl.STREAM_DRAW, 0, batch.count * stride);
    draw.count = batch.count;
    return draw;
  }

  private init(gl: WebGL2RenderingContext, batch: DetailBatch, level: 'near' | 'middle'): void {
    const vao = must(gl.createVertexArray(), 'textured trees');
    gl.bindVertexArray(vao);
    const layers = level === 'near' ? SPRAY_LAYER : MIDDLE_SPRAY_LAYER;
    const shapes = layers.map((_, type) => detailedTree(type, level));
    const geometry = new Float32Array(shapes.reduce((n, shape) => n + shape.length, 0));
    let start = 0;
    shapes.forEach((shape, type) => {
      geometry.set(shape, start);
      batch.draws[type] = {
        vao,
        first: start / TREE_DETAIL.stride,
        vertices: shape.length / TREE_DETAIL.stride,
        count: 0,
        layer: layers[type],
      };
      start += shape.length;
    });
    const attributes = (layout: number[][], width: number, divisor: number) => {
      for (const [loc, size, at] of layout) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, width * 4, at * 4);
        gl.vertexAttribDivisor(loc, divisor);
      }
    };
    // Weld only identical corners so the UVs, lighting and provoking vertex stay intact.
    const mesh = weld(geometry.length / TREE_DETAIL.stride, [{ data: geometry, size: TREE_DETAIL.stride }]);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, must(gl.createBuffer(), 'textured tree indices'));
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.index, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, must(gl.createBuffer(), 'textured tree geometry'));
    gl.bufferData(gl.ARRAY_BUFFER, mesh.streams[0], gl.STATIC_DRAW);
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
    batch.stream = must(gl.createBuffer(), 'textured tree instances');
    gl.bindBuffer(gl.ARRAY_BUFFER, batch.stream);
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
