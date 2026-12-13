import { colourOf, snowy } from '../engine/palette';
import { roadsNear, type XZ } from './barrier-fences';
import { isSurfaceBarrier, isTollBooth } from './barrier-tags';
import { SolidMesh } from './crane-mesher';
import { enuToLatLon, latLonToEnu, tileBounds, tileCenter, type Tile } from './geodesy';
import { signedOutlineDistance } from './level-outline';
import { packMesh } from './mesh-buffers';
import type { LonLat, OsmTileData } from './osm-types';
import { isCarriageway } from './road-net';
import { compassDirection } from './roof-shapes';
import { fixtureFrame } from './street-fixtures';
import type { HeightSampler } from './terrain-source';
import type { DeckHeightSampler } from './wall-mesher';
import { isOnewayRoad, roadLayer } from './way-styles';

const COVER = snowy(colourOf([176, 184, 187]));
const STEEL = colourOf([94, 107, 117]);
const FASCIA = colourOf([78, 108, 135]);
const CABIN = colourOf([193, 198, 194]);
const GLASS = colourOf([62, 88, 98]);
const PANEL = colourOf([49, 56, 57]);
const AMBER = colourOf([223, 163, 62]);
const MAX_LANES = 12;
const LANE_M = 3.35;
const ROOF_CLEAR_M = 5.15;
const CABIN_WIDTH_M = 1.35;
const CABIN_DEPTH_M = 2.6;

interface Site {
  at: LonLat;
  p: XZ;
  forward: XZ;
  width: number;
  lanes: number;
  oneway: boolean;
  leftTraffic: boolean;
  layer: number;
  covered: boolean;
}

const dot = (a: XZ, b: XZ): number => a[0] * b[0] + a[1] * b[1];
const diff = (a: XZ, b: XZ): XZ => [a[0] - b[0], a[1] - b[1]];
const right = ([x, z]: XZ): XZ => [-z, x];
const offset = (p: XZ, axis: XZ, d: number): XZ => [p[0] + axis[0] * d, p[1] + axis[1] * d];

function samePlaza(a: Site, b: Site): boolean {
  if (a.layer !== b.layer || Math.abs(dot(a.forward, b.forward)) < 0.94) return false;
  const d = diff(b.p, a.p);
  return Math.abs(dot(d, a.forward)) <= 9 && Math.abs(dot(d, right(a.forward))) <= (a.width + b.width) / 2 + 8;
}

function drawCabin(mesh: SolidMesh, p: XZ, y: number, forward: XZ, width: number): void {
  const frame = fixtureFrame([p[0], y, p[1]], forward);
  const block = (u: number, v: number, w: number, d: number, bottom: number, top: number, ramp: number) =>
    frame.block(mesh, u, v, w, d, bottom, top, ramp);
  block(0, 0, width + 0.16, CABIN_DEPTH_M + 0.18, -0.20, 0.13, STEEL);
  block(0, 0, width, CABIN_DEPTH_M, 0.13, 2.34, CABIN);
  for (const side of [-1, 1]) {
    block(side * width / 2, 0.13, 0.055, 1.76, 1.07, 2.10, GLASS);
    block(0, side * CABIN_DEPTH_M / 2, width * 0.72, 0.055, 1.07, 2.10, GLASS);
    block(side * width / 2, 0.13, 0.075, 0.08, 1.07, 2.10, STEEL);
  }
  block(0, 0, width + 0.24, CABIN_DEPTH_M + 0.32, 2.34, 2.52, COVER);
  block(0, CABIN_DEPTH_M / 2 + 0.145, width + 0.24, 0.045, 2.34, 2.50, FASCIA);
}

