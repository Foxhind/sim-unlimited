import { parseLength } from './building-mesher';
import { enuToLatLon } from './geodesy';
import { projectOutline, signedOutlineDistance } from './level-outline';
import { DEM_MAX_Z, demHeights } from './terrain-source';
import type { Pad } from './aerodrome';
import type { LonLat, OsmArea } from './osm-types';

const WATER_BLEND_M = 35;
const SAMPLE_INSET_M = 12;
const SAMPLE_COUNT = 144;
const MAX_ELE_DELTA_M = 20;

export async function buildWaterPad({ key, area }: { key: string; area: OsmArea }): Promise<Pad | null> {
  const { rings, tags } = area;
  if (!rings[0] || rings[0].length < 4) return null;
  const { origin, polygon } = projectOutline(rings);
  const { local } = polygon;
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const [x, y] of local[0]) {
    west = Math.min(west, x); east = Math.max(east, x);
    south = Math.min(south, y); north = Math.max(north, y);
  }
  const step = Math.max(SAMPLE_INSET_M, Math.sqrt((east - west) * (north - south) / SAMPLE_COUNT));
  const samples: LonLat[] = [];
  const columns = Math.max(1, Math.ceil((east - west) / step));
  const rows = Math.max(1, Math.ceil((north - south) / step));
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const x = west + (col + 0.5) / columns * (east - west);
      const y = south + (row + 0.5) / rows * (north - south);
      if (signedOutlineDistance(local, x, y) > -SAMPLE_INSET_M) continue;
      const p = enuToLatLon(origin, x, y, 0);
      samples.push([p.lon, p.lat]);
    }
  }
  // At least one interior DEM sample is needed even when the polygon supplies an elevation.
  if (!samples.length) return null;
  const heights = (await demHeights(samples, DEM_MAX_Z)).filter(Number.isFinite).sort();
  if (heights.length < Math.ceil(samples.length / 2)) return null;
  const median = (heights[Math.floor((heights.length - 1) / 2)] + heights[Math.floor(heights.length / 2)]) / 2;
  const ele = parseLength(tags.ele);
  const h0 = Math.fround(ele !== undefined && Math.abs(ele - median) <= MAX_ELE_DELTA_M ? ele : median);
  // The terrain's sea classification reserves elevations below half a metre.
  if (h0 < 0.5) return null;
  return { key, origin, hull: local[0], ring: rings[0], h0, ge: 0, gn: 0, blend: WATER_BLEND_M, polygon, water: true };
}
