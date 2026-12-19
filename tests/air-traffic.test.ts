import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '../src/flight/aircraft';
import {
  AirTrafficManager,
  TRAFFIC_PROFILES,
  type AirTrafficUpdateContext,
} from '../src/flight/air-traffic';
import { AirportRegistry } from '../src/flight/air-traffic-airports';
import {
  CONTRAIL_MAX_AGE_S,
  type AirportGroundNetwork,
  type TaxiLeg,
  type TaxiNode,
} from '../src/flight/air-traffic-types';
import { collideWithTraffic } from '../src/flight/collision';
import { FlightModel } from '../src/flight/model';
import { NavDb, offsetLatLon } from '../src/flight/navaids';
import { latLonToEnu, type LatLon } from '../src/world/geodesy';

const ORIGIN: LatLon = { lat: 47.2603, lon: 11.3439 }; // Innsbruck

function makeContext(
  overrides: Partial<AirTrafficUpdateContext> = {},
): AirTrafficUpdateContext {
  return {
    origin: ORIGIN,
    camPos: vec3.fromValues(0, 1500, 0),
    player: {
      lat: ORIGIN.lat,
      lon: ORIGIN.lon,
      altM: 1500,
      headingDeg: 90,
      speedMs: 120,
      onGround: false,
    },
    windFromDeg: 260,
    lightsOn: false,
    groundAt: () => 580,
    simTimeS: 100,
    ...overrides,
  };
}

function setupSampleAirport(mgr: AirTrafficManager): { airportId: string; rwy26Id: string; rwy08Id: string } {
  const nav = new NavDb();
  const thr26 = { lat: 47.2616, lon: 11.3570 };
  const thr08 = offsetLatLon(thr26, 260, 2000);
  nav.addAirfield({ kind: 'airport', code: 'LOWI', lat: 47.2603, lon: 11.3439 });
  nav.addRunway(
    [
      [thr26.lon, thr26.lat],
      [thr08.lon, thr08.lat],
    ],
    { surface: 'asphalt', width: '45', ref: '08/26' },
    'LOWI',
  );
  mgr.airports.syncAirfields([{ kind: 'airport', code: 'LOWI', name: 'INNSBRUCK', lat: 47.2603, lon: 11.3439 }]);
  mgr.airports.syncNavDb(nav);
  mgr.airports.resolveElevations(() => 580, ORIGIN);
  const ap = mgr.airports.get('LOWI')!;
  const rwy26 = ap.runways.find((r) => r.rwy === '26')!;
  const rwy08 = ap.runways.find((r) => r.rwy === '08')!;
  return { airportId: ap.id, rwy26Id: rwy26.id, rwy08Id: rwy08.id };
}

describe('AirportRegistry', () => {
  it('ingests NavDb runways, pairs reciprocal ends under one physicalKey, and picks active runway into wind', () => {
    const reg = new AirportRegistry();
    const nav = new NavDb();
    const a = { lat: 47.2616, lon: 11.3570 };
    const b = offsetLatLon(a, 260, 2200);
    nav.addRunway([[a.lon, a.lat], [b.lon, b.lat]], { surface: 'asphalt', width: '45', ref: '08/26' }, 'LOWI');

    reg.syncAirfields([{ kind: 'airport', code: 'LOWI', name: 'INNSBRUCK', lat: 47.2603, lon: 11.3439 }]);
    reg.syncNavDb(nav);
    reg.resolveElevations(() => 580, ORIGIN);

    const ap = reg.get('LOWI');
    expect(ap).toBeDefined();
    expect(ap!.runways).toHaveLength(2);
    expect(ap!.runways[0].physicalKey).toBe(ap!.runways[1].physicalKey);
    expect(ap!.runways[0].elevM).toBe(580);

    const westWind = reg.activeRunwayEnd(ap!, 260, 1200);
    expect(westWind?.rwy).toBe('26');
    const eastWind = reg.activeRunwayEnd(ap!, 80, 1200);
    expect(eastWind?.rwy).toBe('08');
  });
});

