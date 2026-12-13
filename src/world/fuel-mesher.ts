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
const PUMP_HEIGHT = 1.75;
const PUMP_SPACING = 5.5;
const MAX_PUMPS = 8;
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
    const count = Math.max(1, Math.min(MAX_PUMPS, Math.floor(length / PUMP_SPACING)));
    for (let i = 0; i < count; i++) {
      const t = start + (end - start) * (i + 0.5) / count;
      const at: XZ = [from[0] + t * dx, from[1] + t * dz];
      const site = { at, along };
      if (signedOutlineDistance(rings, ...at) <= -ROOF_CLEARANCE && drives.every((drive) => clearOfDrive(site, drive))) sites.push(site);
    }
  }
  return sites.slice(0, MAX_PUMPS);
}

/** Fill wider canopies with parallel islands while preserving the clear width of the mapped lanes. */
function driveRows(drive: Drive, rings: XZ[][], nearby: readonly Drive[], center: XZ, capacity: number): PumpSite[] {
  const [ux, uz] = drive.along;
  const [uMin, vMin, uMax, vMax] = rings[0].reduce(([u0, v0, u1, v1], [x, z]) => {
    const dx = x - drive.from[0], dz = z - drive.from[1];
    const u = dx * ux + dz * uz, v = dz * ux - dx * uz;
    return [Math.min(u0, u), Math.min(v0, v), Math.max(u1, u), Math.max(v1, v)];
  }, [Infinity, Infinity, -Infinity, -Infinity]);
  const first = drive.halfWidth + ISLAND_WIDTH / 2 + ROAD_GAP;
  const spacing = Math.max(PUMP_SPACING, 2 * first);
  const rowOffsets: number[] = [];
  for (let v = first; v <= Math.max(-vMin, vMax); v += spacing) {
    if (v <= vMax) rowOffsets.push(v);
    if (-v >= vMin) rowOffsets.push(-v);
  }
  const centerOffset = (center[1] - drive.from[1]) * ux - (center[0] - drive.from[0]) * uz;
  rowOffsets.sort((a, b) => Math.abs(a - centerOffset) - Math.abs(b - centerOffset));
  const rowPoint = (u: number, v: number): XZ => [drive.from[0] + u * ux - v * uz, drive.from[1] + u * uz + v * ux];
  const sites: PumpSite[] = [];
  for (const v of rowOffsets) {
    const row = pumpRow(rowPoint(uMin, v), rowPoint(uMax, v), drive.along, rings, nearby);
    const remaining = capacity - sites.length;
    // Keep an incomplete final row spread out along its drive.
    for (let i = 0; i < Math.min(row.length, remaining); i++) {
      sites.push(row.length <= remaining ? row[i] : row[Math.floor((i + 0.5) * row.length / remaining)]);
    }
    if (sites.length === capacity) break;
  }
  return sites;
}

function pumpSites(rings: XZ[][], allDrives: readonly Drive[]): PumpSite[] {
  const frame = dockFrame(rings[0]);
  const capacity = Math.max(1, Math.min(MAX_PUMPS, Math.floor(Math.max(frame.u1 - frame.u0, frame.v1 - frame.v0) / PUMP_SPACING)));
  const [minX, minZ, maxX, maxZ] = rings[0].reduce(([w, n, e, s], [x, z]) =>
    [Math.min(w, x), Math.min(n, z), Math.max(e, x), Math.max(s, z)], [Infinity, Infinity, -Infinity, -Infinity]);
  const nearby = allDrives.filter(({ from, to, halfWidth }) =>
    Math.max(from[0], to[0]) + halfWidth >= minX && Math.min(from[0], to[0]) - halfWidth <= maxX &&
    Math.max(from[1], to[1]) + halfWidth >= minZ && Math.min(from[1], to[1]) - halfWidth <= maxZ);
  let intersects = false, best: PumpSite[] = [], bestLength = 0;
  for (const drive of nearby) {
    const length = footprintSpans(drive.from, drive.to, rings).reduce((sum, [from, to]) => sum + (to - from) * drive.length, 0);
    if (length < ISLAND_LENGTH) continue;
    intersects = true;
    const sites = driveRows(drive, rings, nearby, frame.c, capacity);
    if (sites.length > best.length || sites.length === best.length && length > bestLength + 0.01) {
      best = sites;
      bestLength = length;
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
      mesh.block(x, z, ux, uz, 0.8, 0.55, y + 0.13, y + PUMP_HEIGHT - 0.04, cabinet);
      mesh.block(x, z, ux, uz, 0.86, 0.61, y + PUMP_HEIGHT - 0.30, y + PUMP_HEIGHT, face);
    }
  }
  return { vertices: new Float32Array(mesh.verts), ramps: new Uint32Array(mesh.ramps) };
}
