import { quat, vec3 } from 'gl-matrix';
import { latLonToEnu, type LatLon } from '../world/geodesy';
import { AIRCRAFT, type AircraftId } from './aircraft';
import {
  AirportRegistry,
  RunwayController,
  runwayLocalCoords,
  type PlayerPresence,
} from './air-traffic-airports';
import {
  scheduledAirportOps,
  scheduledEnrouteNear,
  seededRand,
} from './air-traffic-schedule';
import {
  CONTRAIL_CAPACITY,
  CONTRAIL_MAX_AGE_S,
  CONTRAIL_MIN_ALT_M,
  CONTRAIL_SAMPLE_INTERVAL_S,
  DEFAULT_TRAFFIC_SEED,
  type AirportRecord,
  type GroundRouteState,
  type PatternLeg,
  type RunwayEnd,
  type TrafficAircraft,
  type TrafficMapItem,
  type TrafficRole,
} from './air-traffic-types';
import { attitudeQuat } from './model';
import { angDiff, bearingDeg, offsetLatLon } from './navaids';

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const G0 = 9.80665;
const norm360 = (a: number): number => ((a % 360) + 360) % 360;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function groundDistM(a: LatLon, b: LatLon): number {
  const [e, n] = latLonToEnu(a, b.lat, b.lon, 0);
  return Math.hypot(e, n);
}

export interface TrafficProfile {
  aircraftId: AircraftId;
  role: TrafficRole;
  enrouteWeight: number;
  terminalWeight: number;
  cruiseSpeedMs: number;
  vAppMs: number;
  vRotMs: number;
  takeoffAccelMs2: number;
  rolloutDecelMs2: number;
  climbRateMs: number;
  maxBankDeg: number;
  minRunwayM: number;
  altMinM: number;
  altMaxM: number;
  contrail: boolean;
  canPattern: boolean;
}

export const TRAFFIC_PROFILES: readonly TrafficProfile[] = [
  {
    aircraftId: 'lj60',
    role: 'bizjet',
    enrouteWeight: 0.45,
    terminalWeight: 0.40,
    cruiseSpeedMs: AIRCRAFT.lj60.cruiseSpeed,
    vAppMs: 68,
    vRotMs: 62,
    takeoffAccelMs2: 3.4,
    rolloutDecelMs2: 4.0,
    climbRateMs: 14,
    maxBankDeg: 25,
    minRunwayM: 1200,
    altMinM: 6000,
    altMaxM: 10500,
    contrail: true,
    canPattern: false,
  },
  {
    aircraftId: 'atr42',
    role: 'regional',
    enrouteWeight: 0.18,
    terminalWeight: 0.2,
    cruiseSpeedMs: AIRCRAFT.atr42.cruiseSpeed,
    vAppMs: 57,
    vRotMs: 54,
    takeoffAccelMs2: 2.2,
    rolloutDecelMs2: 3.7,
    climbRateMs: 9,
    maxBankDeg: 25,
    minRunwayM: 1200,
    altMinM: 3600,
    altMaxM: 7200,
    contrail: false,
    canPattern: false,
  },
  {
    aircraftId: 'c150',
    role: 'ga',
    enrouteWeight: 0.25,
    terminalWeight: 0.45,
    cruiseSpeedMs: 68,
    vAppMs: 32,
    vRotMs: 28,
    takeoffAccelMs2: 2.2,
    rolloutDecelMs2: 3.0,
    climbRateMs: 4.2,
    maxBankDeg: 25,
    minRunwayM: 450,
    altMinM: 900,
    altMaxM: 2400,
    contrail: false,
    canPattern: true,
  },
  {
    aircraftId: 'an225',
    role: 'heavy',
    enrouteWeight: 0.08,
    terminalWeight: 0.05,
    cruiseSpeedMs: 185,
    vAppMs: 76,
    vRotMs: 72,
    takeoffAccelMs2: 2.1,
    rolloutDecelMs2: 3.2,
    climbRateMs: 9,
    maxBankDeg: 22,
    minRunwayM: 2400,
    altMinM: 7500,
    altMaxM: 10500,
    contrail: true,
    canPattern: false,
  },
  {
    aircraftId: 'p51',
    role: 'warbird',
    enrouteWeight: 0.12,
    terminalWeight: 0.05,
    cruiseSpeedMs: AIRCRAFT.p51.cruiseSpeed,
    vAppMs: 48,
    vRotMs: 44,
    takeoffAccelMs2: 3.1,
    rolloutDecelMs2: 3.5,
    climbRateMs: 9,
    maxBankDeg: 30,
    minRunwayM: 800,
    altMinM: 1500,
    altMaxM: 3500,
    contrail: false,
    canPattern: true,
  },
  {
    aircraftId: 'f16',
    role: 'fighter',
    enrouteWeight: 0.05,
    terminalWeight: 0.025,
    cruiseSpeedMs: 220,
    vAppMs: 82,
    vRotMs: 75,
    takeoffAccelMs2: 5.5,
    rolloutDecelMs2: 4.5,
    climbRateMs: 22,
    maxBankDeg: 35,
    minRunwayM: 1500,
    altMinM: 6500,
    altMaxM: 11000,
    contrail: true,
    canPattern: false,
  },
  {
    aircraftId: 'su27',
    role: 'fighter',
    enrouteWeight: 0.05,
    terminalWeight: 0.025,
    cruiseSpeedMs: 225,
    vAppMs: 82,
    vRotMs: 75,
    takeoffAccelMs2: 5.5,
    rolloutDecelMs2: 4.5,
    climbRateMs: 22,
    maxBankDeg: 35,
    minRunwayM: 1500,
    altMinM: 6500,
    altMaxM: 11000,
    contrail: true,
    canPattern: false,
  },
];

const PROFILE_BY_ID = new Map<AircraftId, TrafficProfile>(
  TRAFFIC_PROFILES.map((p) => [p.aircraftId, p]),
);

export interface TrafficDynamics {
  heaviness: number;
  minTurnRadiusM: number;
  taxiAccelMs2: number;
  taxiDecelMs2: number;
  holdDecelMs2: number;
  taxiSpeedScale: number;
  pushbackSpeedMs: number;
  maxGroundYawRateDegS: number;
  groundYawAccelDegS2: number;
  comfortLatAccelMs2: number;
  airAccelMs2: number;
  airDecelMs2: number;
  rollRateDegS: number;
  pitchRateDegS: number;
  takeoffSpoolS: number;
}

const DYNAMICS_CACHE = new Map<AircraftId, TrafficDynamics>();

/** Computes mass- and inertia-scaled ground/air motion limits for an AI aircraft type. */
export function trafficDynamics(aircraftId: AircraftId): TrafficDynamics {
  let dyn = DYNAMICS_CACHE.get(aircraftId);
  if (dyn) return dyn;
  const cfg = AIRCRAFT[aircraftId];
  const profile = PROFILE_BY_ID.get(aircraftId)!;
  const heaviness = clamp(Math.log10(cfg.mass / 700) / Math.log10(450000 / 700), 0, 1);
  const twFactor = clamp((cfg.thrustDry / cfg.mass) / 4.5, 0.75, 1.15);
  const taxiDecelMs2 = 0.65 + 1.45 * Math.pow(1 - heaviness, 1.4);
  dyn = {
    heaviness,
    minTurnRadiusM: clamp(cfg.wingSpan * 0.72 + 5, 12, 62),
    taxiAccelMs2: clamp((1.38 * Math.pow(1 - heaviness, 1.6) + 0.32) * (0.85 + 0.15 * twFactor), 0.28, 1.75),
    taxiDecelMs2,
    holdDecelMs2: taxiDecelMs2 * 1.5,
    taxiSpeedScale: 1.0 - 0.25 * heaviness,
    pushbackSpeedMs: 2.1 - 0.8 * heaviness,
    maxGroundYawRateDegS: 7 + 15 * Math.pow(1 - heaviness, 1.2),
    groundYawAccelDegS2: 4.5 + 21.5 * Math.pow(1 - heaviness, 1.3),
    comfortLatAccelMs2: 0.45 + 0.75 * Math.pow(1 - heaviness, 1.2),
    airAccelMs2: profile.takeoffAccelMs2 * (0.9 - 0.2 * heaviness),
    airDecelMs2: 1.2 + 2.6 * Math.pow(1 - heaviness, 1.2),
    rollRateDegS: 8 + 20 * Math.pow(1 - heaviness, 1.1),
    pitchRateDegS: 4 + 8 * Math.pow(1 - heaviness, 1.1),
    takeoffSpoolS: 1.5 + 2.5 * heaviness,
  };
  DYNAMICS_CACHE.set(aircraftId, dyn);
  return dyn;
}

