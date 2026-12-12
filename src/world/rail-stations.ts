import { colour, snowy } from '../engine/palette';
import { buildingAnchor } from './clip';
import { SolidMesh } from './crane-mesher';
import { signedOutlineDistance } from './level-outline';
import { packMesh } from './mesh-buffers';
import type { OsmPoint, OsmTileData } from './osm-types';
import { above, across, delta, dot, shift, visibleRailSite, type RailSiteGeometry } from './rail-site-geometry';
import { isRailStation } from './rail-sites-tags';
import type { P2 } from './ribbon-shapes';
import { fixtureFrame } from './street-fixtures';

const STUCCO = colour(204, 184, 150);
const BRICK = colour(122, 85, 70);
const ROOF = snowy(colour(90, 66, 59));
const SILL = colour(215, 208, 185);
const GLASS = colour(77, 111, 122);
const STEEL = colour(69, 79, 81);
const WOOD = colour(132, 101, 68);

function stationHouse(mesh: SolidMesh, frame: ReturnType<typeof fixtureFrame>): void {
  const block = (u: number, v: number, w: number, d: number, bottom: number, top: number, ramp: number) =>
    frame.block(mesh, u, v, w, d, bottom, top, ramp);
  block(0, 0, 14, 6, -0.65, 0.48, BRICK);
  block(0, 0, 14, 6, 0.48, 3.7, STUCCO);
  for (const side of [-1, 1]) {
    for (const u of [-5.1, -2.75, 2.75, 5.1]) {
      block(u, side * 3, 1.45, 0.11, 1.12, 2.64, SILL);
      block(u, side * 3.06, 1.19, 0.06, 1.29, 2.5, GLASS);
    }
    block(0, side * 3.04, 1.65, 0.17, 0.25, 2.55, STEEL);
    block(0, side * 3.3, 2.1, 0.7, -0.2, 0.28, SILL);
    mesh.face([frame.at(side * 7, 3.69, -3), frame.at(side * 7, 4.95, 0),
      frame.at(side * 7, 3.69, 3)], [-side * frame.normal[2], 0, side * frame.normal[0]], STUCCO);
    mesh.face([frame.at(-7.35, 4.98, 0), frame.at(7.35, 4.98, 0),
      frame.at(7.35, 3.62, side * 3.35), frame.at(-7.35, 3.62, side * 3.35)], [0, 1, 0], ROOF);
  }
  block(0, 3.68, 6.5, 1.64, 2.93, 3.07, ROOF);
  for (const side of [-1, 1]) block(side * 3, 4.26, 0.13, 0.13, -0.45, 3, STEEL);
}

function haltShelter(mesh: SolidMesh, frame: ReturnType<typeof fixtureFrame>): void {
  frame.block(mesh, 0, 0, 5.4, 2.6, 2.27, 2.44, snowy(STEEL));
  frame.block(mesh, 0, -1.1, 5.1, 0.1, 0.26, 2.27, GLASS);
  frame.block(mesh, 0, -0.76, 3.65, 0.48, 0.4, 0.5, WOOD);
  for (const u of [-2.45, 2.45]) {
    for (const v of [-1.1, 1.05]) frame.block(mesh, u, v, 0.11, 0.11, -0.45, 2.28, STEEL);
    frame.block(mesh, Math.sign(u) * 1.45, -0.76, 0.12, 0.35, -0.15, 0.41, STEEL);
  }
}

export function buildRailStations(scene: RailSiteGeometry, data: OsmTileData, platforms: readonly { rings: P2[][] }[]) {
  const mesh = new SolidMesh();
  const visible = (tags: OsmPoint['tags']) => isRailStation(tags) && visibleRailSite(tags) &&
    !['freight', 'yard', 'subway', 'disused'].includes(tags.station);
  const sites = data.points.filter(({ tags }) => visible(tags));
  for (const { tags, rings } of data.areas) {
    if (!visible(tags) || !rings[0]?.length) continue;
    const outline = rings.map((ring) => ring.map(scene.project));
    if (sites.some(({ at, tags: point }) => (tags.name && tags.name === point.name) ||
      signedOutlineDistance(outline, ...scene.project(at)) <= 5)) continue;
    sites.push({ at: buildingAnchor(rings[0]), tags });
  }
  if (!sites.length) return packMesh(mesh);
  const buildings = data.buildings.map(({ tags, rings }) => ({
    tags, outline: rings.map((ring) => ring.map(scene.project)),
  }));
  const accepted: P2[] = [];
  for (const { at, tags } of sites) {
    const origin = scene.project(at);
    if (accepted.some((p) => Math.hypot(...delta(p, origin)) < 16)) continue;
    const halt = tags.railway === 'halt' || tags.tram === 'yes';
    if (halt && tags.shelter === 'no') continue;
    const mappedNearby = buildings.some(({ tags, outline }) => {
      const radius = tags.building === 'train_station' || isRailStation(tags) ? 100
        : tags.building === 'roof' || tags.amenity === 'shelter' ? (halt ? 30 : 12) : 4;
      return signedOutlineDistance(outline, ...origin) < radius;
    });
    if (mappedNearby || (halt && platforms.some(({ rings }) => signedOutlineDistance(rings, ...origin) < 20) &&
      tags.shelter !== 'yes')) continue;
    const track = scene.nearest(origin, 80, (s) => s.layer === 0 && !s.raised && s.line.tags.railway !== 'subway');
    if (!track) continue;
    const { dir } = track.seg, normal = across(dir);
    const side = dot(delta(origin, track.p), normal) < 0 ? -1 : 1;
    const radius = halt ? 2.9 : 8.3;
    for (const offset of [0, 6, 12, 20, -6, -12, -20]) {
      const minimum = halt ? 4 : 8;
      const p = shift(track.p, normal, (Math.max(minimum, Math.abs(dot(delta(origin, track.p), normal))) + offset) * side);
      if (buildings.some(({ outline }) => signedOutlineDistance(outline, ...p) < radius) ||
        platforms.some(({ rings }) => signedOutlineDistance(rings, ...p) < radius)) continue;
      const probes = [-1, 0, 1].map((i) => shift(p, dir, i * (halt ? 2.5 : 7)));
      if (probes.some((q) => {
        const road = scene.nearest(q, 18, (s) => s.layer === 0 && !s.path && !s.raised, false);
        return !!scene.nearest(q, halt ? 3 : 5, (s) => s.layer === 0) ||
          (!!road && road.distance < road.seg.half + (halt ? 1.5 : 3.25));
      })) continue;
      accepted.push(origin);
      if (scene.owns(at)) {
        const base = Math.min(...probes.map(scene.groundAt));
        if (!Number.isFinite(base)) break;
        const frame = fixtureFrame(above(p, base), [-normal[0] * side, -normal[1] * side]);
        if (halt) haltShelter(mesh, frame);
        else stationHouse(mesh, frame);
      }
      break;
    }
  }
  return packMesh(mesh);
}
