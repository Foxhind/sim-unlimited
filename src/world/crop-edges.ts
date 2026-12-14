import { gridLatLon, latLonToEnu, tileCenter, tileSizeMeters, type Tile } from './geodesy';
import type { GroundCover } from './ground-cover';
import type { P2 } from './ribbon-shapes';
import { must } from '../engine/gl';
import { CROP_PLOT_PATH_M, CROP_ROW_STYLE } from './crop-rows';

export const CROP_EDGE_GRID = 32;
export const CROP_EDGE_TEXTURE_WIDTH = 256;
export const CROP_SETBACK_M = { allotments: 3, farmland: 5 } as const;
export const CROP_EDGE_AA_M = 0.75;
export const CROP_EDGE_REACH_M = Math.max(
  CROP_SETBACK_M.allotments + CROP_PLOT_PATH_M,
  CROP_SETBACK_M.farmland + CROP_ROW_STYLE.farmland.pitchM * (1 - CROP_ROW_STYLE.farmland.fill),
) + CROP_EDGE_AA_M;
export const CROP_SHARED_EDGE = -1;

export function uploadCropEdges(gl: WebGL2RenderingContext, data: Float32Array<ArrayBuffer>): WebGLTexture {
  const texture = must(gl.createTexture(), 'crop edges');
  const width = CROP_EDGE_TEXTURE_WIDTH;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, data.length / (4 * width), 0, gl.RGBA, gl.FLOAT, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return texture;
}

/** Spatial index of crop outlines and at-grade obstacles. Cell headers point to runs of edge references. */
export function cropEdges(tile: Tile, grid: number, cover: GroundCover): Float32Array<ArrayBuffer> | undefined {
  const center = tileCenter(tile);
  const halfSide = tileSizeMeters(tile) * 0.503 + 2;
  const size = 2 * halfSide / CROP_EDGE_GRID;
  const reach = CROP_EDGE_REACH_M;
  const cellReachSq = (reach + size * Math.SQRT1_2) ** 2;
  const cells: (number[] | undefined)[] = new Array(CROP_EDGE_GRID ** 2);
  const edges: { points: [number, number, number, number]; area: number }[] = [];
  const cellAt = (v: number) => Math.min(CROP_EDGE_GRID - 1, Math.max(0, Math.floor((v + halfSide) / size)));
  const project = (lon: number, lat: number): P2 => {
    const [e, n] = latLonToEnu(center, lat, lon, 0);
    return [e, -n];
  };
  let entries = 0;
  const addEdge = ([ax, ay]: P2, [bx, by]: P2, area: number): void => {
    const minX = Math.min(ax, bx) - reach, maxX = Math.max(ax, bx) + reach;
    const minY = Math.min(ay, by) - reach, maxY = Math.max(ay, by) + reach;
    if (maxX < -halfSide || minX > halfSide || maxY < -halfSide || minY > halfSide) return;
    const dx = bx - ax, dy = by - ay, lengthSq = dx * dx + dy * dy;
    if (lengthSq < 1e-8) return;
    const index = edges.length;
    const x0 = cellAt(minX), x1 = cellAt(maxX), y0 = cellAt(minY), y1 = cellAt(maxY);
    let used = false;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = (x + 0.5) * size - halfSide - ax, py = (y + 0.5) * size - halfSide - ay;
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSq));
        if ((px - t * dx) ** 2 + (py - t * dy) ** 2 > cellReachSq) continue;
        (cells[y * CROP_EDGE_GRID + x] ??= []).push(index);
        entries++;
        used = true;
      }
    }
    if (used) edges.push({ points: [ax, ay, bx, by], area });
  };
  for (const { source, cropRows } of cover.shapes) {
    if (!cropRows || !('rings' in source)) continue;
    for (const ring of source.rings) {
      const outline = ring.map(([lon, lat]) => project(lon, lat));
      for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) addEdge(outline[j], outline[i], cropRows.area);
    }
  }
  for (const line of cover.cropObstacles ?? []) {
    const outline = line.map(([x, y]) => {
      const { lon, lat } = gridLatLon(tile, x, y, grid);
      return project(lon, lat);
    });
    for (let i = 1; i < outline.length; i++) addEdge(outline[i - 1], outline[i], CROP_SHARED_EDGE);
  }
  if (!entries) return;
  const firstEdge = 1 + cells.length;
  const firstEntry = firstEdge + edges.length;
  const height = Math.ceil((firstEntry + entries) / CROP_EDGE_TEXTURE_WIDTH);
  const data = new Float32Array(height * CROP_EDGE_TEXTURE_WIDTH * 4);
  data[0] = halfSide;
  edges.forEach(({ points }, i) => data.set(points, (firstEdge + i) * 4));
  let entry = firstEntry;
  cells.forEach((indices, cell) => {
    if (!indices) return;
    const header = (cell + 1) * 4;
    data[header] = entry;
    for (const i of indices) {
      data[entry * 4] = firstEdge + i;
      data[entry * 4 + 1] = edges[i].area;
      entry++;
    }
    data[header + 1] = entry;
  });
  return data;
}