const DESPAWN_RADIUS_M = 85000;
const SCHEDULE_REFRESH_S = 10.0;
const ELEV_RESOLVE_INTERVAL_S = 1.0;
const GLIDE_TAN = Math.tan(3 * D2R);
const AIM_POINT_M = 250;

export interface AirTrafficOptions {
  seed?: number;
  maxEnroute?: number;
  maxTerminal?: number;
}

export interface AirTrafficUpdateContext {
  origin: LatLon;
  camPos: vec3;
  player: PlayerPresence;
  windFromDeg: number;
  lightsOn: boolean;
  groundAt: (ll: LatLon) => number | undefined;
  simTimeS: number;
}

function isTerminalPhase(phase: TrafficAircraft['phase']): boolean {
  return phase !== 'cruise' && phase !== 'descent';
}

export class AirTrafficManager {
  readonly airports = new AirportRegistry();
  readonly runways = new RunwayController();
  readonly seed: number;
  readonly maxEnroute: number;
  readonly maxTerminal: number;

  private readonly items: TrafficAircraft[] = [];
  private readonly spawnedKeys = new Map<string, number>();
  private rand: () => number;
  private nextId = 1;
  private initialized = false;
  private spawnTimer = 0;
  private elevTimer = ELEV_RESOLVE_INTERVAL_S;
  private lastSimTimeS: number | null = null;
  private lastRegistryVersion = -1;

  constructor(opts: AirTrafficOptions = {}) {
    this.seed = opts.seed ?? DEFAULT_TRAFFIC_SEED;
    this.rand = seededRand(this.seed);
    this.maxEnroute = opts.maxEnroute ?? 14;
    this.maxTerminal = opts.maxTerminal ?? 8;
  }

  get aircraft(): readonly TrafficAircraft[] {
    return this.items;
  }

  get stats(): { total: number; enroute: number; terminal: number } {
    let enroute = 0;
    let terminal = 0;
    for (const ac of this.items) {
      if (ac.destroyed) continue;
      if (isTerminalPhase(ac.phase)) terminal++;
      else enroute++;
    }
    return { total: enroute + terminal, enroute, terminal };
  }

  reset(): void {
    this.items.length = 0;
    this.spawnedKeys.clear();
    this.rand = seededRand(this.seed);
    this.nextId = 1;
    this.initialized = false;
    this.spawnTimer = 0;
    this.elevTimer = ELEV_RESOLVE_INTERVAL_S;
    this.lastSimTimeS = null;
    this.lastRegistryVersion = -1;
  }

  mapItems(): TrafficMapItem[] {
    const out: TrafficMapItem[] = [];
    for (const ac of this.items) {
      if (ac.destroyed) continue;
      out.push({
        id: ac.id,
        callsign: ac.callsign,
        lat: ac.lat,
        lon: ac.lon,
        altM: ac.altM,
        headingDeg: ac.headingDeg,
        role: ac.role,
        phase: ac.phase,
      });
    }
    return out;
  }

  update(dt: number, ctx: AirTrafficUpdateContext): void {
    if (dt <= 0) {
      this.syncWorld(ctx.origin, ctx.camPos);
      return;
    }

    if (this.lastSimTimeS !== null && Math.abs(ctx.simTimeS - this.lastSimTimeS) > 60) {
      this.reset();
    }
    this.lastSimTimeS = ctx.simTimeS;

    this.elevTimer += dt;
    if (!this.initialized || this.airports.version !== this.lastRegistryVersion || this.elevTimer >= ELEV_RESOLVE_INTERVAL_S) {
      this.elevTimer = 0;
      this.airports.resolveElevations(ctx.groundAt, ctx.player, 45000);
    }

    const regVersion = this.airports.version;
    this.spawnTimer += dt;
    if (!this.initialized || this.spawnTimer >= SCHEDULE_REFRESH_S || regVersion !== this.lastRegistryVersion) {
      this.initialized = true;
      this.spawnTimer = 0;
      this.lastRegistryVersion = regVersion;
      this.materializeFromSchedule(ctx);
    }

    for (let i = this.items.length - 1; i >= 0; i--) {
      const ac = this.items[i];
      if (ac.destroyed) {
        this.items.splice(i, 1);
        continue;
      }
      this.stepAircraft(ac, dt, ctx);
      if (ac.fadeOut !== undefined && ac.fadeOut <= 0) {
        this.items.splice(i, 1);
        continue;
      }
      if (groundDistM(ctx.player, ac) > DESPAWN_RADIUS_M) {
        this.items.splice(i, 1);
        continue;
      }
    }

    this.syncWorld(ctx.origin, ctx.camPos);
  }

  syncWorld(origin: LatLon, camPos: vec3): void {
    for (const ac of this.items) {
      const [e, n] = latLonToEnu(origin, ac.lat, ac.lon, 0);
      vec3.set(ac.pos, e, ac.altM, -n);
      const hr = ac.headingDeg * D2R;
      const pr = ac.pitchDeg * D2R;
      const vh = ac.speedMs * Math.cos(pr);
      vec3.set(ac.vel, vh * Math.sin(hr), ac.speedMs * Math.sin(pr), -vh * Math.cos(hr));
      attitudeQuat(ac.quat, ac.pitchDeg, ac.headingDeg, ac.rollDeg);
      ac.distM = vec3.distance(camPos, ac.pos);
    }
  }

  /** Spawns a departure on `rwy` (or at a ground stand if `airport.ground` exists). */
  spawnDeparture(
    airport: AirportRecord,
    rwy: RunwayEnd,
    profile: TrafficProfile,
    player?: PlayerPresence,
    circuit = false,
  ): TrafficAircraft | null {
    if (rwy.elevM === undefined) return null;
    const gearH = AIRCRAFT[profile.aircraftId].gearHeight;

    // Level 3 hook: if airport has a ground taxiway network, spawn parked at an unoccupied stand that fits wingspan.
    if (airport.ground) {
      const wingSpan = AIRCRAFT[profile.aircraftId].wingSpan;
      const stands = airport.ground.stands();
      const occupied = new Set(this.items.map((a) => a.standNodeId).filter((s): s is string => !!s));
      const freeStand = stands.find((s) => !occupied.has(s.id) && (s.maxWingspanM ?? 100) >= wingSpan);
      if (freeStand) {
        const ac = this.createAircraft(profile, {
          lat: freeStand.lat,
          lon: freeStand.lon,
          altM: rwy.elevM + gearH,
          headingDeg: freeStand.headingDeg ?? rwy.courseDeg,
          speedMs: 0,
          gear: 1,
          flaps: 0,
          throttle: 0.05,
          phase: 'parked',
          originId: airport.id,
          runwayEndId: rwy.id,
          standNodeId: freeStand.id,
          touchAndGo: circuit,
          cruiseAltM: this.cruiseAltitude(profile, rwy.courseDeg, rwy.elevM),
        });
        this.items.push(ac);
        return ac;
      }
    }

    // Level 2: spawn on runway threshold ready for takeoff roll.
    if (!this.runways.canStartTakeoff(rwy, this.items, player)) return null;
    const startPos = offsetLatLon(rwy.threshold, rwy.courseDeg, 45);
    if (player && groundDistM(player, startPos) < 300) return null;

    const ac = this.createAircraft(profile, {
      lat: startPos.lat,
      lon: startPos.lon,
      altM: rwy.elevM + gearH,
      headingDeg: rwy.courseDeg,
      speedMs: 2,
      gear: 1,
      flaps: 0.5,
      throttle: 1,
      phase: 'takeoff',
      originId: airport.id,
      runwayEndId: rwy.id,
      touchAndGo: circuit,
      cruiseAltM: this.cruiseAltitude(profile, rwy.courseDeg, rwy.elevM),
    });
    this.pickEnrouteDestination(ac, airport.id);
    this.items.push(ac);
    return ac;
  }

  /** Spawns an aircraft established on final approach 9-14 km out on the 3 deg glide slope. */
  spawnArrival(
    airport: AirportRecord,
    rwy: RunwayEnd,
    profile: TrafficProfile,
    distFromThrM = 11000,
    player?: PlayerPresence,
  ): TrafficAircraft | null {
    if (rwy.elevM === undefined) return null;
    const pos = offsetLatLon(rwy.threshold, norm360(rwy.courseDeg + 180), distFromThrM);
    const gearH = AIRCRAFT[profile.aircraftId].gearHeight;
    const altM = rwy.elevM + gearH + (distFromThrM + AIM_POINT_M) * GLIDE_TAN;
    if (player && groundDistM(player, pos) < 600) return null;

    const ac = this.createAircraft(profile, {
      lat: pos.lat,
      lon: pos.lon,
      altM,
      headingDeg: rwy.courseDeg,
      pitchDeg: -2.5,
      speedMs: profile.vAppMs + 15,
      gear: distFromThrM < 6000 ? 1 : 0,
      flaps: distFromThrM < 7500 ? 0.7 : 0,
      throttle: 0.35,
      phase: 'approach',
      destId: airport.id,
      runwayEndId: rwy.id,
      cruiseAltM: this.cruiseAltitude(profile, rwy.courseDeg, rwy.elevM),
    });
    if (!this.runways.canContinueApproach(rwy, ac, this.items, player)) return null;
    this.items.push(ac);
    return ac;
  }

