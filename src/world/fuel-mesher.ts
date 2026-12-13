import { colourOf } from '../engine/palette';
import { FUEL_SITE_TAG } from './building-amenities';
import { isCanopy } from './building-mesher';
import { footprintSpans } from './building-passages';
import { simplifyOpen } from './contours';
import { SolidMesh } from './crane-mesher';
import { dockFrame } from './dock-mesher';
import { enuToLatLon, latLonToEnu, tileCenter, type Tile } from './geodesy';
import { signedOutlineDistance } from './level-outline';
import type { LonLat, OsmBuilding, OsmLine } from './osm-types';
import type { XZ } from './roof-shapes';
import type { HeightSampler } from './terrain-source';
import { classifyLine, isBridge, isTunnel } from './way-styles';

const ISLAND_LENGTH = 2.2;
const ISLAND_WIDTH = 0.85;
const ROAD_GAP = 0.25;
const DRIVE_TOLERANCE = 0.12;
const ROOF_CLEARANCE = Math.hypot(ISLAND_LENGTH, ISLAND_WIDTH) / 2;

type PumpSite = { at: XZ; along: XZ };
type Drive = { from: XZ; to: XZ; along: XZ; length: number; halfWidth: number };

function drivesOf(lines: readonly OsmLine[], project: (at: LonLat) => XZ): Drive[] {
  const drives: Drive[] = [];
  for (const { points, tags } of lines) {
    if (!tags.highway || tags.highway === 'pedestrian' || isBridge(tags) || isTunnel(tags) ||
      tags.location === 'underground' || tags.indoor === 'yes' || Number(tags.layer || 0) !== 0) continue;
    const style = classifyLine(tags);
    if (!style || style.path) continue;
    const path = simplifyOpen(points.map((p) => {
      const [x, y] = project(p);
      return { x, y };
    }), DRIVE_TOLERANCE).map(({ x, y }): XZ => [x, y]);
    for (let i = 1; i < path.length; i++) {
      const from = path[i - 1], to = path[i];
      const dx = to[0] - from[0], dz = to[1] - from[1], length = Math.hypot(dx, dz);
      if (length > 0.01) drives.push({ from, to, along: [dx / length, dz / length], length, halfWidth: style.width / 2 + DRIVE_TOLERANCE });
    }
  }
  return drives;
}

function clearOfDrive({ at: [x, z], along: [ux, uz] }: PumpSite, drive: Drive): boolean {
  const [ax, az] = drive.along;
  const t = Math.max(0, Math.min(drive.length, (x - drive.from[0]) * ax + (z - drive.from[1]) * az));
  const dx = x - drive.from[0] - t * ax, dz = z - drive.from[1] - t * az;
  const distance = Math.hypot(dx, dz);
  if (distance <= drive.halfWidth) return false;
  // Project the island onto the normal of the axis separating it from the drive.
  const islandReach = (Math.abs(dx * ux + dz * uz) * ISLAND_LENGTH + Math.abs(dz * ux - dx * uz) * ISLAND_WIDTH) / (2 * distance);
  return distance - drive.halfWidth >= islandReach;
}

function pumpRow(from: XZ, to: XZ, along: XZ, rings: XZ[][], drives: readonly Drive[]): PumpSite[] {
  const dx = to[0] - from[0], dz = to[1] - from[1];
  const sites: PumpSite[] = [];
  for (const [start, end] of footprintSpans(from, to, rings)) {
    const length = Math.hypot(dx, dz) * (end - start);
    const count = Math.max(1, Math.min(8, Math.floor(length / 5.5)));
    for (let i = 0; i < count; i++) {
      const t = start + (end - start) * (i + 0.5) / count;
      const at: XZ = [from[0] + t * dx, from[1] + t * dz];
      const site = { at, along };
      if (signedOutlineDistance(rings, ...at) <= -ROOF_CLEARANCE && drives.every((drive) => clearOfDrive(site, drive))) sites.push(site);
    }
  }
  return sites.slice(0, 8);
}

