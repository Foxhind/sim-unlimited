import { colourOf, snowy } from '../engine/palette';
import { taggedMaterialRamp } from './building-mesher';
import { SolidMesh } from './crane-mesher';
import { enuToLatLon, latLonToEnu, tileBounds, tileCenter, type Tile } from './geodesy';
import { packMesh } from './mesh-buffers';
import { parseLength } from './osm-length';
import type { LonLat, OsmLine, OsmPoint } from './osm-types';
import { compassDirection } from './roof-shapes';
import type { HeightSampler } from './terrain-source';
import { classifyLine, isTunnel } from './way-styles';

type Tags = Record<string, string>;
type V3 = [number, number, number];

export const STREET_FIXTURE_FILTERS = [
  '["advertising"="billboard"]',
  '["amenity"="waste_disposal"]',
  '["amenity"="recycling"]["recycling_type"="container"]',
];

function streetFixtureKind(tags: Tags): 'billboard' | 'container' | undefined {
  if (tags.advertising === 'billboard') return 'billboard';
  if (tags.amenity === 'waste_disposal' || (tags.amenity === 'recycling' && tags.recycling_type === 'container')) return 'container';
}

export function isStreetFixture(tags: Tags): boolean {
  return streetFixtureKind(tags) !== undefined;
}

/** Place a mapped way at the centre of its outline and infer its bearing from the longest edge. */
export function streetFixtureOnWay(geometry: LonLat[], tags: Tags, useFootprint = false): OsmPoint {
  const [lon, lat] = geometry[0];
  const origin = { lon, lat };
  const points = geometry.map(([x, y]) => latLonToEnu(origin, y, x, 0));
  let east = 1, north = 0, longest = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i][0] - points[i - 1][0], dy = points[i][1] - points[i - 1][1];
    const length = Math.hypot(dx, dy);
    if (length <= longest) continue;
    longest = length;
    east = dx / length;
    north = dy / length;
  }
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const [x, y] of points) {
    const u = x * east + y * north, v = -x * north + y * east;
    minU = Math.min(minU, u); maxU = Math.max(maxU, u);
    minV = Math.min(minV, v); maxV = Math.max(maxV, v);
  }
  const u = (minU + maxU) / 2, v = (minV + maxV) / 2;
  const centre = enuToLatLon(origin, u * east - v * north, u * north + v * east, 0);
  const direction = (Math.round(Math.atan2(-north, east) * 180 / Math.PI) + 360) % 360;
  const mapped: Tags = { ...tags, direction: compassDirection(tags.direction) ? tags.direction : String(direction) };
  if ((tags.advertising === 'billboard' || useFootprint) && !dimension(tags.width) && longest > 0.25) mapped.width = (maxU - minU).toFixed(2);
  if (useFootprint && !dimension(tags.length) && maxV - minV > 0.25) mapped.length = (maxV - minV).toFixed(2);
  return { at: [centre.lon, centre.lat], tags: mapped };
}

function dimension(value: string | undefined): number | undefined {
  const length = parseLength(value);
  return length && Number.isFinite(length) ? length : undefined;
}

export function fixtureFrame(at: V3, [nx, nz]: [number, number] = [0, -1]) {
  const [x, y, z] = at;
  return {
    at: (side: number, h: number, depth: number): V3 => [x - side * nz + depth * nx, y + h, z + side * nx + depth * nz],
    normal: [nx, 0, nz] as V3,
    block: (mesh: SolidMesh, side: number, depth: number, width: number, thickness: number, bottom: number, top: number, ramp: number) =>
      mesh.block(x - side * nz + depth * nx, z + side * nx + depth * nz, -nz, nx, width, thickness, y + bottom, y + top, ramp),
  };
}
type FixtureFrame = ReturnType<typeof fixtureFrame>;

const STEEL = colourOf([100, 109, 114]);
const DARK = colourOf([43, 47, 47]);
const POSTERS = [
  [[228, 219, 187], [47, 113, 118], [213, 139, 68]],
  [[222, 225, 208], [59, 91, 137], [178, 100, 92]],
  [[224, 211, 192], [116, 70, 96], [136, 143, 87]],
].map((colours) => colours.map(([r, g, b]) => colourOf([r, g, b])));

