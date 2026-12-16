import type { vec3, vec4 } from 'gl-matrix';
import { CELL_STRIDE, type DrawCells } from '../world/draw-cells';
import { GeometryBounds } from '../world/geometry-bounds';

/** Merge adjacent visible cells into runs of the bound index, reusing the command arrays. */
export class CellBatch {
  private readonly box = new GeometryBounds();
  private counts = new Int32Array(256);
  private offsets = new Int32Array(256);
  private readonly multi: WEBGL_multi_draw | null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.multi = gl.getExtension('WEBGL_multi_draw');
  }

  draw(cells: DrawCells, base: number, first: number, count: number, offset: vec4, eye: vec3,
    planes: readonly Float32Array[], range?: number, exclude?: readonly Float32Array[]): number {
    if (cells.length > this.counts.length * CELL_STRIDE) {
      this.counts = new Int32Array(cells.length / CELL_STRIDE);
      this.offsets = new Int32Array(this.counts.length);
    }
    const { counts, offsets, box, gl } = this;
    let runs = 0, drawn = 0, previous = -1;
    for (let i = 0; i < cells.length; i += CELL_STRIDE) {
      const start = base + cells[i];
      if (start >= first + count) break;
      const end = start + cells[i + 1];
      if (end <= first) continue;
      box.minX = cells[i + 2];
      box.minY = cells[i + 3];
      box.minZ = cells[i + 4];
      box.maxX = cells[i + 5];
      box.maxY = cells[i + 6];
      box.maxZ = cells[i + 7];
      if (!box.intersects(planes, offset, eye, undefined, range)) continue;
      // The reflection shader only reads the skyline outside the main image.
      if (exclude && box.intersects(exclude, offset, eye, undefined, undefined, true)) continue;
      const from = Math.max(first, start), to = Math.min(first + count, end);
      if (from === previous) counts[runs - 1] += to - from;
      else {
        offsets[runs] = from * 4;
        counts[runs++] = to - from;
      }
      previous = to;
      drawn += to - from;
    }
    if (runs > 1 && this.multi) {
      this.multi.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 0, gl.UNSIGNED_INT, offsets, 0, runs);
    } else {
      for (let i = 0; i < runs; i++) gl.drawElements(gl.TRIANGLES, counts[i], gl.UNSIGNED_INT, offsets[i]);
    }
    return drawn;
  }
}