describe('Level 1 en-route air traffic', () => {
  it('seeds initial sky, keeps bounded fleet, moves along heading, banks in turns, and records/expires contrails', () => {
    const mgr = new AirTrafficManager({ seed: 42, maxEnroute: 12, maxTerminal: 0 });
    const ctx = makeContext();
    mgr.update(0.1, ctx);

    expect(mgr.stats.enroute).toBeGreaterThan(0);
    expect(mgr.stats.enroute).toBeLessThanOrEqual(12);

    // Record initial positions and spawn a high-altitude jet and a low-altitude GA plane for contrail verification.
    const jetProfile = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'lj60')!;
    const gaProfile = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'c150')!;
    const apInfo = setupSampleAirport(mgr);
    const ap = mgr.airports.get(apInfo.airportId)!;
    const rwy26 = mgr.airports.runway(apInfo.rwy26Id)!;

    // Force-spawn a high cruise jet and a pattern GA plane.
    const jet = mgr.spawnArrival(ap, rwy26, jetProfile, 12000)!;
    jet.phase = 'cruise';
    jet.altM = 8500;
    jet.speedMs = jetProfile.cruiseSpeedMs;
    jet.targetLat = offsetLatLon(jet, 90, 60000).lat;
    jet.targetLon = offsetLatLon(jet, 90, 60000).lon;

    const ga = mgr.spawnPattern(ap, rwy26, gaProfile)!;
    const startLat = jet.lat;
    const startLon = jet.lon;

    // Step 15 seconds at 0.2s increments.
    for (let i = 0; i < 75; i++) {
      mgr.update(0.2, ctx);
    }

    expect(jet.lat !== startLat || jet.lon !== startLon).toBe(true);
    expect(Math.abs(jet.rollDeg)).toBeGreaterThan(0.5); // banking toward eastbound waypoint
    expect(jet.contrailCount).toBeGreaterThan(5);
    expect(ga.contrailCount).toBe(0);

    // Lower jet below contrail threshold and advance past max age: existing contrail samples must age out.
    jet.altM = 2000;
    for (let i = 0; i < Math.ceil((CONTRAIL_MAX_AGE_S + 2) / 0.2); i++) {
      mgr.update(0.2, ctx);
    }
    expect(jet.contrailCount).toBe(0);

    // Move aircraft beyond 85 km despawn radius.
    const far = offsetLatLon(ORIGIN, 0, 90000);
    jet.lat = far.lat;
    jet.lon = far.lon;
    mgr.update(0.1, ctx);
    expect(mgr.aircraft.includes(jet)).toBe(false);
  });

  it('maintains terrain clearance above high ground', () => {
    const mgr = new AirTrafficManager({ seed: 7, maxEnroute: 4, maxTerminal: 0 });
    const ctx = makeContext({ groundAt: () => 3500 });
    for (let i = 0; i < 40; i++) {
      mgr.update(0.25, ctx);
    }
    for (const ac of mgr.aircraft) {
      expect(ac.altM).toBeGreaterThanOrEqual(3500 + 600);
    }
  });
});