function billboard(mesh: SolidMesh, frame: FixtureFrame, tags: Tags, variant: number): void {
  const size = tags.size?.split(/\s*[*x×]\s*/i) ?? [];
  const width = dimension(size[0]) ?? dimension(tags.width) ?? 6;
  const minHeight = parseLength(tags.min_height);
  const height = dimension(tags.height);
  const panel = Math.min(dimension(size[1]) ?? 3, Math.max(0.1, (height ?? Infinity) - (minHeight ?? 0)));
  const bottom = minHeight ?? (height !== undefined ? height - panel : tags.support === 'ground' ? 0.12 : 2.6);
  const top = bottom + panel;
  const rim = Math.min(0.08, width * 0.06, panel * 0.06);
  const depth = 0.12;
  frame.block(mesh, 0, 0, width, depth * 2, bottom, top, STEEL);
  if (tags.support !== 'wall' && bottom > 0) {
    const post = Math.min(width * 0.1, 0.3);
    const offsets = width < 4 || tags.support === 'pole' ? [0] : [-width * 0.28, width * 0.28];
    for (const side of offsets) frame.block(mesh, side, 0, post, post, -0.2, bottom + rim, STEEL);
  }
  const [background, graphic, accent] = POSTERS[variant];
  const sides = tags.sides === '1' || tags.support === 'wall' && tags.sides !== '2' ? [1] : [1, -1];
  for (const side of sides) {
    const normal: V3 = [side * frame.normal[0], 0, side * frame.normal[2]];
    const p = (u: number, v: number, offset = 0) => frame.at(
      side * (u - 0.5) * (width - 2 * rim), bottom + rim + v * (panel - 2 * rim), side * (depth + 0.002 + offset),
    );
    mesh.face([p(0, 0), p(1, 0), p(1, 1), p(0, 1)], normal, background);
    mesh.face([p(0.46, 0, 0.002), p(1, 0, 0.002), p(1, 1, 0.002), p(0.75, 1, 0.002)], normal, graphic);
    mesh.face([p(0.40, 0, 0.004), p(0.46, 0, 0.004), p(0.76, 1, 0.004), p(0.70, 1, 0.004)], normal, accent);
    mesh.face([p(0.09, 0.53, 0.002), p(0.41, 0.53, 0.002), p(0.41, 0.66, 0.002), p(0.09, 0.66, 0.002)], normal, graphic);
    mesh.face([p(0.09, 0.39, 0.002), p(0.32, 0.39, 0.002), p(0.32, 0.46, 0.002), p(0.09, 0.46, 0.002)], normal, accent);
  }
}

function wasteContainer(mesh: SolidMesh, frame: FixtureFrame, tags: Tags): void {
  const underground = tags.location === 'underground';
  const recycling = tags.amenity === 'recycling';
  const width = dimension(tags.width) ?? (underground ? 0.65 : 1.4);
  const depth = dimension(tags.length) ?? (underground ? 0.62 : 0.85);
  const height = dimension(tags.height) ?? (underground ? 1 : 1.18);
  const body = taggedMaterialRamp(tags, ['colour', 'color'], undefined, 0.5) ??
    colourOf(recycling ? [57, 106, 139] : [75, 108, 83]);
  if (underground) {
    frame.block(mesh, 0, 0, width, depth, -0.06, height, snowy(body));
    frame.block(mesh, 0, depth / 2, width * 0.62, 0.04, height * 0.69, height * 0.85, DARK);
    return;
  }
  const lid = height * 0.85;
  const ring = (w: number, d: number, y: number) => [
    frame.at(-w / 2, y, d / 2), frame.at(w / 2, y, d / 2),
    frame.at(w / 2, y, -d / 2), frame.at(-w / 2, y, -d / 2),
  ];
  const low = ring(width * 0.78, depth * 0.76, height * 0.17);
  const high = ring(width, depth, lid);
  const cover = ring(width * 1.04, depth * 1.07, lid);
  const top = ring(width * 0.96, depth * 0.93, height);
  const [nx, , nz] = frame.normal;
  const normals: V3[] = [[nx, 0, nz], [-nz, 0, nx], [-nx, 0, -nz], [nz, 0, -nx]];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    mesh.face([low[i], low[j], high[j], high[i]], normals[i], body);
    mesh.face([cover[i], cover[j], top[j], top[i]], normals[i], DARK);
  }
  mesh.face(low, [0, -1, 0], body);
  mesh.face(top, [0, 1, 0], snowy(DARK));
  for (const x of [-0.32, 0.32]) for (const z of [-0.28, 0.28]) {
    frame.block(mesh, width * x, depth * z, width * 0.10, depth * 0.16, 0, height * 0.20, DARK);
  }
  if (recycling) frame.block(mesh, 0, depth * 0.53, width * 0.55, depth * 0.08, lid, height * 0.93, STEEL);
}