  /** Spawns a light aircraft on a left-hand VFR downwind leg. */
  spawnPattern(
    airport: AirportRecord,
    rwy: RunwayEnd,
    profile: TrafficProfile,
    player?: PlayerPresence,
  ): TrafficAircraft | null {
    if (rwy.elevM === undefined) return null;
    const midAlong = rwy.lenM * 0.5;
    const abeam = offsetLatLon(rwy.threshold, rwy.courseDeg, midAlong);
    const side: 1 | -1 = -1; // left-hand traffic pattern
    const pos = offsetLatLon(abeam, norm360(rwy.courseDeg + side * 90), 1800);
    const altM = rwy.elevM + 350;
    if (player && groundDistM(player, pos) < 500) return null;

    const ac = this.createAircraft(profile, {
      lat: pos.lat,
      lon: pos.lon,
      altM,
      headingDeg: norm360(rwy.courseDeg + 180),
      speedMs: profile.cruiseSpeedMs * 0.8,
      gear: 1,
      flaps: 0,
      throttle: 0.55,
      phase: 'pattern',
      patternLeg: 'downwind',
      patternSide: side,
      destId: airport.id,
      runwayEndId: rwy.id,
      touchAndGo: true,
      cruiseAltM: altM,
    });
    this.items.push(ac);
    return ac;
  }

  private materializeFromSchedule(ctx: AirTrafficUpdateContext): void {
    // Prune stale schedule keys older than 1 hour.
    for (const [k, t] of this.spawnedKeys) {
      if (Math.abs(ctx.simTimeS - t) > 3600) this.spawnedKeys.delete(k);
    }

    const st = this.stats;
    let enrouteCount = st.enroute;
    let terminalCount = st.terminal;

    // 1. Global en-route flights passing through the 75 km bubble at simTimeS.
    if (enrouteCount < this.maxEnroute) {
      const candidates = scheduledEnrouteNear(
        this.seed,
        ctx.simTimeS,
        ctx.player,
        75000,
        TRAFFIC_PROFILES,
      );
      for (const s of candidates) {
        if (enrouteCount >= this.maxEnroute) break;
        if (this.spawnedKeys.has(s.flightKey)) continue;
        const cfg = AIRCRAFT[s.profile.aircraftId];
        const insigniaId = cfg.insignia?.length
          ? cfg.insignia[Math.floor(s.insigniaRoll * cfg.insignia.length)].id
          : undefined;
        const groundH = Math.max(0, ctx.groundAt({ lat: s.lat, lon: s.lon }) ?? 0);
        const altM = Math.max(s.cruiseAltM, groundH + 650);
        const ac = this.createAircraft(s.profile, {
          flightKey: s.flightKey,
          callsign: s.callsign,
          insigniaId,
          strobePhase: s.strobePhase,
          lat: s.lat,
          lon: s.lon,
          altM,
          headingDeg: s.headingDeg,
          speedMs: s.profile.cruiseSpeedMs,
          gear: 0,
          flaps: 0,
          throttle: 0.72,
          phase: 'cruise',
          cruiseAltM: altM,
          targetLat: s.targetLat,
          targetLon: s.targetLon,
        });
        this.seedContrail(ac, s.profile, s.elapsedS);
        this.items.push(ac);
        this.spawnedKeys.set(s.flightKey, ctx.simTimeS);
        enrouteCount++;
      }
    }

    // 2. Airport terminal ops scheduled around simTimeS, adapted to current active runway / wind.
    if (terminalCount < this.maxTerminal) {
      const airports = this.airports.readyAirportsNear(ctx.player, 0, 34000, ctx.windFromDeg, 450);
      const allAirports = this.airports.all();
      for (const { airport, runway } of airports) {
        if (terminalCount >= this.maxTerminal) break;
        const ops = scheduledAirportOps(this.seed, ctx.simTimeS, airport, runway, allAirports, TRAFFIC_PROFILES);
        for (const s of ops) {
          if (terminalCount >= this.maxTerminal) break;
          if (this.spawnedKeys.has(s.flightKey)) continue;
          const cfg = AIRCRAFT[s.profile.aircraftId];
          const gearH = cfg.gearHeight;
          const insigniaId = cfg.insignia?.length
            ? cfg.insignia[Math.floor(s.insigniaRoll * cfg.insignia.length)].id
            : undefined;

          if (s.phase === 'parked' && airport.ground) {
            const occupied = new Set(this.items.map((a) => a.standNodeId).filter((id): id is string => !!id));
            const fitting = airport.ground.stands().filter((stNode) => !occupied.has(stNode.id) && (stNode.maxWingspanM ?? 100) >= cfg.wingSpan);
            if (fitting.length === 0) continue;
            const stand = fitting[Math.floor(s.standRoll * fitting.length)];
            if (groundDistM(ctx.player, stand) < 60) continue;
            const ac = this.createAircraft(s.profile, {
              flightKey: s.flightKey,
              callsign: s.callsign,
              insigniaId,
              strobePhase: s.strobePhase,
              lat: stand.lat,
              lon: stand.lon,
              altM: s.altM + gearH,
              headingDeg: stand.headingDeg ?? runway.courseDeg,
              speedMs: 0,
              gear: 1,
              flaps: 0,
              throttle: 0.05,
              phase: 'parked',
              originId: airport.id,
              destId: s.destAirportId,
              targetLat: s.targetLat,
              targetLon: s.targetLon,
              runwayEndId: runway.id,
              standNodeId: stand.id,
              cruiseAltM: s.cruiseAltM,
            });
            const baseDwell = 4 + (ac.id % 3) * 1.5;
            if (s.dwellS !== undefined) ac.phaseTime = baseDwell - s.dwellS;
            this.items.push(ac);
            this.spawnedKeys.set(s.flightKey, ctx.simTimeS);
            terminalCount++;
            continue;
          }

          if (s.phase === 'takeoff') {
            if (groundDistM(ctx.player, s) < 300 || !this.runways.canStartTakeoff(runway, this.items, ctx.player)) continue;
            const ac = this.createAircraft(s.profile, {
              flightKey: s.flightKey,
              callsign: s.callsign,
              insigniaId,
              strobePhase: s.strobePhase,
              lat: s.lat,
              lon: s.lon,
              altM: s.altM + gearH,
              headingDeg: s.headingDeg,
              speedMs: s.speedMs,
              gear: 1,
              flaps: 0.5,
              throttle: 1,
              phase: 'takeoff',
              originId: airport.id,
              destId: s.destAirportId,
              targetLat: s.targetLat,
              targetLon: s.targetLon,
              runwayEndId: runway.id,
              cruiseAltM: s.cruiseAltM,
            });
            this.items.push(ac);
            this.spawnedKeys.set(s.flightKey, ctx.simTimeS);
            terminalCount++;
            continue;
          }

          if (s.phase === 'approach') {
            if (groundDistM(ctx.player, s) < 500) continue;
            const dist = s.distFromThrM ?? 8000;
            const ac = this.createAircraft(s.profile, {
              flightKey: s.flightKey,
              callsign: s.callsign,
              insigniaId,
              strobePhase: s.strobePhase,
              lat: s.lat,
              lon: s.lon,
              altM: s.altM + gearH,
              headingDeg: s.headingDeg,
              pitchDeg: -2.5,
              speedMs: s.speedMs,
              gear: dist < 6000 ? 1 : 0,
              flaps: dist < 7500 ? 0.7 : 0,
              throttle: 0.35,
              phase: 'approach',
              destId: airport.id,
              runwayEndId: runway.id,
              cruiseAltM: s.cruiseAltM,
            });
            if (!this.runways.canContinueApproach(runway, ac, this.items, ctx.player)) continue;
            this.items.push(ac);
            this.spawnedKeys.set(s.flightKey, ctx.simTimeS);
            terminalCount++;
            continue;
          }

          if (s.phase === 'climb') {
            if (groundDistM(ctx.player, s) < 400) continue;
            const agl = s.altM - (runway.elevM ?? 0);
            const ac = this.createAircraft(s.profile, {
              flightKey: s.flightKey,
              callsign: s.callsign,
              insigniaId,
              strobePhase: s.strobePhase,
              lat: s.lat,
              lon: s.lon,
              altM: s.altM + gearH,
              headingDeg: s.headingDeg,
              speedMs: s.speedMs,
              gear: agl > 80 ? 0 : 1,
              flaps: agl > 160 ? 0 : 0.5,
              throttle: 0.92,
              phase: 'climb',
              originId: airport.id,
              destId: s.destAirportId,
              targetLat: s.targetLat,
              targetLon: s.targetLon,
              runwayEndId: runway.id,
              cruiseAltM: s.cruiseAltM,
            });
            this.items.push(ac);
            this.spawnedKeys.set(s.flightKey, ctx.simTimeS);
            terminalCount++;
            continue;
          }

          if (s.phase === 'pattern') {
            if (groundDistM(ctx.player, s) < 400) continue;
            const ac = this.createAircraft(s.profile, {
              flightKey: s.flightKey,
              callsign: s.callsign,
              insigniaId,
              strobePhase: s.strobePhase,
              lat: s.lat,
              lon: s.lon,
              altM: s.altM,
              headingDeg: s.headingDeg,
              speedMs: s.speedMs,
              gear: 1,
              flaps: s.patternLeg === 'base' ? 0.5 : 0,
              throttle: 0.55,
              phase: 'pattern',
              patternLeg: s.patternLeg,
              patternSide: -1,
              destId: airport.id,
              runwayEndId: runway.id,
              touchAndGo: true,
              cruiseAltM: s.cruiseAltM,
            });
            this.items.push(ac);
            this.spawnedKeys.set(s.flightKey, ctx.simTimeS);
            terminalCount++;
          }
        }
      }
    }
  }