describe('Level 2 terminal operations (takeoff, approach, landing, go-around, pattern)', () => {
  it('flies full departure: takeoff roll -> rotation -> climb -> gear/flaps retract -> cruise', () => {
    const mgr = new AirTrafficManager({ seed: 11, maxEnroute: 0, maxTerminal: 4 });
    const { airportId, rwy26Id } = setupSampleAirport(mgr);
    const ap = mgr.airports.get(airportId)!;
    const rwy = mgr.airports.runway(rwy26Id)!;
    const profile = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'lj60')!;

    const dep = mgr.spawnDeparture(ap, rwy, profile, undefined, false)!;
    expect(dep.phase).toBe('takeoff');
    expect(dep.gear).toBe(1);

    const ctx = makeContext({ player: { lat: 47.0, lon: 11.0, altM: 3000, headingDeg: 0, speedMs: 120, onGround: false } });
    const phases = new Set<string>([dep.phase]);

    for (let i = 0; i < 1600; i++) {
      mgr.update(0.5, ctx);
      phases.add(dep.phase);
      if (dep.phase === 'cruise') break;
    }

    expect(phases.has('takeoff')).toBe(true);
    expect(phases.has('climb')).toBe(true);
    expect(dep.phase).toBe('cruise');
    expect(dep.gear).toBe(0);
    expect(dep.flaps).toBe(0);
  });

  it('flies full arrival: 3 deg approach -> flare -> rollout -> recycle', () => {
    const mgr = new AirTrafficManager({ seed: 12, maxEnroute: 0, maxTerminal: 4 });
    const { airportId, rwy26Id } = setupSampleAirport(mgr);
    const ap = mgr.airports.get(airportId)!;
    const rwy = mgr.airports.runway(rwy26Id)!;
    const profile = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'lj60')!;

    const arr = mgr.spawnArrival(ap, rwy, profile, 8500)!;
    expect(arr.phase).toBe('approach');

    const ctx = makeContext({ player: { lat: 47.0, lon: 11.0, altM: 3000, headingDeg: 0, speedMs: 120, onGround: false } });
    const seen = new Set<string>([arr.phase]);

    for (let i = 0; i < 600; i++) {
      mgr.update(0.25, ctx);
      seen.add(arr.phase);
      if (arr.phase === 'rollout' && arr.speedMs <= 1) break;
    }

    expect(seen.has('approach')).toBe(true);
    expect(seen.has('flare')).toBe(true);
    expect(seen.has('rollout')).toBe(true);
    expect(arr.gear).toBe(1);
    expect(arr.altM).toBeCloseTo(580 + AIRCRAFT.lj60.gearHeight, 0);
  });

  it('triggers go-around when the player occupies the runway during final approach', () => {
    const mgr = new AirTrafficManager({ seed: 13, maxEnroute: 0, maxTerminal: 4 });
    const { airportId, rwy26Id } = setupSampleAirport(mgr);
    const ap = mgr.airports.get(airportId)!;
    const rwy = mgr.airports.runway(rwy26Id)!;
    const profile = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'lj60')!;

    const arr = mgr.spawnArrival(ap, rwy, profile, 2800)!;
    expect(arr.phase).toBe('approach');

    // Place player right on the active runway.
    const onRunway = offsetLatLon(rwy.threshold, rwy.courseDeg, 400);
    const ctx = makeContext({
      player: {
        lat: onRunway.lat,
        lon: onRunway.lon,
        altM: 582,
        headingDeg: rwy.courseDeg,
        speedMs: 0,
        onGround: true,
      },
    });

    mgr.update(0.2, ctx);
    expect(arr.phase).toBe('go_around');
    mgr.update(0.2, ctx);
    expect(arr.climbRateMs).toBeGreaterThan(5);
  });

  it('flies VFR rectangular pattern legs (downwind -> base -> approach) for GA aircraft', () => {
    const mgr = new AirTrafficManager({ seed: 14, maxEnroute: 0, maxTerminal: 4 });
    const { airportId, rwy26Id } = setupSampleAirport(mgr);
    const ap = mgr.airports.get(airportId)!;
    const rwy = mgr.airports.runway(rwy26Id)!;
    const ga = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'c150')!;

    const pat = mgr.spawnPattern(ap, rwy, ga)!;
    expect(pat.phase).toBe('pattern');
    expect(pat.patternLeg).toBe('downwind');

    const ctx = makeContext({ player: { lat: 47.0, lon: 11.0, altM: 3000, headingDeg: 0, speedMs: 120, onGround: false } });
    const legs = new Set<string>();
    const phases = new Set<string>();

    for (let i = 0; i < 600; i++) {
      mgr.update(0.25, ctx);
      if (pat.patternLeg) legs.add(pat.patternLeg);
      phases.add(pat.phase);
      if (pat.phase === 'rollout' || pat.phase === 'takeoff') break;
    }

    expect(legs.has('downwind')).toBe(true);
    expect(legs.has('base')).toBe(true);
    expect(phases.has('approach')).toBe(true);
  });
});