const BILLBOARD_ROAD_REACH_M = 60;

function isVehicleHighway(tags: Tags): boolean {
  if (!tags.highway || tags.highway === 'pedestrian' || isTunnel(tags) || tags.location === 'underground' || Number(tags.layer) < 0) return false;
  const style = classifyLine(tags);
  return !!style && !style.path && !style.rail;
}

export function buildStreetFixtures(tile: Tile, points: ReadonlyArray<OsmPoint>, heightAt: HeightSampler, lines: ReadonlyArray<OsmLine> = []) {
  const signs = new SolidMesh(), containers = new SolidMesh();
  const center = tileCenter(tile), bounds = tileBounds(tile);
  let vehicleRoads: { points: [number, number][]; sign: number }[] | undefined;
  const highwayDirection = (x: number, z: number): [number, number] | undefined => {
    if (!lines.length) return undefined;
    vehicleRoads ??= lines.flatMap(({ tags, points: pts }) => {
      if (pts.length < 2 || !isVehicleHighway(tags)) return [];
      const sign = tags.oneway === '-1' ? 1 : -1;
      return [{ points: pts.map(([lon, lat]): [number, number] => {
        const [e, n] = latLonToEnu(center, lat, lon, 0);
        return [e, -n];
      }), sign }];
    });
    let best = BILLBOARD_ROAD_REACH_M;
    let facing: [number, number] | undefined;
    for (const road of vehicleRoads) {
      for (let i = 1; i < road.points.length; i++) {
        const [ax, az] = road.points[i - 1], [bx, bz] = road.points[i];
        if (x < Math.min(ax, bx) - best || x > Math.max(ax, bx) + best ||
            z < Math.min(az, bz) - best || z > Math.max(az, bz) + best) continue;
        const dx = bx - ax, dz = bz - az, length = Math.hypot(dx, dz);
        if (length < 0.1) continue;
        const t = Math.max(0, Math.min(length, ((x - ax) * dx + (z - az) * dz) / length));
        const d = Math.hypot(x - (ax + t * dx / length), z - (az + t * dz / length));
        if (d >= best) continue;
        best = d;
        facing = [road.sign * dx / length, road.sign * dz / length];
      }
    }
    return facing;
  };
  for (const { at: [lon, lat], tags } of points) {
    const kind = streetFixtureKind(tags);
    if (!kind || tags.indoor === 'yes' || tags.location === 'indoor') continue;
    if (tags.building && tags.building !== 'no' || tags['building:part'] && tags['building:part'] !== 'no') continue;
    if ((Number(tags.layer) < 0 || tags.location === 'underground') && !(kind === 'container' && tags.location === 'underground')) continue;
    if (lon < bounds.west || lon >= bounds.east || lat <= bounds.south || lat > bounds.north) continue;
    const y = heightAt(lon, lat);
    if (!Number.isFinite(y)) continue;
    const [x, north] = latLonToEnu(center, lat, lon, 0);
    const z = -north;
    const direction = compassDirection(tags.direction) ?? (kind === 'billboard' ? highwayDirection(x, z) : undefined);
    const frame = fixtureFrame([x, y, z], direction);
    if (kind === 'billboard') billboard(signs, frame, tags, Math.abs(Math.round(lon * 1e5) + Math.round(lat * 1e5)) % POSTERS.length);
    else wasteContainer(containers, frame, tags);
  }
  return { billboards: packMesh(signs), containers: packMesh(containers) };
}