  private seedContrail(ac: TrafficAircraft, profile: TrafficProfile, elapsedS: number): void {
    if (!profile.contrail || ac.altM < CONTRAIL_MIN_ALT_M || elapsedS <= 2) return;
    const maxBackS = Math.min(elapsedS, 30);
    const count = Math.min(CONTRAIL_CAPACITY, Math.floor(maxBackS / CONTRAIL_SAMPLE_INTERVAL_S));
    const backHdg = norm360(ac.headingDeg + 180);
    for (let i = count; i >= 1; i--) {
      const age = i * CONTRAIL_SAMPLE_INTERVAL_S;
      const p = offsetLatLon(ac, backHdg, ac.speedMs * age);
      const slot = ac.contrail[ac.contrailHead];
      slot.lat = p.lat;
      slot.lon = p.lon;
      slot.altM = ac.altM;
      slot.age = age;
      ac.contrailHead = (ac.contrailHead + 1) % CONTRAIL_CAPACITY;
      if (ac.contrailCount < CONTRAIL_CAPACITY) ac.contrailCount++;
    }
  }

  private cruiseAltitude(profile: TrafficProfile, hdgDeg: number, floorElevM: number): number {
    const raw = profile.altMinM + this.rand() * (profile.altMaxM - profile.altMinM);
    // Semi-circular altitude separation: eastbound odd ~300m bands, westbound even ~300m bands.
    const band = Math.round(raw / 600) * 600 + (norm360(hdgDeg) < 180 ? 300 : 0);
    return Math.max(band, floorElevM + 650);
  }

  private pickEnrouteDestination(ac: TrafficAircraft, excludeAirportId?: string): void {
    const airports = this.airports.all();
    const candidates = airports.filter((a) => {
      if (a.id === excludeAirportId) return false;
      const d = groundDistM(ac, a);
      return d > 15000 && d < 90000;
    });
    if (candidates.length > 0) {
      const dest = candidates[Math.floor(this.rand() * candidates.length)];
      ac.destId = dest.id;
      ac.targetLat = dest.lat;
      ac.targetLon = dest.lon;
    }
  }

  private createAircraft(profile: TrafficProfile, init: Partial<TrafficAircraft> & { lat: number; lon: number; altM: number; headingDeg: number; phase: TrafficAircraft['phase'] }): TrafficAircraft {
    const id = this.nextId++;
    const cfg = AIRCRAFT[profile.aircraftId];
    const insignia = init.insigniaId !== undefined
      ? init.insigniaId
      : cfg.insignia?.length
        ? cfg.insignia[Math.floor(this.rand() * cfg.insignia.length)].id
        : undefined;
    const callsign = init.callsign ?? this.makeCallsign(profile.role, id);
    const contrail: TrafficAircraft['contrail'] = Array.from({ length: CONTRAIL_CAPACITY }, () => ({
      lat: 0,
      lon: 0,
      altM: 0,
      age: 0,
    }));

    return {
      id,
      flightKey: init.flightKey,
      callsign,
      aircraftId: profile.aircraftId,
      insigniaId: insignia,
      role: profile.role,
      lat: init.lat,
      lon: init.lon,
      altM: init.altM,
      headingDeg: norm360(init.headingDeg),
      pitchDeg: init.pitchDeg ?? 0,
      rollDeg: init.rollDeg ?? 0,
      speedMs: init.speedMs ?? profile.cruiseSpeedMs,
      climbRateMs: init.climbRateMs ?? 0,
      yawRateDegS: 0,
      gear: init.gear ?? 0,
      flaps: init.flaps ?? 0,
      throttle: init.throttle ?? 0.65,
      lights: {
        nav: true,
        beacon: true,
        strobe: init.phase !== 'parked' && init.phase !== 'taxi_out' && init.phase !== 'taxi_in',
        landing: init.phase === 'takeoff' || init.phase === 'approach' || init.phase === 'flare' || init.phase === 'rollout' || init.phase === 'go_around',
      },
      strobePhase: init.strobePhase ?? this.rand(),
      phase: init.phase,
      phaseTime: 0,
      originId: init.originId,
      destId: init.destId,
      cruiseAltM: init.cruiseAltM ?? init.altM,
      targetLat: init.targetLat,
      targetLon: init.targetLon,
      runwayEndId: init.runwayEndId,
      patternLeg: init.patternLeg,
      patternSide: init.patternSide,
      touchAndGo: init.touchAndGo,
      groundRoute: init.groundRoute,
      standNodeId: init.standNodeId,
      destroyed: false,
      fadeOut: init.fadeOut,
      contrail,
      contrailHead: 0,
      contrailCount: 0,
      contrailTimer: 0,
      pos: vec3.create(),
      vel: vec3.create(),
      quat: quat.create(),
      distM: 0,
    };
  }

  private makeCallsign(role: TrafficRole, id: number): string {
    const n = 100 + ((id * 73 + Math.floor(this.rand() * 899)) % 899);
    switch (role) {
      case 'bizjet': return `LJ${n}`;
      case 'regional': return `AT${n}`;
      case 'heavy': return `UR${82000 + (id % 99)}`;
      case 'fighter': return `AF${n}`;
      case 'warbird': return `NX${n}`;
      default: return `N${n}C`;
    }
  }