describe('Level 3 ground network extension seam', () => {
  it('progresses parked -> taxi_out -> holding_short -> lineup -> takeoff and rollout -> taxi_in -> parked when ground network is attached', () => {
    const mgr = new AirTrafficManager({ seed: 21, maxEnroute: 0, maxTerminal: 0 });
    const { airportId, rwy26Id } = setupSampleAirport(mgr);
    const ap = mgr.airports.get(airportId)!;
    const rwy = mgr.airports.runway(rwy26Id)!;

    const stand: TaxiNode = {
      id: 'stand_1',
      kind: 'stand',
      ...offsetLatLon(rwy.threshold, 170, 120),
      headingDeg: 350,
    };
    const hold: TaxiNode = {
      id: 'hold_26',
      kind: 'hold_short',
      ...offsetLatLon(rwy.threshold, 170, 45),
      runwayEndId: rwy.id,
    };
    const exit: TaxiNode = {
      id: 'exit_1',
      kind: 'runway_exit',
      ...offsetLatLon(rwy.threshold, rwy.courseDeg, 800),
      runwayEndId: rwy.id,
    };

    const mockGround: AirportGroundNetwork = {
      stands: () => [stand],
      holdShortFor: (id) => (id === rwy.id ? hold : null),
      exitFor: (id) => (id === rwy.id ? exit : null),
      route: (fromId, toId): TaxiLeg[] | null => {
        const from = fromId === stand.id ? stand : exit;
        const to = toId === hold.id ? hold : stand;
        return [{ from: from.id, to: to.id, points: [{ lat: from.lat, lon: from.lon }, { lat: to.lat, lon: to.lon }], maxSpeedMs: 10 }];
      },
    };
    mgr.airports.attachGroundNetwork(ap.id, mockGround);

    const profile = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'lj60')!;
    const dep = mgr.spawnDeparture(ap, rwy, profile)!;
    expect(dep.phase).toBe('parked');

    const ctx = makeContext({ player: { lat: 47.0, lon: 11.0, altM: 3000, headingDeg: 0, speedMs: 120, onGround: false } });
    const depPhases = new Set<string>([dep.phase]);
    for (let i = 0; i < 200; i++) {
      mgr.update(0.25, ctx);
      depPhases.add(dep.phase);
      if (dep.phase === 'climb') break;
    }
    expect(depPhases.has('parked')).toBe(true);
    expect(depPhases.has('taxi_out')).toBe(true);
    expect(depPhases.has('holding_short')).toBe(true);
    expect(depPhases.has('lineup')).toBe(true);
    expect(depPhases.has('takeoff')).toBe(true);

    // Clear sky and verify rollout -> taxi_in -> parked on an arriving aircraft.
    mgr.reset();
    const arr = mgr.spawnArrival(ap, rwy, profile, 3000)!;
    const arrPhases = new Set<string>([arr.phase]);
    for (let i = 0; i < 1000; i++) {
      mgr.update(0.25, ctx);
      arrPhases.add(arr.phase);
      if (arr.phase === 'parked') break;
    }
    expect(arrPhases.has('rollout')).toBe(true);
    expect(arrPhases.has('taxi_in')).toBe(true);
    expect(arr.phase).toBe('parked');
  });
});

describe('Midair collision with traffic', () => {
  it('destroys player on head-on fuselage collision and detaches a wing on wingtip glance', () => {
    const player = new FlightModel(AIRCRAFT.f16);
    player.spawnAir(vec3.fromValues(0, 2000, 0), 0); // heading north (-Z)
    vec3.set(player.vel, 0, 0, -200);

    // Head-on pass along Z
    const target = {
      cfg: AIRCRAFT.lj60,
      pos: vec3.fromValues(0, 2000, -10),
      vel: vec3.fromValues(0, 0, 160),
      quat: player.quat,
    };
    const [e] = latLonToEnu(ORIGIN, ORIGIN.lat, ORIGIN.lon, 0);
    expect(e).toBe(0);

    const hit = collideWithTraffic(player, target, 0.05);
    expect(hit).not.toBeNull();
    expect(hit!.a).toBeNull();
    expect(player.crashed).toBe(true);
    expect(player.crashReason).toBe('MIDAIR COLLISION');

    // Wingtip glance on right wing without hitting fuselage
    const wingPlayer = new FlightModel(AIRCRAFT.f16);
    wingPlayer.spawnAir(vec3.fromValues(0, 2000, 0), 0);
    vec3.set(wingPlayer.vel, 0, 0, -200);
    const wingTarget = {
      cfg: AIRCRAFT.c150,
      pos: vec3.fromValues(8.8, 2000, 3),
      vel: vec3.fromValues(0, 0, 60),
      quat: wingPlayer.quat,
    };
    const wingHit = collideWithTraffic(wingPlayer, wingTarget, 0.05);
    expect(wingHit).not.toBeNull();
    expect(wingHit!.a).toBe('wingR');
    expect(wingPlayer.crashed).toBe(false);
    expect(wingPlayer.isLost('wingR')).toBe(true);
  });
});
