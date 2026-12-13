import type { LonLat, OsmArea, OsmBuilding, OsmPoint } from './osm-types';

export const FUEL_SITE_TAG = 'sim:fuel_site';
const FUEL_REACH_M = 45;
const METRES_PER_DEGREE = 111320;

type PointInRing = (point: LonLat, ring: LonLat[]) => boolean;
type Tags = Record<string, string>;

export const isBuildingAmenityPoint = (tags: Tags): boolean =>
  tags.amenity === 'fuel' || tags.amenity === 'place_of_worship';

const contains = (at: LonLat, [outer, ...holes]: LonLat[][], inside: PointInRing): boolean =>
  !!outer && inside(at, outer) && !holes.some((hole) => inside(at, hole));

export function worshipTags(tags: Tags, rings: LonLat[][], points: ReadonlyArray<OsmPoint>, inside: PointInRing): Tags | undefined {
  if (tags.amenity && tags.amenity !== 'place_of_worship') return undefined;
  const point = points.find((p) => p.tags.amenity === 'place_of_worship' && contains(p.at, rings, inside));
  if (!point) return undefined;
  const result: Tags = { ...tags, amenity: 'place_of_worship' };
  for (const key of ['religion', 'denomination'] as const) {
    const value = point.tags[key];
    if (value && !result[key] && (!point.tags.religion || !tags.religion || point.tags.religion === tags.religion)) result[key] = value;
  }
  return result;
}

function footprintDistance(at: LonLat, building: OsmBuilding, inside: PointInRing): number {
  if (contains(at, building.rings, inside)) return 0;
  const outer = building.rings[0];
  const scale = METRES_PER_DEGREE * Math.cos(at[1] * Math.PI / 180);
  let distance = Infinity;
  for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
    const ax = (outer[j][0] - at[0]) * scale, ay = (outer[j][1] - at[1]) * METRES_PER_DEGREE;
    const dx = (outer[i][0] - outer[j][0]) * scale, dy = (outer[i][1] - outer[j][1]) * METRES_PER_DEGREE;
    const length2 = dx * dx + dy * dy;
    const t = length2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2)) : 0;
    distance = Math.min(distance, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return distance;
}

export function applyAmenityPoints(buildings: OsmBuilding[], areas: OsmArea[], points: ReadonlyArray<OsmPoint>, inside: PointInRing): void {
  const worship = points.filter((p) => p.tags.amenity === 'place_of_worship');
  const fuel = points.filter((p) => p.tags.amenity === 'fuel');
  const stations = areas.filter((a) => a.tags.amenity === 'fuel');
  if (!worship.length && !fuel.length && !stations.length) return;
  const outlines = buildings.filter((b) => b.rings[0]?.length && b.tags.building && (!b.tags['building:part'] || b.tags['building:part'] === 'no'));
  if (worship.length) for (const b of outlines) {
    if (b.tags.building === 'roof' || b.tags.building === 'carport') continue;
    const tags = worshipTags(b.tags, b.rings, worship, inside);
    if (tags) b.tags = tags;
  }
  for (const station of stations) for (const b of outlines) {
    if (b.tags.amenity && b.tags.amenity !== 'fuel') continue;
    if (b.rings[0].some((p) => contains(p, station.rings, inside))) b.tags = { ...b.tags, [FUEL_SITE_TAG]: 'yes' };
  }
  for (const { at } of fuel) {
    if (stations.some((a) => contains(at, a.rings, inside))) continue;
    let canopy: OsmBuilding | undefined, shop: OsmBuilding | undefined;
    let canopyDistance = FUEL_REACH_M, shopDistance = FUEL_REACH_M;
    for (const b of outlines) {
      const roof = b.tags.building === 'roof' || b.tags.building === 'carport';
      if (!roof && b.tags.amenity && b.tags.amenity !== 'fuel') continue;
      if (!roof && !['yes', 'commercial', 'retail', 'service', 'kiosk'].includes(b.tags.building) && b.tags.amenity !== 'fuel') continue;
      const distance = footprintDistance(at, b, inside);
      if (roof && distance < canopyDistance) {
        canopy = b;
        canopyDistance = distance;
      }
      if (!roof && distance < shopDistance) {
        shop = b;
        shopDistance = distance;
      }
    }
    if (canopy) canopy.tags = { ...canopy.tags, [FUEL_SITE_TAG]: 'yes' };
    if (shop && (canopy || shopDistance === 0)) shop.tags = { ...shop.tags, [FUEL_SITE_TAG]: 'yes' };
  }
}