export function buildTollBooths(tile: Tile, data: Pick<OsmTileData, 'points' | 'lines' | 'buildings'>,
  sampleHeight: HeightSampler, deckHeight?: DeckHeightSampler) {
  const mesh = new SolidMesh();
  const points = data.points.filter(({ tags }) => isTollBooth(tags) && isSurfaceBarrier(tags) && tags.indoor !== 'yes');
  if (!points.length) return packMesh(mesh);

  const centre = tileCenter(tile), bounds = tileBounds(tile);
  const owns = ([lon, lat]: LonLat): boolean => lon >= bounds.west && lon < bounds.east && lat > bounds.south && lat <= bounds.north;
  const project = ([lon, lat]: LonLat): XZ => {
    const [e, n] = latLonToEnu(centre, lat, lon, 0);
    return [e, -n];
  };
  const heightAt = ([x, z]: XZ, layer: number): number => {
    const { lon, lat } = enuToLatLon(centre, x, -z, 0);
    const terrain = Math.max(0, sampleHeight(lon, lat));
    return (layer > 0 ? deckHeight?.(x, z, layer, terrain) : undefined) ?? terrain;
  };
  const roadAt = roadsNear(data.lines.filter(({ tags }) => isCarriageway(tags)), project, bounds);
  const sites: Site[] = [];
  for (const { at, tags } of points) {
    if (sites.some((site) => site.at[0] === at[0] && site.at[1] === at[1])) continue;
    const p = project(at);
    const layer = tags.layer !== undefined || tags.bridge !== undefined ? roadLayer(tags) : undefined;
    const road = roadAt(p, layer);
    const lanesTag = Number(tags.lanes ?? road?.tags.lanes);
    const lanes = Number.isInteger(lanesTag) && lanesTag >= 1 ? Math.min(MAX_LANES, lanesTag) : 1;
    const sense = road?.tags.oneway === '-1' ? -1 : 1;
    const forward: XZ = road ? [road.dx * sense, road.dz * sense] : compassDirection(tags.direction) ?? [0, -1];
    sites.push({ at, p, forward, lanes, width: Math.max(2.6, road?.width ?? lanes * LANE_M),
      oneway: !road || isOnewayRoad(road.tags), leftTraffic: (tags.driving_side ?? road?.tags.driving_side) === 'left',
      layer: layer ?? road?.layer ?? 0, covered: tags.covered === 'yes' || road?.tags.covered === 'yes' });
  }

  const footprints = data.buildings.filter(({ rings, tags }) => rings[0]?.length && tags.location !== 'underground')
    .map(({ rings, tags }) => ({ outline: rings.map((r) => r.map(project)), roof: tags.building === 'roof' || tags['building:part'] === 'roof',
      tollBooth: tags.building === 'toll_booth' }));
  const pending = new Set(sites.sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]));
  for (const first of pending) {
    pending.delete(first);
    const plaza = [first];
    for (const site of plaza) for (const candidate of pending) {
      if (!samePlaza(site, candidate)) continue;
      plaza.push(candidate);
      pending.delete(candidate);
    }
    if (!plaza.some(({ at }) => owns(at))) continue;
    drawPlaza(first, plaza);
  }

  function drawPlaza(first: Site, plaza: Site[]): void {
    const side = right(first.forward);
    const laneCentres: XZ[] = [];
    const booths: { site: Site; p: XZ; width: number }[] = [];
    for (const site of plaza) {
      const across = right(site.forward), laneM = site.width / site.lanes;
      const handed = site.leftTraffic ? -1 : 1;
      for (let i = 0; i < site.lanes; i++) {
        const lateral = -site.width / 2 + (i + 0.5) * laneM;
        const lane = offset(site.p, across, lateral);
        laneCentres.push(lane);
        const sense = site.oneway || lateral * handed >= 0 ? handed : -handed;
        const width = Math.min(CABIN_WIDTH_M, laneM * 0.35);
        const outerLane = i === (sense > 0 ? site.lanes - 1 : 0);
        const extra = outerLane ? width / 2 + 0.08 : 0;
        const p = offset(lane, across, sense * (laneM / 2 + extra));
        booths.push({ site, p, width });
      }
    }
    const placed: XZ[] = [];
    for (const { site, p, width } of booths) {
      // Adjacent routing nodes may describe the same island. Keep every traffic centreline clear.
      if (placed.some((q) => Math.hypot(...diff(q, p)) < width + 0.18)) continue;
      if (laneCentres.some((q) => Math.abs(dot(diff(q, p), site.forward)) < 3 &&
          Math.abs(dot(diff(q, p), right(site.forward))) < width / 2 + 0.85)) continue;
      if (footprints.some(({ outline, roof, tollBooth }) => !roof &&
          signedOutlineDistance(outline, ...p) < (tollBooth ? 1.15 : 0.65))) continue;
      placed.push(p);
      if (owns(site.at)) drawCabin(mesh, p, heightAt(p, site.layer), site.forward, width);
    }
    if (!owns(first.at) || plaza.some((site) => footprints.some(({ outline, roof }) =>
      (roof || site.covered) && signedOutlineDistance(outline, ...site.p) < 0.75))) return;

    const left = Math.min(...plaza.map((s) => dot(diff(s.p, first.p), side) - s.width / 2));
    const rightEdge = Math.max(...plaza.map((s) => dot(diff(s.p, first.p), side) + s.width / 2));
    const front = Math.min(...plaza.map((s) => dot(diff(s.p, first.p), first.forward)));
    const back = Math.max(...plaza.map((s) => dot(diff(s.p, first.p), first.forward)));
    const origin = offset(offset(first.p, side, (left + rightEdge) / 2), first.forward, (front + back) / 2);
    const base = Math.max(...plaza.map(({ p, layer }) => heightAt(p, layer)));
    const frame = fixtureFrame([origin[0], base, origin[1]], first.forward);
    const halfWidth = (rightEdge - left) / 2 + 1.65, halfDepth = (back - front) / 2 + 2.65;
    for (const x of [-halfWidth + 0.40, halfWidth - 0.40]) {
      for (const z of [-halfDepth + 0.70, halfDepth - 0.70]) {
        const [px, , pz] = frame.at(x, 0, z);
        const footing = heightAt([px, pz], first.layer);
        frame.block(mesh, x, z, 0.30, 0.34, Math.min(0, footing - base) - 0.16, ROOF_CLEAR_M, STEEL);
      }
    }
    frame.block(mesh, 0, 0, halfWidth * 2, halfDepth * 2, ROOF_CLEAR_M, ROOF_CLEAR_M + 0.4, COVER);
    for (const z of [-halfDepth, halfDepth]) {
      frame.block(mesh, 0, z, halfWidth * 2, 0.08, ROOF_CLEAR_M + 0.08, ROOF_CLEAR_M + 0.32, FASCIA);
      for (const lane of laneCentres) {
        const x = -dot(diff(lane, origin), side);
        frame.block(mesh, x, z * 0.89, 0.64, 0.18, ROOF_CLEAR_M - 0.44, ROOF_CLEAR_M + 0.07, PANEL);
        frame.block(mesh, x, z * 0.89 + Math.sign(z) * 0.105, 0.13, 0.04, ROOF_CLEAR_M - 0.32, ROOF_CLEAR_M - 0.15, AMBER);
      }
    }
  }
  return packMesh(mesh);
}