  private stepAircraft(ac: TrafficAircraft, dt: number, ctx: AirTrafficUpdateContext): void {
    const profile = PROFILE_BY_ID.get(ac.aircraftId)!;
    const dyn = trafficDynamics(ac.aircraftId);
    const gearH = AIRCRAFT[ac.aircraftId].gearHeight;
    ac.phaseTime += dt;

    if (ac.fadeOut !== undefined) {
      ac.fadeOut -= dt;
    }

    const rwy = ac.runwayEndId ? this.airports.runway(ac.runwayEndId) : undefined;
    const destAirport = ac.destId ? this.airports.get(ac.destId) : undefined;
    const originAirport = ac.originId ? this.airports.get(ac.originId) : undefined;

    switch (ac.phase) {
      case 'parked': {
        ac.speedMs = 0;
        ac.pitchDeg = 0;
        ac.rollDeg = 0;
        ac.yawRateDegS = 0;
        ac.yieldTimer = 0;
        ac.lights.strobe = false;
        ac.lights.landing = false;
        ac.lights.nav = ctx.lightsOn || ac.phaseTime > 1;
        const dwellS = 4 + (ac.id % 3) * 1.5;
        if (ac.phaseTime > dwellS && originAirport?.ground && rwy && ac.standNodeId) {
          const hold = originAirport.ground.holdShortFor(rwy.id);
          const legs = hold ? originAirport.ground.route(ac.standNodeId, hold.id) : null;
          if (hold && legs && legs.length > 0) {
            const firstWp = legs[0].points.find((p) => groundDistM(ac, p) > 8);
            ac.pushbackRemainingM = firstWp && Math.abs(angDiff(bearingDeg(ac, firstWp), ac.headingDeg)) > 110 ? 16 : undefined;
            ac.groundRoute = { legs, legIdx: 0, ptIdx: 0, targetNodeId: hold.id };
            ac.standNodeId = undefined;
            this.enterPhase(ac, 'taxi_out');
          } else {
            this.enterPhase(ac, 'holding_short');
          }
        }
        break;
      }

      case 'taxi_out': {
        ac.lights.strobe = false;
        ac.lights.landing = false;
        if (ac.pushbackRemainingM && ac.pushbackRemainingM > 0) {
          const targetSpd = ac.pushbackRemainingM < 3 ? -0.4 : -dyn.pushbackSpeedMs;
          const speedDelta = targetSpd - ac.speedMs;
          const maxStep = speedDelta < 0 ? dyn.taxiAccelMs2 * 0.5 * dt : dyn.taxiDecelMs2 * 0.7 * dt;
          ac.speedMs += clamp(speedDelta, -maxStep, maxStep);

          const firstWp = ac.groundRoute?.legs[0]?.points.find((p) => groundDistM(ac, p) > 6);
          if (firstWp) {
            const targetHdg = bearingDeg(ac, firstWp);
            const rawDiff = angDiff(targetHdg, ac.headingDeg);
            const diff = Math.abs(rawDiff) < 0.25 ? 0 : rawDiff;
            const speedGate = clamp(Math.abs(ac.speedMs) / 1.0, 0, 1);
            const maxRate = dyn.maxGroundYawRateDegS * 0.8 * speedGate;
            const desiredRate = clamp(diff * 0.9, -maxRate, maxRate);
            const curRate = ac.yawRateDegS ?? 0;
            ac.yawRateDegS = curRate + clamp(desiredRate - curRate, -dyn.groundYawAccelDegS2 * dt, dyn.groundYawAccelDegS2 * dt);
            ac.headingDeg = norm360(ac.headingDeg + ac.yawRateDegS * dt);
          } else {
            const curRate = ac.yawRateDegS ?? 0;
            ac.yawRateDegS = curRate + clamp(-curRate, -dyn.groundYawAccelDegS2 * dt, dyn.groundYawAccelDegS2 * dt);
            ac.headingDeg = norm360(ac.headingDeg + ac.yawRateDegS * dt);
          }
          ac.altM = (rwy?.elevM ?? 0) + gearH;
          this.integrateGeo(ac, dt);
          ac.pushbackRemainingM -= Math.abs(ac.speedMs) * dt;
          if (ac.pushbackRemainingM <= 0.2) {
            ac.pushbackRemainingM = undefined;
          }
          break;
        }
        if (!ac.groundRoute || this.followGroundRoute(ac, ac.groundRoute, dt, rwy, gearH, ctx)) {
          ac.groundRoute = undefined;
          ac.yieldTimer = 0;
          this.enterPhase(ac, 'holding_short');
        }
        break;
      }

      case 'holding_short': {
        ac.speedMs = Math.max(0, ac.speedMs - dyn.holdDecelMs2 * dt);
        const curRate = ac.yawRateDegS ?? 0;
        ac.yawRateDegS = curRate + clamp(-curRate, -dyn.groundYawAccelDegS2 * dt, dyn.groundYawAccelDegS2 * dt);
        ac.headingDeg = norm360(ac.headingDeg + ac.yawRateDegS * dt);
        if (ac.speedMs > 0.05) this.integrateGeo(ac, dt);
        ac.rollDeg = 0;
        ac.yieldTimer = 0;
        if (rwy && this.runways.canStartTakeoff(rwy, this.items, ctx.player, ac.id)) {
          ac.lights.strobe = true;
          ac.lights.landing = true;
          this.enterPhase(ac, 'lineup');
        }
        break;
      }

      case 'lineup': {
        if (!rwy) {
          this.enterPhase(ac, 'takeoff');
          break;
        }
        const loc = runwayLocalCoords(rwy, ac, ac.altM);
        const aimAlong = clamp(Math.max(45, loc.alongM + Math.max(35, dyn.minTurnRadiusM * 2)), 45, Math.min(260, rwy.lenM * 0.35));
        const aimPt = offsetLatLon(rwy.threshold, rwy.courseDeg, aimAlong);
        const brg = bearingDeg(ac, aimPt);
        const lineupSpd = Math.min(5.5, 4.5 * dyn.taxiSpeedScale + 1.5);
        const maxSpd = this.groundSpeedLimit(ac, lineupSpd, dt, rwy.elevM ?? 0, ctx);
        this.steerGround(ac, brg, maxSpd, dt, (rwy.elevM ?? 0) + gearH, maxSpd === 0);
        if ((Math.abs(angDiff(rwy.courseDeg, ac.headingDeg)) < 8 && (Math.abs(loc.crossM) < 12 || loc.alongM > 140)) || ac.phaseTime > 35) {
          this.pickEnrouteDestination(ac, rwy.airportId);
          this.enterPhase(ac, 'takeoff');
        }
        break;
      }

      case 'takeoff': {
        const floor = (rwy?.elevM ?? Math.max(0, ctx.groundAt(ac) ?? 0)) + gearH;
        const hdg = rwy?.courseDeg ?? ac.headingDeg;
        const hdgErr = angDiff(hdg, ac.headingDeg);
        const maxRate = dyn.maxGroundYawRateDegS;
        const desiredRate = clamp(hdgErr * 1.4, -maxRate, maxRate);
        const curRate = ac.yawRateDegS ?? 0;
        ac.yawRateDegS = curRate + clamp(desiredRate - curRate, -dyn.groundYawAccelDegS2 * dt, dyn.groundYawAccelDegS2 * dt);
        ac.headingDeg = norm360(ac.headingDeg + ac.yawRateDegS * dt);
        ac.rollDeg = 0;
        ac.throttle = 1;
        ac.lights.strobe = true;
        ac.lights.landing = true;
        const spool = clamp(0.25 + 0.75 * (ac.phaseTime / dyn.takeoffSpoolS), 0.25, 1);
        ac.speedMs = Math.min(profile.vRotMs + 14, ac.speedMs + profile.takeoffAccelMs2 * spool * dt);

        if (ac.speedMs >= profile.vRotMs) {
          ac.pitchDeg = Math.min(11, ac.pitchDeg + dyn.pitchRateDegS * 0.7 * dt);
          ac.climbRateMs = Math.max(0, (ac.speedMs - profile.vRotMs) * 0.65 + 2.5);
          ac.altM += ac.climbRateMs * dt;
        } else {
          ac.altM = floor;
          ac.pitchDeg = 0;
          ac.climbRateMs = 0;
        }
        this.integrateGeo(ac, dt);
        if (ac.altM > floor + 3) {
          ac.yawRateDegS = 0;
          this.enterPhase(ac, 'climb');
        }
        break;
      }

      case 'climb': {
        const rwyElev = rwy?.elevM ?? 0;
        const agl = ac.altM - rwyElev;
        ac.throttle = 0.92;
        if (agl > 45) ac.gear = Math.max(0, ac.gear - dt / 4);
        if (agl > 150) ac.flaps = Math.max(0, ac.flaps - dt / 4);
        if (agl > 500) ac.lights.landing = false;

        let targetHdg = rwy?.courseDeg ?? ac.headingDeg;
        if (agl > 250 && ac.touchAndGo && rwy && profile.canPattern) {
          // Enter left-hand VFR circuit from climb-out.
          ac.patternLeg = 'upwind';
          ac.patternSide = -1;
          this.enterPhase(ac, 'pattern');
          break;
        }
        if (agl > 350 && ac.targetLat !== undefined && ac.targetLon !== undefined) {
          targetHdg = bearingDeg(ac, { lat: ac.targetLat, lon: ac.targetLon });
        }

        const targetSpeed = agl < 1000 ? Math.min(profile.cruiseSpeedMs, profile.vRotMs * 1.45) : profile.cruiseSpeedMs;
        ac.speedMs += clamp(targetSpeed - ac.speedMs, -dyn.airDecelMs2 * dt, dyn.airAccelMs2 * dt);
        const climb = Math.min(profile.climbRateMs, Math.max(2, (ac.cruiseAltM - ac.altM) * 0.08));
        this.stepAirborne(ac, targetHdg, climb, profile.maxBankDeg, dt);

        if (ac.altM >= ac.cruiseAltM - 15) {
          ac.altM = ac.cruiseAltM;
          this.enterPhase(ac, 'cruise');
        }
        break;
      }

      case 'cruise':
      case 'descent': {
        ac.gear = 0;
        ac.flaps = 0;
        ac.throttle = 0.72;
        ac.lights.landing = false;
        ac.lights.strobe = true;

        if (ac.targetLat === undefined || ac.targetLon === undefined) {
          const wp = offsetLatLon(ac, ac.headingDeg, 120000);
          ac.targetLat = wp.lat;
          ac.targetLon = wp.lon;
        }

        const targetPos: LatLon = { lat: ac.targetLat, lon: ac.targetLon };
        const distToTarget = groundDistM(ac, targetPos);
        const targetHdg = bearingDeg(ac, targetPos);

        // Check if approaching a ready destination airport that fits this aircraft.
        if (destAirport && distToTarget < 24000 && this.stats.terminal < this.maxTerminal) {
          const activeRwy = this.airports.activeRunwayEnd(destAirport, ctx.windFromDeg, profile.minRunwayM);
          if (activeRwy && activeRwy.elevM !== undefined) {
            const loc = runwayLocalCoords(activeRwy, ac, ac.altM);
            if (loc.alongM < -4000 && Math.abs(loc.crossM) < 8000) {
              ac.runwayEndId = activeRwy.id;
              this.enterPhase(ac, 'approach');
              break;
            }
            if (ac.phase === 'cruise') {
              ac.phase = 'descent';
            }
          }
        }

        // If reached non-airport waypoint or passed target, extend leg smoothly.
        if (distToTarget < 4000) {
          const next = offsetLatLon(ac, ac.headingDeg + (this.rand() - 0.5) * 40, 120000);
          ac.targetLat = next.lat;
          ac.targetLon = next.lon;
          ac.destId = undefined;
        }

        const terrainH = Math.max(0, ctx.groundAt(ac) ?? 0);
        const desiredAlt = ac.phase === 'descent' && destAirport?.runways[0]?.elevM !== undefined
          ? Math.max(terrainH + 600, destAirport.runways[0].elevM + 1100)
          : Math.max(ac.cruiseAltM, terrainH + 650);
        const altErr = desiredAlt - ac.altM;
        const climb = clamp(altErr * 0.12, -10, profile.climbRateMs * 0.7);
        ac.speedMs += clamp(profile.cruiseSpeedMs - ac.speedMs, -dyn.airDecelMs2 * dt, dyn.airAccelMs2 * dt);
        this.stepAirborne(ac, targetHdg, climb, profile.maxBankDeg, dt);
        break;
      }

      case 'pattern': {
        if (!rwy || rwy.elevM === undefined) {
          this.enterPhase(ac, 'cruise');
          break;
        }
        const side = ac.patternSide ?? -1;
        const leg: PatternLeg = ac.patternLeg ?? 'downwind';
        const patAlt = rwy.elevM + 350;
        const patSpeed = Math.max(profile.vAppMs + 8, profile.cruiseSpeedMs * 0.78);
        ac.speedMs += clamp(patSpeed - ac.speedMs, -dyn.airDecelMs2 * dt, dyn.airAccelMs2 * dt);
        ac.gear = 1;
        ac.flaps = leg === 'base' ? 0.5 : 0;
        ac.lights.landing = true;

        const loc = runwayLocalCoords(rwy, ac, ac.altM);
        let desiredHdg = rwy.courseDeg;
        const abeamOffset = side * 1800;

        if (leg === 'upwind') {
          desiredHdg = rwy.courseDeg;
          if (loc.alongM > rwy.lenM + 1000 && ac.altM >= rwy.elevM + 260) {
            ac.patternLeg = 'crosswind';
          }
        } else if (leg === 'crosswind') {
          desiredHdg = norm360(rwy.courseDeg + side * 90);
          if (Math.abs(loc.crossM - abeamOffset) < 450 || side * loc.crossM > 1400) {
            ac.patternLeg = 'downwind';
          }
        } else if (leg === 'downwind') {
          const crossErr = loc.crossM - abeamOffset;
          desiredHdg = norm360(rwy.courseDeg + 180 + clamp(side * crossErr * 0.02, -20, 20));
          if (loc.alongM < -2400) {
            ac.patternLeg = 'base';
          }
        } else {
          // base leg turning toward 3.5 km final intercept
          const finalFix = offsetLatLon(rwy.threshold, norm360(rwy.courseDeg + 180), 3200);
          desiredHdg = bearingDeg(ac, finalFix);
          if (Math.abs(loc.crossM) < 450 || groundDistM(ac, finalFix) < 600) {
            this.enterPhase(ac, 'approach');
            break;
          }
        }

        const climb = clamp((patAlt - ac.altM) * 0.25, -4, profile.climbRateMs);
        this.stepAirborne(ac, desiredHdg, climb, profile.maxBankDeg, dt);
        break;
      }

      case 'approach': {
        if (!rwy || rwy.elevM === undefined) {
          this.enterPhase(ac, 'cruise');
          break;
        }
        const loc = runwayLocalCoords(rwy, ac, ac.altM);
        const distToAim = -loc.alongM + AIM_POINT_M;
        const targetAlt = rwy.elevM + gearH + Math.max(0, distToAim) * GLIDE_TAN;

        if (distToAim < 6500) ac.gear = Math.min(1, ac.gear + dt / 4);
        if (distToAim < 8000) ac.flaps = Math.min(1, ac.flaps + dt / 4);
        ac.lights.landing = true;
        ac.lights.strobe = true;
        ac.throttle = 0.35;

        // Separation check on final inside 3500 m.
        if (distToAim < 3500 && distToAim > 150 && !this.runways.canContinueApproach(rwy, ac, this.items, ctx.player)) {
          this.enterPhase(ac, 'go_around');
          break;
        }

        // Missed approach if already past aim point while too high.
        if (loc.alongM > 600 && loc.aglM > 35) {
          this.enterPhase(ac, 'go_around');
          break;
        }

        const interceptDeg = clamp(-loc.crossM * 0.05, -32, 32);
        const targetHdg = norm360(rwy.courseDeg + interceptDeg);
        const targetSpeed = distToAim < 3000 ? profile.vAppMs : profile.vAppMs + 14;
        ac.speedMs += clamp(targetSpeed - ac.speedMs, -dyn.airDecelMs2 * dt, dyn.airAccelMs2 * dt);

        const desiredSink = -ac.speedMs * GLIDE_TAN;
        const altErr = targetAlt - ac.altM;
        const climb = clamp(desiredSink + altErr * 0.3, -12, 5);
        this.stepAirborne(ac, targetHdg, climb, 22, dt);

        if (loc.aglM <= gearH + 16 && distToAim < 650 && loc.alongM > -450) {
          this.enterPhase(ac, 'flare');
        }
        break;
      }

      case 'flare': {
        if (!rwy || rwy.elevM === undefined) {
          this.enterPhase(ac, 'go_around');
          break;
        }
        const floor = rwy.elevM + gearH;
        const loc = runwayLocalCoords(rwy, ac, ac.altM);
        const targetHdg = norm360(rwy.courseDeg + clamp(-loc.crossM * 0.04, -12, 12));
        ac.speedMs = Math.max(profile.vAppMs * 0.85, ac.speedMs - 2.2 * dt);
        ac.throttle = 0.05;
        const flarePitch = clamp(ac.pitchDeg + dyn.pitchRateDegS * 0.45 * dt, -1, 4.5);
        this.stepAirborne(ac, targetHdg, clamp(-0.9, -1.8, 0.2), 10, dt, flarePitch);

        if (ac.altM <= floor) {
          ac.altM = floor;
          ac.climbRateMs = 0;
          if (ac.touchAndGo) {
            this.enterPhase(ac, 'takeoff');
          } else {
            this.enterPhase(ac, 'rollout');
          }
        }
        break;
      }

      case 'rollout': {
        if (!rwy || rwy.elevM === undefined) {
          ac.fadeOut = 1;
          break;
        }
        const floor = rwy.elevM + gearH;
        ac.altM = floor;
        ac.climbRateMs = 0;
        ac.rollDeg += clamp(-ac.rollDeg, -dyn.rollRateDegS * dt, dyn.rollRateDegS * dt);
        ac.pitchDeg = Math.max(0, ac.pitchDeg - dyn.pitchRateDegS * 0.5 * dt);
        ac.throttle = 0.05;
        const loc = runwayLocalCoords(rwy, ac, ac.altM);
        const targetHdg = norm360(rwy.courseDeg + clamp(-loc.crossM * 0.05, -10, 10));
        const hdgErr = angDiff(targetHdg, ac.headingDeg);
        const desiredRate = clamp(hdgErr * 1.2, -dyn.maxGroundYawRateDegS, dyn.maxGroundYawRateDegS);
        const curRate = ac.yawRateDegS ?? 0;
        ac.yawRateDegS = curRate + clamp(desiredRate - curRate, -dyn.groundYawAccelDegS2 * dt, dyn.groundYawAccelDegS2 * dt);
        ac.headingDeg = norm360(ac.headingDeg + ac.yawRateDegS * dt);
        const brakeFactor = clamp(0.45 + 0.55 * (ac.phaseTime / 1.5), 0.45, 1.0);
        ac.speedMs = Math.max(0, ac.speedMs - profile.rolloutDecelMs2 * brakeFactor * dt);
        this.integrateGeo(ac, dt);

        if (ac.speedMs <= 9) {
          const airport = this.airports.get(rwy.airportId);
          // Level 3 hook: if airport has a ground taxiway network, taxi to a stand.
          if (airport?.ground) {
            const wingSpan = AIRCRAFT[profile.aircraftId].wingSpan;
            const exit = airport.ground.exitFor(rwy.id, loc.alongM);
            const stands = airport.ground.stands();
            const occupied = new Set(this.items.map((a) => a.standNodeId).filter((s): s is string => !!s));
            const stand = stands.find((s) => !occupied.has(s.id) && (s.maxWingspanM ?? 100) >= wingSpan)
              ?? stands.find((s) => (s.maxWingspanM ?? 100) >= wingSpan);
            const legs = exit && stand ? airport.ground.route(exit.id, stand.id) : null;
            if (exit && stand && legs && legs.length > 0) {
              ac.groundRoute = { legs, legIdx: 0, ptIdx: 0, targetNodeId: stand.id };
              ac.standNodeId = stand.id;
              ac.lights.landing = false;
              this.enterPhase(ac, 'taxi_in');
              break;
            }
          }
          // Level 2 fallback: roll clear to stop and fade out cleanly.
          if (ac.speedMs <= 0.5 && ac.fadeOut === undefined) {
            ac.lights.landing = false;
            ac.lights.strobe = false;
            ac.fadeOut = 4;
          }
        }
        break;
      }

      case 'taxi_in': {
        ac.lights.landing = false;
        ac.lights.strobe = false;
        if (!ac.groundRoute || this.followGroundRoute(ac, ac.groundRoute, dt, rwy, gearH, ctx)) {
          ac.groundRoute = undefined;
          ac.yieldTimer = 0;
          ac.speedMs = 0;
          this.enterPhase(ac, 'parked');
        }
        break;
      }

      case 'go_around': {
        const rwyElev = rwy?.elevM ?? 0;
        const agl = ac.altM - rwyElev;
        ac.throttle = 1;
        ac.lights.landing = true;
        ac.lights.strobe = true;
        if (agl > 50) ac.gear = Math.max(0, ac.gear - dt / 4);
        if (agl > 140) ac.flaps = Math.max(0, ac.flaps - dt / 4);
        const hdg = rwy?.courseDeg ?? ac.headingDeg;
        ac.speedMs += clamp(profile.vRotMs * 1.4 - ac.speedMs, -dyn.airDecelMs2 * dt, dyn.airAccelMs2 * dt);
        this.stepAirborne(ac, hdg, profile.climbRateMs, 20, dt);

        if (agl > 400) {
          if (profile.canPattern && rwy) {
            ac.patternLeg = 'crosswind';
            ac.patternSide = -1;
            this.enterPhase(ac, 'pattern');
          } else {
            this.pickEnrouteDestination(ac, rwy?.airportId);
            this.enterPhase(ac, 'climb');
          }
        }
        break;
      }
    }

    this.stepContrail(ac, profile, dt);
  }

