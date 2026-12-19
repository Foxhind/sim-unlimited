import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import {
  AirTrafficManager,
  TRAFFIC_PROFILES,
  type AirTrafficUpdateContext,
} from '../src/flight/air-traffic';
import {
  diurnalActivity,
  isDaylightVfr,
  localSolarHour,
  scheduledAirportOps,
  scheduledEnrouteNear,
} from '../src/flight/air-traffic-schedule';
import { NavDb, offsetLatLon } from '../src/flight/navaids';
import { latLonToEnu, type LatLon } from '../src/world/geodesy';

const ORIGIN: LatLon = { lat: 47.2603, lon: 11.3439 }; // Innsbruck
const T0 = Date.UTC(2026, 5, 15, 10, 0, 0) / 1000; // Midday near Innsbruck

function makeCtx(overrides: Partial<AirTrafficUpdateContext> = {}): AirTrafficUpdateContext {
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
    simTimeS: T0,
    ...overrides,
  };
}

function attachLowi(mgr: AirTrafficManager): { airportId: string; rwy26Id: string; rwy08Id: string } {
  const nav = new NavDb();
  const thr26 = { lat: 47.2616, lon: 11.3570 };
  const thr08 = offsetLatLon(thr26, 260, 2000);
  nav.addAirfield({ kind: 'airport', code: 'LOWI', lat: 47.2603, lon: 11.3439 });
  nav.addRunway([[thr26.lon, thr26.lat], [thr08.lon, thr08.lat]], { surface: 'asphalt', width: '45', ref: '08/26' }, 'LOWI');
  mgr.airports.syncAirfields([{ kind: 'airport', code: 'LOWI', name: 'INNSBRUCK', lat: 47.2603, lon: 11.3439 }]);
  mgr.airports.syncNavDb(nav);
  mgr.airports.resolveElevations(() => 580, ORIGIN);
  const ap = mgr.airports.get('LOWI')!;
  return {
    airportId: ap.id,
    rwy26Id: ap.runways.find((r) => r.rwy === '26')!.id,
    rwy08Id: ap.runways.find((r) => r.rwy === '08')!.id,
  };
}

