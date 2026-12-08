import { enuToLatLon, type LatLon } from './geodesy';
import { convexHull, projectOutline, signedOutlineDistance } from './level-outline';
import { outlineKey, type BuildingFoundation, type LonLat } from './osm-types';
import { DEM_MAX_Z, demHeights } from './terrain-source';
import type { Pad } from './aerodrome';

const EXTERIOR_OFFSET_M = 22;
const SAMPLE_SPACING_M = 18;
const MAX_SAMPLES = 192;
const MAX_RELIEF_M = 8;
const FOUNDATION_BLEND_M = 28;

function sampleExterior(origin: LatLon, ring: LonLat[]) {
  const lengths = ring.slice(1).map(([x, y], i) => Math.hypot(x - ring[i][0], y - ring[i][1]));
  const perimeter = lengths.reduce((sum, length) => sum + length, 0);
  const count = Math.min(MAX_SAMPLES, Math.ceil(perimeter / SAMPLE_SPACING_M));
  if (count < 8) return null;
  const samples: LonLat[] = [];
  let edge = 0, start = 0;
  for (let i = 0; i < count; i++) {
    const along = (i + 0.5) * perimeter / count;
    while (edge < lengths.length - 1 && along >= start + lengths[edge]) start += lengths[edge++];
    const length = lengths[edge];
    const [ax, ay] = ring[edge], [bx, by] = ring[edge + 1];
    const dx = (bx - ax) / length, dy = (by - ay) / length;
    const x = ax + (along - start) * dx, y = ay + (along - start) * dy;
    for (const side of [-1, 1]) {
      const e = x + side * EXTERIOR_OFFSET_M * dy, n = y - side * EXTERIOR_OFFSET_M * dx;
      if (signedOutlineDistance([ring], e, n) < EXTERIOR_OFFSET_M / 2) continue;
      const ll = enuToLatLon(origin, e, n, 0);
      samples.push([ll.lon, ll.lat]);
      break;
    }
  }
  const minimum = Math.max(8, Math.ceil(2 * count / 3));
  return samples.length >= minimum ? { samples, minimum } : null;
}

/** Fit a foundation to the terrain outside its walls, where the DEM is less likely to pick up its roof. */
export async function buildBuildingPad({ key, building }: { key: string; building: BuildingFoundation }): Promise<Pad | null> {
  const { rings } = building;
  if (!rings[0] || rings[0].length < 4) return null;
  const { origin, polygon } = projectOutline(rings);
  const outer = polygon.local[0];
  let exterior = sampleExterior(origin, outer);
  if (!exterior) {
    // The offset can land against the opposite wall of a recess. Sample beyond the hull
    // in that case and keep the original outline for the terrain constraints.
    const hull = convexHull(outer);
    if (hull.length < 3) return null;
    exterior = sampleExterior(origin, [...hull, hull[0]]);
    if (!exterior) return null;
  }
  const { samples, minimum } = exterior;
  const heights = (await demHeights(samples, DEM_MAX_Z)).filter(Number.isFinite).sort();
  const last = heights.length - 1;
  if (heights.length < minimum || heights[last] - heights[0] > MAX_RELIEF_M) return null;
  const h0 = Math.fround((heights[Math.floor(last / 2)] + heights[Math.ceil(last / 2)]) / 2);
  if (h0 < 0.5) return null;
  return {
    key, origin, hull: outer, ring: rings[0], h0, ge: 0, gn: 0, blend: FOUNDATION_BLEND_M,
    polygon, buildingOutlines: building.buildingOutlines ?? [outlineKey(rings[0])],
  };
}