  private enterPhase(ac: TrafficAircraft, phase: TrafficAircraft['phase']): void {
    ac.phase = phase;
    ac.phaseTime = 0;
  }

  private stepAirborne(
    ac: TrafficAircraft,
    targetHdg: number,
    climbRateMs: number,
    maxBankDeg: number,
    dt: number,
    pitchOverrideDeg?: number,
  ): void {
    const dyn = trafficDynamics(ac.aircraftId);
    const hdgDiff = angDiff(targetHdg, ac.headingDeg);
    const bankGain = 1.0 + 0.35 * (1 - dyn.heaviness);
    const targetRoll = clamp(hdgDiff * bankGain, -maxBankDeg, maxBankDeg);
    ac.rollDeg += clamp(targetRoll - ac.rollDeg, -dyn.rollRateDegS * dt, dyn.rollRateDegS * dt);

    const omegaRad = (G0 * Math.tan(ac.rollDeg * D2R)) / Math.max(ac.speedMs, 25);
    ac.headingDeg = norm360(ac.headingDeg + omegaRad * R2D * dt);

    ac.climbRateMs = climbRateMs;
    const targetPitch = pitchOverrideDeg ?? Math.atan2(climbRateMs, Math.max(ac.speedMs, 25)) * R2D;
    ac.pitchDeg += clamp(targetPitch - ac.pitchDeg, -dyn.pitchRateDegS * dt, dyn.pitchRateDegS * dt);
    ac.altM += climbRateMs * dt;
    this.integrateGeo(ac, dt);
  }

