import type { Tile } from './geodesy';
import type { OsmTileData } from './osm-types';
import { buildRailCrossings } from './rail-crossings';
import { buildRailPlatforms } from './rail-platforms';
import { railSiteGeometry, visibleRailSite, type RailHeight } from './rail-site-geometry';
import { isRailCrossing, isRailPlatform, isRailStation } from './rail-sites-tags';
import { buildRailStations } from './rail-stations';
import type { HeightSampler } from './terrain-source';

export function buildRailSites(tile: Tile, data: OsmTileData, ground: HeightSampler, rail: RailHeight) {
  const crossings = data.points.filter(({ tags }) => isRailCrossing(tags) && visibleRailSite(tags));
  const stations = data.points.some(({ tags }) => isRailStation(tags) && visibleRailSite(tags)) ||
    data.areas.some(({ tags }) => isRailStation(tags) && visibleRailSite(tags));
  const platforms = data.areas.some(({ tags }) => isRailPlatform(tags) && visibleRailSite(tags)) ||
    data.lines.some(({ tags }) => isRailPlatform(tags) && visibleRailSite(tags)) ||
    data.points.some(({ tags }) => isRailPlatform(tags) && visibleRailSite(tags));
  if (!crossings.length && !stations && !platforms) return undefined;
  const scene = railSiteGeometry(tile, data.lines, ground, rail, !!crossings.length || stations);
  const platformMesh = buildRailPlatforms(scene, data);
  return {
    platforms: platformMesh.mesh,
    stations: buildRailStations(scene, data, platformMesh.platforms),
    crossings: buildRailCrossings(scene, crossings),
  };
}
