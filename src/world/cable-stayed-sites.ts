import { EARTH_R } from './geodesy';
import type { LonLat, OsmBuilding } from './osm-types';

export type BridgePoint = [number, number];
export type BridgeProject = (lon: number, lat: number) => BridgePoint;

// Axes from the four OSM footing outlines (ways 100938933, 1152922561–3).
// Elevations: https://gpsm.ru/files/1-A3-GPSM-07-2022-66site.pdf#page=8
export const RUSSKY = {
  name: 'Русский мост',
  island: [131.902812, 43.0600112] as LonLat,
  mainland: [131.9128987, 43.0666388] as LonLat,
  towerTop: 320.9,
  deckAtTower: 65.765,
  navigationClearance: 70,
  slabDepth: 3.2,
  approachGrade: 0.08,
  foundations: [
    [[131.90249075, 43.06028375], [131.90313325, 43.059738725]],
    [[131.912573075, 43.0668979], [131.91322435, 43.0663797]],
  ] as LonLat[][],
} as const;

export function bridgeAxis(start: LonLat, end: LonLat, project: BridgeProject) {
  const [x0, z0] = project(...start), [x1, z1] = project(...end);
  const length = Math.hypot(x1 - x0, z1 - z0);
  const dx = (x1 - x0) / length, dz = (z1 - z0) / length;
  return {
    length, dx, dz,
    along: ([x, z]: BridgePoint) => (x - x0) * dx + (z - z0) * dz,
    across: ([x, z]: BridgePoint) => -(x - x0) * dz + (z - z0) * dx,
    at: (d: number, offset: number, y: number): [number, number, number] => [x0 + d * dx - offset * dz, y, z0 + d * dz + offset * dx],
  };
}

const LAT_M = EARTH_R * Math.PI / 180;
const LON_M = LAT_M * Math.cos(RUSSKY.island[1] * Math.PI / 180);
const russkyProject: BridgeProject = (lon, lat) => [(lon - RUSSKY.island[0]) * LON_M, (RUSSKY.island[1] - lat) * LAT_M];
const russkyAxis = bridgeAxis(RUSSKY.island, RUSSKY.mainland, russkyProject);

/** The navigation span has a crowned profile, with its approaches returning to the terrain. */
export function russkyDeckFloor(lon: number, lat: number): number {
  const p = russkyProject(lon, lat);
  if (Math.abs(russkyAxis.across(p)) > 35) return -Infinity;
  const d = russkyAxis.along(p), length = russkyAxis.length;
  const beyond = Math.max(-d, d - length);
  if (beyond > 0) return RUSSKY.deckAtTower - beyond * RUSSKY.approachGrade;
  const t = 2 * d / length - 1;
  const centre = RUSSKY.navigationClearance + RUSSKY.slabDepth;
  return centre + (RUSSKY.deckAtTower - centre) * t * t;
}

/** Old archives kept the service buildings while dropping their bridge:support tag. */
export function isRusskyPylonPlaceholder({ tags, rings }: OsmBuilding): boolean {
  if (tags['bridge:support'] !== 'yes' && (tags.building !== 'service' || tags.height !== '321')) return false;
  const ring = rings[0];
  return !!ring?.length && RUSSKY.foundations.some((tower) => tower.some(([lon, lat]) =>
    ring.every(([x, y]) => Math.hypot((x - lon) * LON_M, (y - lat) * LAT_M) <= 20)));
}