  private integrateGeo(ac: TrafficAircraft, dt: number): void {
    const vHoriz = ac.speedMs * Math.cos(ac.pitchDeg * D2R);
    const dn = Math.cos(ac.headingDeg * D2R) * vHoriz * dt;
    const de = Math.sin(ac.headingDeg * D2R) * vHoriz * dt;
    ac.lat = clamp(ac.lat + dn / 111320, -85, 85);
    ac.lon += de / (111320 * Math.max(0.2, Math.cos(ac.lat * D2R)));
  }

  private steerGround(
    ac: TrafficAircraft,
    targetHdg: number,
    targetSpeed: number,
    dt: number,
    altM: number,
    firmBrake = false,
  ): void {
    const dyn = trafficDynamics(ac.aircraftId);
    const speedAbs = Math.abs(ac.speedMs);
    const radiusRate = (speedAbs / dyn.minTurnRadiusM) * R2D;
    const speedGate = clamp(speedAbs / 1.2, 0, 1);
    const maxYawRate = Math.min(dyn.maxGroundYawRateDegS, Math.max(radiusRate, 6 * speedGate));

    const rawDiff = angDiff(targetHdg, ac.headingDeg);
    const diff = Math.abs(rawDiff) < 0.25 ? 0 : rawDiff;
    const desiredYawRate = clamp(diff * (1.1 + 0.3 * (1 - dyn.heaviness)), -maxYawRate, maxYawRate);
    const curRate = ac.yawRateDegS ?? 0;
    ac.yawRateDegS = curRate + clamp(
      desiredYawRate - curRate,
      -dyn.groundYawAccelDegS2 * dt,
      dyn.groundYawAccelDegS2 * dt,
    );
    ac.headingDeg = norm360(ac.headingDeg + ac.yawRateDegS * dt);
    ac.rollDeg = 0;
    ac.pitchDeg = 0;
    ac.climbRateMs = 0;
    ac.altM = altM;

    const turnScale = Math.max(0.28, 1 - Math.abs(rawDiff) / 115);
    const maxDecel = firmBrake ? dyn.holdDecelMs2 : dyn.taxiDecelMs2;
    ac.speedMs += clamp(targetSpeed * turnScale - ac.speedMs, -maxDecel * dt, dyn.taxiAccelMs2 * dt);
    this.integrateGeo(ac, dt);
  }

  /** Resolves ground spacing, head-on yielding, and deadlock recovery during taxi/lineup. */
  private groundSpeedLimit(
    ac: TrafficAircraft,
    desiredSpeed: number,
    dt: number,
    elevM: number,
    ctx: AirTrafficUpdateContext,
  ): number {
    const spanA = AIRCRAFT[ac.aircraftId].wingSpan;
    let action: 'hold' | 'yield' | 'crawl' | null = null;

    const checkOther = (
      otherLat: number,
      otherLon: number,
      otherHdg: number,
      otherSpan: number,
      otherPhase: TrafficAircraft['phase'] | 'player',
      otherId: number,
      otherSpeed: number,
    ): void => {
      const sepM = (spanA + otherSpan) * 0.75 + 22;
      const d = groundDistM(ac, { lat: otherLat, lon: otherLon });
      if (d > sepM * 1.25) return;
      const relBrg = Math.abs(angDiff(bearingDeg(ac, { lat: otherLat, lon: otherLon }), ac.headingDeg));
      if (relBrg > 45) return;

      const hdgDiff = Math.abs(angDiff(otherHdg, ac.headingDeg));
      if (hdgDiff < 110) {
        if (d <= sepM) action = 'hold';
        return;
      }
      // Head-on conflict
      if (otherPhase === 'parked' || otherPhase === 'holding_short' || otherPhase === 'player') {
        if (d <= sepM) action = 'hold';
        return;
      }
      const selfPriority = ac.phase === 'taxi_in' ? 2 : 1;
      const otherPriority = otherPhase === 'taxi_in' ? 2 : 1;
      const selfWins = selfPriority !== otherPriority ? selfPriority > otherPriority : ac.id < otherId;
      if (!selfWins) {
        if (action !== 'hold') action = 'yield';
      } else if (d < sepM * 0.7 && otherSpeed < 1) {
        // Priority aircraft passes a yielding aircraft slowly on single-lane taxiways.
        action ??= 'crawl';
      }
    };

    for (const other of this.items) {
      if (other.destroyed || other.id === ac.id) continue;
      if (other.phase !== 'parked' && other.phase !== 'taxi_out' && other.phase !== 'holding_short' && other.phase !== 'lineup' && other.phase !== 'taxi_in') {
        continue;
      }
      checkOther(other.lat, other.lon, other.headingDeg, AIRCRAFT[other.aircraftId].wingSpan, other.phase, other.id, other.speedMs);
    }

    if (ctx.player.onGround || ctx.player.altM - elevM < 25) {
      checkOther(ctx.player.lat, ctx.player.lon, ctx.player.headingDeg, 20, 'player', -1, ctx.player.speedMs);
    }

    if (!action) {
      ac.yieldTimer = 0;
      return desiredSpeed;
    }
    if (action === 'crawl') return Math.min(desiredSpeed, 3.0);
    ac.yieldTimer = (ac.yieldTimer ?? 0) + dt;
    if (ac.yieldTimer > 10) {
      // Deadlock recovery after 10 s of waiting: crawl through cleanly.
      return Math.min(desiredSpeed, 2.5);
    }
    return 0;
  }