function pumpSites(rings: XZ[][], allDrives: readonly Drive[]): PumpSite[] {
  const frame = dockFrame(rings[0]);
  const [minX, minZ, maxX, maxZ] = rings[0].reduce(([w, n, e, s], [x, z]) =>
    [Math.min(w, x), Math.min(n, z), Math.max(e, x), Math.max(s, z)], [Infinity, Infinity, -Infinity, -Infinity]);
  const nearby = allDrives.filter(({ from, to, halfWidth }) =>
    Math.max(from[0], to[0]) + halfWidth >= minX && Math.min(from[0], to[0]) - halfWidth <= maxX &&
    Math.max(from[1], to[1]) + halfWidth >= minZ && Math.min(from[1], to[1]) - halfWidth <= maxZ);
  let intersects = false, best: PumpSite[] = [], bestLength = 0, bestOffset = Infinity;
  for (const drive of nearby) {
    const [ux, uz] = drive.along;
    for (const [start, end] of footprintSpans(drive.from, drive.to, rings)) {
      const length = (end - start) * drive.length;
      if (length < ISLAND_LENGTH) continue;
      intersects = true;
      for (const side of [-1, 1]) {
        const offset = side * (drive.halfWidth + ISLAND_WIDTH / 2 + ROAD_GAP);
        const shifted = (t: number): XZ => [
          drive.from[0] + t * drive.length * ux - offset * uz,
          drive.from[1] + t * drive.length * uz + offset * ux,
        ];
        const mid = shifted((start + end) / 2);
        const centerOffset = Math.hypot(mid[0] - frame.c[0], mid[1] - frame.c[1]);
        const sites = pumpRow(shifted(start), shifted(end), drive.along, rings, nearby);
        if (sites.length > best.length || sites.length === best.length &&
          (length > bestLength + 0.01 || (Math.abs(length - bestLength) <= 0.01 && centerOffset < bestOffset))) {
          best = sites;
          bestLength = length;
          bestOffset = centerOffset;
        }
      }
    }
  }
  if (intersects) return best;
  const middle = (frame.v0 + frame.v1) / 2;
  const onRoofAxis = (u: number): XZ => [
    frame.c[0] + u * frame.u[0] + middle * frame.v[0],
    frame.c[1] + u * frame.u[1] + middle * frame.v[1],
  ];
  return pumpRow(onRoofAxis(frame.u0), onRoofAxis(frame.u1), frame.u, rings, nearby);
}

export function buildFuelPumps(tile: Tile, buildings: ReadonlyArray<OsmBuilding>, ground: HeightSampler, lines: readonly OsmLine[] = []) {
  const center = tileCenter(tile);
  const mesh = new SolidMesh();
  const island = colourOf([155, 147, 135]), cabinet = colourOf([207, 211, 211]), face = colourOf([55, 70, 72]);
  const canopies = buildings.filter(({ rings, tags }) =>
    isCanopy(tags) && (tags[FUEL_SITE_TAG] || tags.amenity === 'fuel') && rings[0]?.length >= 4);
  const project = ([lon, lat]: LonLat): XZ => {
    const [x, n] = latLonToEnu(center, lat, lon, 0);
    return [x, -n];
  };
  const drives = canopies.length ? drivesOf(lines, project) : [];
  for (const { rings } of canopies) {
    const projected = rings.map((ring) => ring.map(project));
    for (const { at: [x, z], along: [ux, uz] } of pumpSites(projected, drives)) {
      const { lon, lat } = enuToLatLon(center, x, -z, 0);
      const y = ground(lon, lat);
      mesh.block(x, z, ux, uz, ISLAND_LENGTH, ISLAND_WIDTH, y - 0.1, y + 0.13, island);
      mesh.block(x, z, ux, uz, 0.8, 0.55, y + 0.13, y + 1.25, cabinet);
      mesh.block(x, z, ux, uz, 0.86, 0.61, y + 1.02, y + 1.27, face);
    }
  }
  return { vertices: new Float32Array(mesh.verts), ramps: new Uint32Array(mesh.ramps) };
}
