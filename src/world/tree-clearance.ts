import { CLIFF_TAG } from './cliffs';
import earcut, { flatten } from 'earcut';
import { gridLatLon, tileSizeMeters, type Tile } from './geodesy';
import type { CoverShape } from './ground-cover';
import type { OsmArea, OsmLine } from './osm-types';
import { classifyLine, isPisteType, isTunnel, pisteWidth } from './way-styles';
import { parseLength } from './osm-length';

export interface TreeRoadCover {
  shapes: readonly CoverShape[];
  grid: number;
}

type Point = [number, number];
interface Strip {
  a: Point;
  b: Point;
  half: number;
  clearing?: boolean;
  margin?: number;
}
interface PavementTriangle extends Strip {
  c: Point;
}

const CELL_M = 48;
const ROAD_MARGIN_M = 0.4;
const PATH_MARGIN_M = 0.15;
const CUTLINE_WIDTH_M = 8;

function segmentDistanceSq(x: number, z: number, a: Point, b: Point): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const qx = x - a[0], qz = z - a[1];
  const t = Math.max(0, Math.min(1, (qx * dx + qz * dz) / (dx * dx + dz * dz || 1)));
  return (qx - t * dx) ** 2 + (qz - t * dz) ** 2;
}

function side(x: number, z: number, a: Point, b: Point): number {
  return (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]);
}

function distanceSq(x: number, z: number, surface: Strip | PavementTriangle): number {
  const { a, b } = surface;
  if (!('c' in surface)) return segmentDistanceSq(x, z, a, b);
  const { c } = surface;
  const ab = side(x, z, a, b), bc = side(x, z, b, c), ca = side(x, z, c, a);
  if ((ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0)) return 0;
  return Math.min(segmentDistanceSq(x, z, a, b), segmentDistanceSq(x, z, b, c), segmentDistanceSq(x, z, c, a));
}

/** The free canopy radius at an ENU point, up to the largest crown we render. */
export function treeClearance(
  tile: Tile,
  lines: readonly OsmLine[],
  areas: readonly OsmArea[],
  enu: (lon: number, lat: number) => Point,
  maxRadius: number,
  cover?: TreeRoadCover,
): (x: number, z: number, mappedTree?: boolean | 'hedge') => number {
  const cells = new Map<number, Array<Strip | PavementTriangle>>();
  const limit = Math.ceil(tileSizeMeters(tile) / (2 * CELL_M)) + 1;
  const cell = (m: number) => Math.floor(m / CELL_M);
  const key = (x: number, z: number) => x + z * (2 * limit + 1);
  const index = (surface: Strip | PavementTriangle) => {
    const { a, b, half } = surface;
    const c = 'c' in surface ? surface.c : b;
    const pad = half + maxRadius;
    const x0 = Math.max(-limit, cell(Math.min(a[0], b[0], c[0]) - pad));
    const x1 = Math.min(limit, cell(Math.max(a[0], b[0], c[0]) + pad));
    const z0 = Math.max(-limit, cell(Math.min(a[1], b[1], c[1]) - pad));
    const z1 = Math.min(limit, cell(Math.max(a[1], b[1], c[1]) + pad));
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const k = key(x, z);
        const entries = cells.get(k);
        if (entries) entries.push(surface);
        else cells.set(k, [surface]);
      }
    }
  };

  // Use the whole lines so a road just across the tile border still protects its edge.
  for (const { tags, points } of lines) {
    if (points.length < 2) continue;
    const underground = isTunnel(tags) || tags.location === 'underground';
    const style = tags.highway && !underground ? classifyLine(tags) : undefined;
    const pisteW = !underground ? pisteWidth(tags) : undefined;
    const cutline = tags.man_made === 'cutline';
    const clearing = cutline || pisteW !== undefined;
    if (!style && !clearing) continue;
    const margin = style?.path ? PATH_MARGIN_M : ROAD_MARGIN_M;
    const roadHalf = style ? style.width / 2 + (style.shoulder ?? 0) + margin : 0;
    const cutHalf = cutline ? Math.min(100, parseLength(tags.width) || CUTLINE_WIDTH_M) / 2 : 0;
    const clearHalf = Math.max(cutHalf, pisteW ? pisteW / 2 : 0);
    let a = enu(...points[0]);
    for (let i = 1; i < points.length; i++) {
      const b = enu(...points[i]);
      if (roadHalf) index({ a, b, half: roadHalf, margin });
      if (clearHalf) index({ a, b, half: clearHalf, clearing });
      a = b;
    }
  }

  // Use whole pitches so their edges stay clear of crowns across tile borders too.
  for (const { tags, rings } of areas) {
    const clearing = tags[CLIFF_TAG] === 'yes' || tags.man_made === 'clearcut' || tags.natural === 'glacier' || isPisteType(tags['piste:type']);
    if ((!clearing && tags.leisure !== 'pitch') || (rings[0]?.length ?? 0) < 3) continue;
    const { vertices, holes } = flatten(rings);
    const triangles = earcut(vertices, holes);
    const points = rings.flatMap((ring) => ring.map(([lon, lat]) => enu(lon, lat)));
    for (let i = 0; i < triangles.length; i += 3) {
      const a = points[triangles[i]], b = points[triangles[i + 1]], c = points[triangles[i + 2]];
      if (side(c[0], c[1], a, b) !== 0) index({ a, b, c, half: 0, clearing });
    }
  }

  if (cover) {
    const toEnu = (x: number, z: number) => {
      const { lon, lat } = gridLatLon(tile, x, z, cover.grid);
      return enu(lon, lat);
    };
    // Follow the drawn pavement too, including tapered widths and paved junction corners.
    for (const shape of cover.shapes) {
      if (shape.kind !== 'carriageway' && shape.kind !== 'shoulder' && shape.kind !== 'path') continue;
      const half = shape.kind === 'path' ? PATH_MARGIN_M : ROAD_MARGIN_M;
      const { tris } = shape;
      for (let i = 0; i < tris.length; i += 6) {
        const a = toEnu(tris[i], tris[i + 1]);
        const b = toEnu(tris[i + 2], tris[i + 3]);
        const c = toEnu(tris[i + 4], tris[i + 5]);
        if (side(c[0], c[1], a, b) !== 0) index({ a, b, c, half, margin: half });
      }
    }
  }

  return (x, z, mappedTree: boolean | 'hedge' = false) => {
    let room = maxRadius;
    const nearby = cells.get(key(cell(x), cell(z)));
    if (nearby) {
      for (const surface of nearby) {
        if (mappedTree && surface.clearing) continue;
        const d2 = distanceSq(x, z, surface);
        // A mapped hedge can grow right up to the shoulder or path edge.
        const half = mappedTree === 'hedge' ? surface.half - (surface.margin ?? 0) : surface.half;
        if (d2 <= half ** 2) return 0;
        if (d2 < (half + room) ** 2) room = Math.sqrt(d2) - half;
      }
    }
    return room;
  };
}