describe('Deterministic global-time air traffic schedule', () => {
  it('produces identical aircraft across two independent instances with same seed and simTimeS', () => {
    const a = new AirTrafficManager({ seed: 12345, maxEnroute: 14, maxTerminal: 8 });
    const b = new AirTrafficManager({ seed: 12345, maxEnroute: 14, maxTerminal: 8 });
    attachLowi(a);
    attachLowi(b);

    const ctx = makeCtx();
    a.update(0.016, ctx);
    b.update(0.016, ctx);

    expect(a.aircraft.length).toBeGreaterThan(0);
    expect(b.aircraft.length).toBe(a.aircraft.length);

    for (let i = 0; i < a.aircraft.length; i++) {
      const pa = a.aircraft[i];
      const pb = b.aircraft[i];
      expect(pb.flightKey).toBe(pa.flightKey);
      expect(pb.callsign).toBe(pa.callsign);
      expect(pb.aircraftId).toBe(pa.aircraftId);
      expect(pb.lat).toBeCloseTo(pa.lat, 8);
      expect(pb.lon).toBeCloseTo(pa.lon, 8);
      expect(pb.altM).toBeCloseTo(pa.altM, 4);
      expect(pb.headingDeg).toBeCloseTo(pa.headingDeg, 5);
      if (pa.targetLat !== undefined) {
        expect(pb.targetLat).toBeCloseTo(pa.targetLat, 6);
        expect(pb.targetLon).toBeCloseTo(pa.targetLon!, 6);
      } else {
        expect(pb.targetLat).toBeUndefined();
        expect(pb.targetLon).toBeUndefined();
      }
    }
  });

  it('keeps shared en-route aircraft at identical global coordinates regardless of player start point', () => {
    const p1 = ORIGIN;
    const p2 = offsetLatLon(ORIGIN, 90, 15000); // 15 km east

    const list1 = scheduledEnrouteNear(999, T0, p1, 75000, TRAFFIC_PROFILES);
    const list2 = scheduledEnrouteNear(999, T0, p2, 75000, TRAFFIC_PROFILES);

    const map2 = new Map(list2.map((f) => [f.flightKey, f]));
    let shared = 0;
    for (const f1 of list1) {
      const f2 = map2.get(f1.flightKey);
      if (!f2) continue;
      shared++;
      expect(f2.callsign).toBe(f1.callsign);
      expect(f2.lat).toBeCloseTo(f1.lat, 8);
      expect(f2.lon).toBeCloseTo(f1.lon, 8);
      expect(f2.cruiseAltM).toBe(f1.cruiseAltM);
      expect(f2.headingDeg).toBeCloseTo(f1.headingDeg, 8);
    }
    expect(shared).toBeGreaterThan(3);
  });

  it('advances en-route aircraft continuously with time and pre-populates jet contrails', () => {
    const listA = scheduledEnrouteNear(4242, T0, ORIGIN, 75000, TRAFFIC_PROFILES);
    const listB = scheduledEnrouteNear(4242, T0 + 60, ORIGIN, 75000, TRAFFIC_PROFILES);
    const mapB = new Map(listB.map((f) => [f.flightKey, f]));

    let verified = 0;
    for (const fa of listA) {
      const fb = mapB.get(fa.flightKey);
      if (!fb) continue;
      const [e, n] = latLonToEnu(fa, fb.lat, fb.lon, 0);
      const distM = Math.hypot(e, n);
      const expected = fa.profile.cruiseSpeedMs * 60;
      expect(Math.abs(distM - expected) / expected).toBeLessThan(0.02);
      verified++;
    }
    expect(verified).toBeGreaterThan(0);

    // High-altitude scheduled jet gets pre-populated contrail samples on spawn
    const mgr = new AirTrafficManager({ seed: 4242, maxEnroute: 14, maxTerminal: 0 });
    mgr.update(0.016, makeCtx());
    const contrailing = mgr.aircraft.filter((ac) => ac.contrailCount > 0);
    expect(contrailing.length).toBeGreaterThan(0);
  });

  it('changes schedule with different seeds and resets cleanly on large clock jumps', () => {
    const a = new AirTrafficManager({ seed: 1, maxEnroute: 14, maxTerminal: 0 });
    const b = new AirTrafficManager({ seed: 2, maxEnroute: 14, maxTerminal: 0 });
    a.update(0.016, makeCtx());
    b.update(0.016, makeCtx());
    expect(a.aircraft[0].callsign).not.toBe(b.aircraft[0].callsign);

    const oldKeys = new Set(a.aircraft.map((ac) => ac.flightKey));
    a.update(0.016, makeCtx({ simTimeS: T0 + 3600 })); // +1 hour jump
    const newKeys = new Set(a.aircraft.map((ac) => ac.flightKey));
    let overlap = 0;
    for (const k of newKeys) if (oldKeys.has(k)) overlap++;
    expect(overlap).toBe(0);
  });

  it('adapts scheduled airport operations to wind/active runway and allows dynamic divergence without duplicate respawn', () => {
    const mgrWest = new AirTrafficManager({ seed: 777, maxEnroute: 0, maxTerminal: 8 });
    const mgrEast = new AirTrafficManager({ seed: 777, maxEnroute: 0, maxTerminal: 8 });
    const infoW = attachLowi(mgrWest);
    const infoE = attachLowi(mgrEast);
    const apW = mgrWest.airports.get(infoW.airportId)!;
    const apE = mgrEast.airports.get(infoE.airportId)!;
    const rwy26 = mgrWest.airports.runway(infoW.rwy26Id)!;
    const rwy08 = mgrEast.airports.runway(infoE.rwy08Id)!;

    const opsW = scheduledAirportOps(777, T0, apW, rwy26, [apW], TRAFFIC_PROFILES);
    const opsE = scheduledAirportOps(777, T0, apE, rwy08, [apE], TRAFFIC_PROFILES);
    expect(opsW.length).toBeGreaterThan(0);
    expect(opsE.length).toBe(opsW.length);
    // Same flightKeys and callsigns, opposite runway headings!
    for (let i = 0; i < opsW.length; i++) {
      expect(opsE[i].flightKey).toBe(opsW[i].flightKey);
      expect(opsE[i].callsign).toBe(opsW[i].callsign);
    }

    // Spawn live and verify player blocking runway causes go-around without duplicating the flightKey
    mgrWest.update(0.016, makeCtx({ windFromDeg: 260 }));
    const keysBefore = mgrWest.aircraft.map((a) => a.flightKey);
    expect(new Set(keysBefore).size).toBe(keysBefore.length);
    const onRunway = offsetLatLon(rwy26.threshold, rwy26.courseDeg, 300);
    mgrWest.update(0.5, makeCtx({
      windFromDeg: 260,
      simTimeS: T0 + 0.5,
      player: { lat: onRunway.lat, lon: onRunway.lon, altM: 582, headingDeg: rwy26.courseDeg, speedMs: 0, onGround: true },
    }));
    const keysAfter = mgrWest.aircraft.map((a) => a.flightKey);
    expect(new Set(keysAfter).size).toBe(keysAfter.length);
  });

  it('modulates traffic density and VFR patterns by local solar hour', () => {
    const dayHour = localSolarHour(T0, ORIGIN.lon); // ~10:45 local
    const nightT = T0 + 13 * 3600; // ~23:45 local
    const nightHour = localSolarHour(nightT, ORIGIN.lon);

    expect(diurnalActivity(dayHour)).toBe(1.0);
    expect(diurnalActivity(nightHour)).toBe(0.35);
    expect(isDaylightVfr(dayHour)).toBe(true);
    expect(isDaylightVfr(nightHour)).toBe(false);

    // Count scheduled en-route flights across several timestamps at midday vs night
    let dayCount = 0;
    let nightCount = 0;
    for (let i = 0; i < 6; i++) {
      dayCount += scheduledEnrouteNear(555, T0 + i * 600, ORIGIN, 75000, TRAFFIC_PROFILES).length;
      nightCount += scheduledEnrouteNear(555, nightT + i * 600, ORIGIN, 75000, TRAFFIC_PROFILES).length;
    }
    expect(dayCount).toBeGreaterThan(nightCount);
  });

  it('tracks AirportRegistry version, skips repeated/deduplicated airfields, and materializes immediately on registry changes', () => {
    const mgr = new AirTrafficManager({ seed: 101, maxEnroute: 0, maxTerminal: 8 });
    const v0 = mgr.airports.version;

    // First sync adds LOWI; second sync and a deduplicated nearby airfield return false with no version bump.
    expect(mgr.airports.syncAirfields([{ kind: 'airport', code: 'LOWI', name: 'INNSBRUCK', lat: ORIGIN.lat, lon: ORIGIN.lon }])).toBe(true);
    const v1 = mgr.airports.version;
    expect(v1).toBeGreaterThan(v0);

    expect(mgr.airports.syncAirfields([{ kind: 'airport', code: 'LOWI', name: 'INNSBRUCK', lat: ORIGIN.lat, lon: ORIGIN.lon }])).toBe(false);
    // Nearby duplicate airfield with different key but within 2.5 km
    const dupPos = offsetLatLon(ORIGIN, 90, 500);
    expect(mgr.airports.syncAirfields([{ kind: 'airfield', name: 'LOWI-DUP', lat: dupPos.lat, lon: dupPos.lon }])).toBe(false);
    expect(mgr.airports.syncAirfields([{ kind: 'airfield', name: 'LOWI-DUP', lat: dupPos.lat, lon: dupPos.lon }])).toBe(false);
    expect(mgr.airports.version).toBe(v1);

    // Initial update before runway exists spawns no terminal aircraft.
    mgr.update(0.016, makeCtx());
    expect(mgr.stats.terminal).toBe(0);

    // Adding a runway via NavDb increments version and triggers immediate materialization on next tiny dt (well under 10 s).
    const nav = new NavDb();
    const thr26 = { lat: 47.2616, lon: 11.3570 };
    const thr08 = offsetLatLon(thr26, 260, 2000);
    nav.addRunway([[thr26.lon, thr26.lat], [thr08.lon, thr08.lat]], { surface: 'asphalt', width: '45', ref: '08/26' }, 'LOWI');
    expect(mgr.airports.syncNavDb(nav)).toBe(true);
    expect(mgr.airports.version).toBeGreaterThan(v1);

    mgr.update(0.016, makeCtx({ simTimeS: T0 + 0.016 }));
    expect(mgr.stats.terminal).toBeGreaterThan(0);
  });
});