  /** Returns true when the ground route is completed. Uses pure-pursuit lookahead and corner/stop speed planning. */
  private followGroundRoute(
    ac: TrafficAircraft,
    route: GroundRouteState,
    dt: number,
    rwy: RunwayEnd | undefined,
    gearH: number,
    ctx: AirTrafficUpdateContext,
  ): boolean {
    const dyn = trafficDynamics(ac.aircraftId);
    const cfg = AIRCRAFT[ac.aircraftId];
    const elevM = rwy?.elevM ?? 0;
    const captureM = clamp(Math.max(6, Math.abs(ac.speedMs) * 0.9), 6, 11);

    while (route.legIdx < route.legs.length) {
      const leg = route.legs[route.legIdx];
      if (route.ptIdx >= leg.points.length) {
        route.legIdx++;
        route.ptIdx = 0;
        continue;
      }
      // Hold short before entering an active runway leg if the strip is occupied.
      if (leg.onRunway && route.ptIdx === 0 && rwy && !this.runways.canStartTakeoff(rwy, this.items, ctx.player, ac.id)) {
        ac.speedMs = Math.max(0, ac.speedMs - dyn.holdDecelMs2 * dt);
        const curRate = ac.yawRateDegS ?? 0;
        ac.yawRateDegS = curRate + clamp(-curRate, -dyn.groundYawAccelDegS2 * dt, dyn.groundYawAccelDegS2 * dt);
        ac.headingDeg = norm360(ac.headingDeg + ac.yawRateDegS * dt);
        if (ac.speedMs > 0.05) this.integrateGeo(ac, dt);
        return false;
      }
      const wp = leg.points[route.ptIdx];
      const dist = groundDistM(ac, wp);
      let passed = false;
      if (route.ptIdx > 0 && dist < 24) {
        const prevWp = leg.points[route.ptIdx - 1];
        const [segE, segN] = latLonToEnu(prevWp, wp.lat, wp.lon, 0);
        const [relE, relN] = latLonToEnu(wp, ac.lat, ac.lon, 0);
        if (segE * relE + segN * relN >= 0) passed = true;
      }
      if (dist < captureM || passed) {
        route.ptIdx++;
        continue;
      }
      break;
    }

    if (route.legIdx >= route.legs.length) return true;

    const activeLeg = route.legs[route.legIdx];
    const origin: LatLon = { lat: ac.lat, lon: ac.lon };
    const poly: LatLon[] = [origin];
    let totalDist = 0;
    let mustStopAtEnd = true;

    const appendPoint = (pt: LatLon): boolean => {
      const prev = poly[poly.length - 1];
      const d = groundDistM(prev, pt);
      if (d < 0.25) return true;
      poly.push(pt);
      totalDist += d;
      return totalDist < 150;
    };

    let keepGoing = true;
    for (let p = route.ptIdx; p < activeLeg.points.length && keepGoing; p++) {
      keepGoing = appendPoint(activeLeg.points[p]);
    }
    if (keepGoing) {
      let stoppedEarly = false;
      for (let li = route.legIdx + 1; li < route.legs.length && keepGoing; li++) {
        const nextLeg = route.legs[li];
        if (nextLeg.onRunway && rwy && !this.runways.canStartTakeoff(rwy, this.items, ctx.player, ac.id)) {
          stoppedEarly = true;
          break;
        }
        for (let p = 0; p < nextLeg.points.length && keepGoing; p++) {
          keepGoing = appendPoint(nextLeg.points[p]);
        }
      }
      if (!stoppedEarly && !keepGoing) mustStopAtEnd = false;
    } else {
      mustStopAtEnd = false;
    }

    if (poly.length < 2) return true;

    // Pure-pursuit aim point interpolated along the upcoming polyline.
    const lookaheadM = clamp(Math.max(14, cfg.wingSpan * 0.65, Math.abs(ac.speedMs) * 2.2), 14, 42);
    let aimPt: LatLon = poly[poly.length - 1];
    let accum = 0;
    for (let i = 1; i < poly.length; i++) {
      const prev = poly[i - 1];
      const cur = poly[i];
      const segLen = groundDistM(prev, cur);
      if (accum + segLen >= lookaheadM && segLen > 1e-3) {
        const frac = (lookaheadM - accum) / segLen;
        aimPt = {
          lat: prev.lat + (cur.lat - prev.lat) * frac,
          lon: prev.lon + (cur.lon - prev.lon) * frac,
        };
        break;
      }
      accum += segLen;
    }

    // Plan ground speed for upcoming corners and route end.
    let plannedSpeed = Math.min(activeLeg.maxSpeedMs * dyn.taxiSpeedScale, activeLeg.maxSpeedMs);
    let dAhead = 0;
    for (let k = 1; k < poly.length - 1; k++) {
      const pPrev = poly[k - 1];
      const pCur = poly[k];
      const pNext = poly[k + 1];
      const [inE, inN] = latLonToEnu(pPrev, pCur.lat, pCur.lon, 0);
      const [outE, outN] = latLonToEnu(pCur, pNext.lat, pNext.lon, 0);
      const inLen = Math.hypot(inE, inN);
      const outLen = Math.hypot(outE, outN);
      dAhead += inLen;
      if (inLen > 1e-3 && outLen > 1e-3) {
        const dot = clamp((inE * outE + inN * outN) / (inLen * outLen), -1, 1);
        const theta = Math.acos(dot);
        if (theta > 0.22) {
          const vCorner = clamp(
            Math.sqrt((dyn.comfortLatAccelMs2 * dyn.minTurnRadiusM) / Math.max(0.3, Math.sin(theta * 0.5))),
            2.5,
            plannedSpeed,
          );
          const vAllow = Math.sqrt(vCorner * vCorner + 2 * dyn.taxiDecelMs2 * Math.max(0, dAhead - 4));
          plannedSpeed = Math.min(plannedSpeed, vAllow);
        }
      }
    }
    if (mustStopAtEnd) {
      const vStop = Math.max(1.2, Math.sqrt(2 * dyn.taxiDecelMs2 * Math.max(0, totalDist - 2)));
      plannedSpeed = Math.min(plannedSpeed, vStop);
    }

    const brg = bearingDeg(ac, aimPt);
    const maxSpd = this.groundSpeedLimit(ac, plannedSpeed, dt, elevM, ctx);
    this.steerGround(ac, brg, maxSpd, dt, elevM + gearH, maxSpd === 0);
    return false;
  }

  private stepContrail(ac: TrafficAircraft, profile: TrafficProfile, dt: number): void {
    for (let i = 0; i < ac.contrailCount; i++) {
      const idx = (ac.contrailHead - 1 - i + CONTRAIL_CAPACITY) % CONTRAIL_CAPACITY;
      ac.contrail[idx].age += dt;
    }
    while (ac.contrailCount > 0) {
      const tailIdx = (ac.contrailHead - ac.contrailCount + CONTRAIL_CAPACITY) % CONTRAIL_CAPACITY;
      if (ac.contrail[tailIdx].age > CONTRAIL_MAX_AGE_S) {
        ac.contrailCount--;
      } else {
        break;
      }
    }

    if (!profile.contrail || ac.destroyed || ac.altM < CONTRAIL_MIN_ALT_M || ac.speedMs < 80) {
      return;
    }

    ac.contrailTimer += dt;
    if (ac.contrailTimer >= CONTRAIL_SAMPLE_INTERVAL_S) {
      ac.contrailTimer -= CONTRAIL_SAMPLE_INTERVAL_S;
      const slot = ac.contrail[ac.contrailHead];
      slot.lat = ac.lat;
      slot.lon = ac.lon;
      slot.altM = ac.altM;
      slot.age = 0;
      ac.contrailHead = (ac.contrailHead + 1) % CONTRAIL_CAPACITY;
      if (ac.contrailCount < CONTRAIL_CAPACITY) ac.contrailCount++;
    }
  }
}
