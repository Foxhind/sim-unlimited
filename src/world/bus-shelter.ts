import { colourOf, snowy } from '../engine/palette';
import { taggedMaterialRamp } from './building-mesher';
import { SolidMesh } from './crane-mesher';
import { enuToLatLon, latLonToEnu, tileBounds, tileCenter, type Tile } from './geodesy';
import { signedOutlineDistance } from './level-outline';
import { packMesh } from './mesh-buffers';
import { parseLength } from './osm-length';
import { isRailPlatform } from './rail-sites-tags';
import type { LonLat, OsmTileData } from './osm-types';
import { compassDirection } from './roof-shapes';
import { fixtureFrame } from './street-fixtures';
import type { HeightSampler } from './terrain-source';
import { classifyLine, isTunnel, roadLayer } from './way-styles';

type XZ = [number, number];
type Tags = Record<string, string>;

export const BUS_SHELTER_FILTERS = [
  '["amenity"="shelter"]["shelter_type"="public_transport"]',
  '["highway"="bus_stop"]["shelter"="yes"]',
  '["public_transport"="platform"]["bus"="yes"]["shelter"="yes"]',
  '["highway"="platform"]["bus"="yes"]["shelter"="yes"]',
];

export const isTransitShelter = (tags: Tags): boolean => tags.amenity === 'shelter' && tags.shelter_type === 'public_transport';

export function isBusShelter(tags: Tags): boolean {
  return isTransitShelter(tags) || (tags.shelter === 'yes' && tags.public_transport !== 'stop_position' && tags.bus !== 'no' &&
    (tags.highway === 'bus_stop' || (tags.bus === 'yes' && (tags.public_transport === 'platform' || tags.highway === 'platform'))));
}

const FRAME = colourOf([71, 80, 83]);
const BACK = colourOf([144, 162, 164]);
const STRIP = colourOf([71, 111, 126]);
const BENCH = colourOf([131, 102, 72]);
const SEARCH_M = 28;
const ROOF_HEIGHT_M = 2.45;

function shelterModel(mesh: SolidMesh, frame: ReturnType<typeof fixtureFrame>, tags: Tags, width: number, depth: number): void {
  const height = Math.max(1.9, parseLength(tags.height) || ROOF_HEIGHT_M);
  const eave = height - 0.13;
  const roof = taggedMaterialRamp(tags, ['roof:colour', 'roof:color', 'colour', 'color'], tags['roof:material'], 0.5) ?? STRIP;
  const block = (side: number, offset: number, w: number, d: number, bottom: number, top: number, ramp: number) =>
    frame.block(mesh, side, offset, w, d, bottom, top, ramp);
  block(0, 0, width + 0.16, depth + 0.18, eave, height, snowy(roof));
  const back = -depth / 2 + 0.06;
  block(0, back, width, 0.06, 0.18, eave, BACK);
  block(0, back + 0.04, width, 0.03, 0.88, 1.03, STRIP);
  for (const side of [-1, 1]) {
    const x = side * (width / 2 - 0.045);
    block(x, back, 0.09, 0.09, -0.12, eave, FRAME);
    block(x, depth / 2 - 0.06, 0.09, 0.09, -0.12, eave, FRAME);
    block(x, -depth * 0.23, 0.05, depth * 0.47, 0.24, eave, BACK);
    if (tags.bench !== 'no') block(x * 0.56, back + 0.25, 0.08, 0.13, -0.04, 0.43, FRAME);
  }
  if (tags.bench !== 'no') block(0, back + 0.25, width * 0.65, Math.min(0.42, depth * 0.37), 0.43, 0.50, BENCH);
}

