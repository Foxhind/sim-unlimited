import { latLonToEnu, type LatLon } from '../world/geodesy';
import type { TrafficProfile } from './air-traffic';
import type {
  AirportRecord,
  PatternLeg,
  RunwayEnd,
  TrafficRole,
} from './air-traffic-types';
import { offsetLatLon } from './navaids';

const D2R = Math.PI / 180;
const norm360 = (a: number): number => ((a % 360) + 360) % 360;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export const ENROUTE_CELL_DEG = 1.0;
export const ENROUTE_SLOT_S = 600;
export const ENROUTE_DURATION_S = 1800;
export const FLIGHTS_PER_CELL_SLOT = 3;

export const AIRPORT_SLOT_S = 180;
export const AIRFIELD_SLOT_S = 360;

function groundDistM(a: LatLon, b: LatLon): number {
  const [e, n] = latLonToEnu(a, b.lat, b.lon, 0);
  return Math.hypot(e, n);
}

/** Mixes a seed with integer/string parts into a uniform unsigned 32-bit hash. */
export function hash32(seed: number, ...parts: (number | string)[]): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  for (const part of parts) {
    if (typeof part === 'number') {
      const n = part | 0;
      h ^= n & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
      h ^= (n >>> 8) & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
      h ^= (n >>> 16) & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
      h ^= (n >>> 24) & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
    } else {
      for (let i = 0; i < part.length; i++) {
        h ^= part.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      h ^= 0xff; h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  // Murmur3 final avalanche
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function seededRand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function localSolarHour(simTimeS: number, lonDeg: number): number {
  return ((((simTimeS / 3600) + lonDeg / 15) % 24) + 24) % 24;
}

export function diurnalActivity(hour: number): number {
  if (hour >= 7 && hour <= 21) return 1.0;
  if ((hour >= 5 && hour < 7) || (hour > 21 && hour <= 23)) return 0.65;
  return 0.35;
}

export function isDaylightVfr(hour: number): boolean {
  return hour >= 6.5 && hour <= 20.5;
}

export function scheduledCallsign(role: TrafficRole, h: number): string {
  const n = 100 + (h % 899);
  switch (role) {
    case 'bizjet': return `LJ${n}`;
    case 'regional': return `AT${n}`;
    case 'heavy': return `UR${82000 + (h % 99)}`;
    case 'fighter': return `AF${n}`;
    case 'warbird': return `NX${n}`;
    default: return `N${n}C`;
  }
}

function pickWeighted(
  list: readonly TrafficProfile[],
  mode: 'enroute' | 'terminal',
  r: () => number,
): TrafficProfile {
  let total = 0;
  for (const p of list) total += mode === 'enroute' ? p.enrouteWeight : p.terminalWeight;
  let roll = r() * total;
  for (const p of list) {
    roll -= mode === 'enroute' ? p.enrouteWeight : p.terminalWeight;
    if (roll <= 0) return p;
  }
  return list[0];
}

function semiCircularAlt(profile: TrafficProfile, hdgDeg: number, r: () => number): number {
  const raw = profile.altMinM + r() * (profile.altMaxM - profile.altMinM);
  return Math.round(raw / 600) * 600 + (norm360(hdgDeg) < 180 ? 300 : 0);
}

export interface ScheduledEnrouteFlight {
  flightKey: string;
  profile: TrafficProfile;
  callsign: string;
  lat: number;
  lon: number;
  headingDeg: number;
  cruiseAltM: number;
  targetLat: number;
  targetLon: number;
  elapsedS: number;
  distFromCenterM: number;
  insigniaRoll: number;
  strobePhase: number;
}

/**
 * Computes all scheduled en-route flights passing within `radiusM` of `center` at global time `simTimeS`.
 * Pure function of `(worldSeed, simTimeS, center, radiusM)`: independent of player spawn history or frame order.
 */
export function scheduledEnrouteNear(
  worldSeed: number,
  simTimeS: number,
  center: LatLon,
  radiusM: number,
  profiles: readonly TrafficProfile[],
): ScheduledEnrouteFlight[] {
  const reachM = radiusM + 140000;
  const latPadDeg = reachM / 111320;
  const minCellY = Math.max(-84, Math.floor((center.lat - latPadDeg) / ENROUTE_CELL_DEG));
  const maxCellY = Math.min(83, Math.floor((center.lat + latPadDeg) / ENROUTE_CELL_DEG));
  const minSlot = Math.floor((simTimeS - ENROUTE_DURATION_S) / ENROUTE_SLOT_S);
  const maxSlot = Math.floor(simTimeS / ENROUTE_SLOT_S);

  const out: ScheduledEnrouteFlight[] = [];

  for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
    const cellLat = (cellY + 0.5) * ENROUTE_CELL_DEG;
    const cosLat = Math.max(0.25, Math.cos(cellLat * D2R));
    const approxWidthDeg = ENROUTE_CELL_DEG / cosLat;
    const nLon = Math.max(1, Math.round(360 / approxWidthDeg));
    const lonStepDeg = 360 / nLon;
    const lonSpanCells = Math.min(Math.floor(nLon / 2), Math.ceil((reachM / (111320 * cosLat)) / lonStepDeg) + 1);
    const centerCellX = Math.floor(((center.lon + 180) / 360) * nLon);

    for (let dx = -lonSpanCells; dx <= lonSpanCells; dx++) {
      const cellX = ((centerCellX + dx) % nLon + nLon) % nLon;
      const cellLonMin = -180 + cellX * lonStepDeg;
      const cellLonCenter = cellLonMin + lonStepDeg * 0.5;
      const activity = diurnalActivity(localSolarHour(simTimeS, cellLonCenter));

      for (let slot = minSlot; slot <= maxSlot; slot++) {
        for (let k = 0; k < FLIGHTS_PER_CELL_SLOT; k++) {
          const h = hash32(worldSeed, 1, cellX, cellY, slot, k);
          const r = seededRand(h);
          if (r() > activity) continue;

          const profile = pickWeighted(profiles, 'enroute', r);
          const startLat = cellY * ENROUTE_CELL_DEG + r() * ENROUTE_CELL_DEG;
          const startLon = cellLonMin + r() * lonStepDeg;
          const courseDeg = r() * 360;
          const departS = slot * ENROUTE_SLOT_S + r() * ENROUTE_SLOT_S;
          const elapsedS = simTimeS - departS;
          if (elapsedS < 0 || elapsedS >= ENROUTE_DURATION_S) continue;

          const start: LatLon = { lat: clamp(startLat, -85, 85), lon: startLon };
          const pos = offsetLatLon(start, courseDeg, profile.cruiseSpeedMs * elapsedS);
          const distFromCenterM = groundDistM(center, pos);
          if (distFromCenterM > radiusM) continue;

          const dest = offsetLatLon(start, courseDeg, profile.cruiseSpeedMs * ENROUTE_DURATION_S);
          const cruiseAltM = semiCircularAlt(profile, courseDeg, r);
          const insigniaRoll = r();
          const strobePhase = r();

          out.push({
            flightKey: `EN|${cellX}|${cellY}|${slot}|${k}`,
            profile,
            callsign: scheduledCallsign(profile.role, h),
            lat: pos.lat,
            lon: pos.lon,
            headingDeg: courseDeg,
            cruiseAltM,
            targetLat: dest.lat,
            targetLon: dest.lon,
            elapsedS,
            distFromCenterM,
            insigniaRoll,
            strobePhase,
          });
        }
      }
    }
  }

  out.sort((a, b) => (a.distFromCenterM !== b.distFromCenterM ? a.distFromCenterM - b.distFromCenterM : a.flightKey < b.flightKey ? -1 : 1));
  return out;
}

export interface ScheduledTerminalFlight {
  flightKey: string;
  kind: 'departure' | 'arrival' | 'pattern';
  profile: TrafficProfile;
  callsign: string;
  phase: 'parked' | 'takeoff' | 'climb' | 'approach' | 'pattern';
  lat: number;
  lon: number;
  altM: number;
  headingDeg: number;
  speedMs: number;
  cruiseAltM: number;
  distFromThrM?: number;
  climbElapsedS?: number;
  dwellS?: number;
  patternLeg?: PatternLeg;
  destAirportId?: string;
  targetLat?: number;
  targetLon?: number;
  insigniaRoll: number;
  strobePhase: number;
  standRoll: number;
}

/**
 * Computes deterministic scheduled departures, arrivals, and daylight VFR patterns for `airport`
 * around global time `simTimeS`, mapped onto the currently active runway (weather/wind responsive).
 */
export function scheduledAirportOps(
  worldSeed: number,
  simTimeS: number,
  airport: AirportRecord,
  activeRunway: RunwayEnd,
  allAirports: readonly AirportRecord[],
  profiles: readonly TrafficProfile[],
): ScheduledTerminalFlight[] {
  if (activeRunway.elevM === undefined) return [];
  const slotS = airport.kind === 'airport' ? AIRPORT_SLOT_S : AIRFIELD_SLOT_S;
  const minSlot = Math.floor((simTimeS - 300) / slotS);
  const maxSlot = Math.floor((simTimeS + 180) / slotS);
  const hour = localSolarHour(simTimeS, airport.lon);
  const activity = diurnalActivity(hour);
  const vfrAllowed = isDaylightVfr(hour);
  const elevM = activeRunway.elevM;

  // Deterministic destination airport pool sorted by id so results never depend on insertion order.
  const destPool = allAirports
    .filter((a) => {
      if (a.id === airport.id) return false;
      const d = groundDistM(airport, a);
      return d > 15000 && d < 120000;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const out: ScheduledTerminalFlight[] = [];
  const compatibleProfiles = profiles.filter((p) => activeRunway.lenM >= p.minRunwayM);
  if (compatibleProfiles.length === 0) return out;

  for (let slot = minSlot; slot <= maxSlot; slot++) {
    const h = hash32(worldSeed, 2, airport.id, slot);
    const r = seededRand(h);
    if (r() > activity) continue;

    const profile = pickWeighted(compatibleProfiles, 'terminal', r);
    const opRoll = r();
    const kind: 'departure' | 'arrival' | 'pattern' =
      profile.canPattern && vfrAllowed && opRoll < 0.25
        ? 'pattern'
        : opRoll < 0.625
          ? 'departure'
          : 'arrival';

    const schedTimeS = slot * slotS + r() * (slotS * 0.7);
    const deltaS = simTimeS - schedTimeS;
    const callsign = scheduledCallsign(profile.role, h);
    const insigniaRoll = r();
    const strobePhase = r();
    const standRoll = r();
    const destRoll = r();
    const destBearing = r() * 360;
    const cruiseAltM = Math.max(semiCircularAlt(profile, activeRunway.courseDeg, r), elevM + 650);

    let destAirportId: string | undefined;
    let targetLat: number | undefined;
    let targetLon: number | undefined;
    if (destPool.length > 0) {
      const dest = destPool[Math.floor(destRoll * destPool.length)];
      destAirportId = dest.id;
      targetLat = dest.lat;
      targetLon = dest.lon;
    } else {
      const wp = offsetLatLon(airport, destBearing, 120000);
      targetLat = wp.lat;
      targetLon = wp.lon;
    }

    const flightKey = `AP|${airport.id}|${slot}`;

    if (kind === 'arrival') {
      if (deltaS < -180 || deltaS > -15) continue;
      const distFromThrM = clamp(-deltaS * (profile.vAppMs + 8), 1800, 15000);
      const pos = offsetLatLon(activeRunway.threshold, norm360(activeRunway.courseDeg + 180), distFromThrM);
      const altM = elevM + (distFromThrM + 250) * Math.tan(3 * D2R);
      out.push({
        flightKey,
        kind,
        profile,
        callsign,
        phase: 'approach',
        lat: pos.lat,
        lon: pos.lon,
        altM,
        headingDeg: activeRunway.courseDeg,
        speedMs: profile.vAppMs + 12,
        cruiseAltM,
        distFromThrM,
        insigniaRoll,
        strobePhase,
        standRoll,
      });
      continue;
    }

    if (kind === 'departure') {
      if (airport.ground && deltaS >= -140 && deltaS <= 15) {
        const dwellS = deltaS < -35 ? clamp(-deltaS - 45, 1, 20) : 0.5;
        out.push({
          flightKey,
          kind,
          profile,
          callsign,
          phase: 'parked',
          lat: airport.lat,
          lon: airport.lon,
          altM: elevM,
          headingDeg: activeRunway.courseDeg,
          speedMs: 0,
          cruiseAltM,
          dwellS,
          destAirportId,
          targetLat,
          targetLon,
          insigniaRoll,
          strobePhase,
          standRoll,
        });
      } else if (!airport.ground && deltaS >= -15 && deltaS <= 15) {
        const pos = offsetLatLon(activeRunway.threshold, activeRunway.courseDeg, 45);
        out.push({
          flightKey,
          kind,
          profile,
          callsign,
          phase: 'takeoff',
          lat: pos.lat,
          lon: pos.lon,
          altM: elevM,
          headingDeg: activeRunway.courseDeg,
          speedMs: 2,
          cruiseAltM,
          destAirportId,
          targetLat,
          targetLon,
          insigniaRoll,
          strobePhase,
          standRoll,
        });
      } else if (deltaS > 15 && deltaS <= 120) {
        const climbElapsedS = deltaS - 15;
        const pos = offsetLatLon(activeRunway.threshold, activeRunway.courseDeg, climbElapsedS * profile.vRotMs * 1.25);
        const altM = elevM + clamp(climbElapsedS * profile.climbRateMs, 80, Math.max(120, cruiseAltM - elevM));
        out.push({
          flightKey,
          kind,
          profile,
          callsign,
          phase: 'climb',
          lat: pos.lat,
          lon: pos.lon,
          altM,
          headingDeg: activeRunway.courseDeg,
          speedMs: Math.min(profile.cruiseSpeedMs, profile.vRotMs * 1.35),
          cruiseAltM,
          climbElapsedS,
          destAirportId,
          targetLat,
          targetLon,
          insigniaRoll,
          strobePhase,
          standRoll,
        });
      }
      continue;
    }

    // VFR left-hand rectangular pattern
    if (deltaS < 0 || deltaS > 300) continue;
    const patAlt = elevM + 350;
    const patSpeed = Math.max(profile.vAppMs + 8, profile.cruiseSpeedMs * 0.78);
    const leftDir = norm360(activeRunway.courseDeg - 90);
    const backDir = norm360(activeRunway.courseDeg + 180);
    let patternLeg: PatternLeg;
    let pos: LatLon;
    let hdg: number;

    if (deltaS < 55) {
      patternLeg = 'upwind';
      pos = offsetLatLon(activeRunway.threshold, activeRunway.courseDeg, activeRunway.lenM + (deltaS / 55) * 900);
      hdg = activeRunway.courseDeg;
    } else if (deltaS < 95) {
      patternLeg = 'crosswind';
      const u = (deltaS - 55) / 40;
      const corner = offsetLatLon(activeRunway.threshold, activeRunway.courseDeg, activeRunway.lenM + 900);
      pos = offsetLatLon(corner, leftDir, u * 1800);
      hdg = leftDir;
    } else if (deltaS < 205) {
      patternLeg = 'downwind';
      const u = (deltaS - 95) / 110;
      const abeamStart = offsetLatLon(
        offsetLatLon(activeRunway.threshold, activeRunway.courseDeg, activeRunway.lenM + 900),
        leftDir,
        1800,
      );
      pos = offsetLatLon(abeamStart, backDir, u * (activeRunway.lenM + 3300));
      hdg = backDir;
    } else {
      patternLeg = 'base';
      const u = (deltaS - 205) / 95;
      const baseStart = offsetLatLon(offsetLatLon(activeRunway.threshold, backDir, 2400), leftDir, 1800);
      pos = offsetLatLon(baseStart, norm360(activeRunway.courseDeg + 90), u * 1700);
      hdg = norm360(activeRunway.courseDeg + 90);
    }

    out.push({
      flightKey,
      kind,
      profile,
      callsign,
      phase: 'pattern',
      lat: pos.lat,
      lon: pos.lon,
      altM: patAlt,
      headingDeg: hdg,
      speedMs: patSpeed,
      cruiseAltM: patAlt,
      patternLeg,
      insigniaRoll,
      strobePhase,
      standRoll,
    });
  }

  return out;
}