export function buildBusShelters(tile: Tile, data: Pick<OsmTileData, 'points' | 'lines' | 'buildings'>, heightAt: HeightSampler) {
  const mesh = new SolidMesh();
  const sites = data.points.filter(({ tags }) => isBusShelter(tags) && !isRailPlatform(tags) && tags.indoor !== 'yes' &&
    !['indoor', 'underground'].includes(tags.location) && !(Number(tags.layer) < 0));
  if (!sites.length) return packMesh(mesh);
  const centre = tileCenter(tile), bounds = tileBounds(tile);
  const project = ([lon, lat]: LonLat): XZ => {
    const [x, n] = latLonToEnu(centre, lat, lon, 0);
    return [x, -n];
  };
  const roads = data.lines.flatMap(({ tags, points }) => {
    if (!tags.highway || roadLayer(tags) !== 0 || isTunnel(tags)) return [];
    const style = classifyLine(tags);
    if (!style || style.path || style.rail) return [];
    return [{ points: points.map(project), half: style.width / 2 }];
  });
  const footprints = data.buildings.flatMap(({ tags, rings }) => {
    const tagged = isBusShelter(tags);
    if (!tagged && tags.building !== 'roof') return [];
    const outline = rings.map((ring) => ring.map(project));
    if (!tagged && outline[0]?.some(([x, z]) => Math.hypot(x - outline[0][0][0], z - outline[0][0][1]) > 12)) return [];
    return [{ outline, radius: tagged ? 12 : 4 }];
  });
  const placements = sites.map(({ at, tags }) => {
    const explicit = isTransitShelter(tags);
    const [x, z] = project(at);
    let facing = compassDirection(tags.direction);
    let position: XZ = [x, z], nearest = SEARCH_M;
    const width = Math.max(1.6, Math.min(18, (explicit && parseLength(tags.width)) || 4));
    const depth = Math.max(0.9, Math.min(6, (explicit && parseLength(tags.length)) || 1.65));
    for (const road of roads) for (let i = 1; i < road.points.length; i++) {
      const [ax, az] = road.points[i - 1], [bx, bz] = road.points[i];
      if (x < Math.min(ax, bx) - nearest || x > Math.max(ax, bx) + nearest ||
          z < Math.min(az, bz) - nearest || z > Math.max(az, bz) + nearest) continue;
      const dx = bx - ax, dz = bz - az, length = Math.hypot(dx, dz);
      if (length < 0.1) continue;
      const t = Math.max(0, Math.min(length, ((x - ax) * dx + (z - az) * dz) / length));
      const rx = x - (ax + t * dx / length), rz = z - (az + t * dz / length);
      const d = Math.hypot(rx, rz);
      if (d >= nearest) continue;
      nearest = d;
      let nx = -dz / length, nz = dx / length;
      const side = rx * nx + rz * nz;
      if (side < 0) { nx = -nx; nz = -nz; }
      facing = [-nx, -nz];
      const shift = explicit ? 0 : Math.max(0, road.half + depth / 2 + 0.15 - Math.abs(side));
      position = [x + nx * shift, z + nz * shift];
    }
    const priority = explicit ? 0 : tags.highway === 'bus_stop' ? 1 : 2;
    return { at, tags, position, facing, width, depth, priority };
  });
  placements.sort((a, b) => a.priority - b.priority || b.width - a.width || a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  const accepted: typeof placements = [];
  for (const site of placements) {
    const { at: [lon, lat], tags, position: [x, z], facing, width, depth, priority } = site;
    if (footprints.some(({ outline, radius }) => signedOutlineDistance(outline, x, z) <= radius)) continue;
    if (accepted.some((other) => {
      const distance = Math.hypot(other.position[0] - x, other.position[1] - z);
      if (distance <= 1) return true;
      if (!priority || distance > (other.priority === 0 ? 12 : 6)) return false;
      return !facing || !other.facing || facing[0] * other.facing[0] + facing[1] * other.facing[1] > 0;
    })) continue;
    accepted.push(site);
    // Use the unshifted OSM site for ownership so neighbouring tiles cannot both emit the shelter.
    if (lon < bounds.west || lon >= bounds.east || lat <= bounds.south || lat > bounds.north) continue;
    const ll = enuToLatLon(centre, x, -z, 0);
    const y = heightAt(ll.lon, ll.lat);
    if (Number.isFinite(y)) shelterModel(mesh, fixtureFrame([x, y, z], facing), tags, width, depth);
  }
  return packMesh(mesh);
}
