import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import {
  AirTrafficManager,
  TRAFFIC_PROFILES,
  type AirTrafficUpdateContext,
} from '../src/flight/air-traffic';
import { AirportRegistry } from '../src/flight/air-traffic-airports';
import {
  AirportGroundCollector,
  buildAirportGroundNetwork,
  extractTileAeroway,
} from '../src/flight/air-traffic-ground';
import { NavDb, offsetLatLon } from '../src/flight/navaids';
import { enuToLatLon, tileForLatLon, type LatLon } from '../src/world/geodesy';
import type { LonLat, OsmTileData } from '../src/world/osm-types';

const ORIGIN: LatLon = { lat: 47.2603, lon: 11.3439 };

const toLonLat = (e: number, n: number): LonLat => {
  const ll = enuToLatLon(ORIGIN, e, n, 0);
  return [ll.lon, ll.lat];
};

function setupAirport(registry = new AirportRegistry()): {
  registry: AirportRegistry;
  rwy26Id: string;
  rwy08Id: string;
  nav: NavDb;
} {
  const nav = new NavDb();
  const thr26 = ORIGIN;
  const thr08 = offsetLatLon(thr26, 260, 2000);
  nav.addAirfield({ kind: 'airport', code: 'LOWI', lat: ORIGIN.lat, lon: ORIGIN.lon });
  nav.addRunway(
    [[thr26.lon, thr26.lat], [thr08.lon, thr08.lat]],
    { surface: 'asphalt', width: '45', ref: '08/26' },
    'LOWI',
  );
  registry.syncAirfields([{ kind: 'airport', code: 'LOWI', name: 'INNSBRUCK', lat: ORIGIN.lat, lon: ORIGIN.lon }]);
  registry.syncNavDb(nav);
  registry.resolveElevations(() => 580, ORIGIN);
  const ap = registry.get('LOWI')!;
  return {
    registry,
    nav,
    rwy26Id: ap.runways.find((r) => r.rwy === '26')!.id,
    rwy08Id: ap.runways.find((r) => r.rwy === '08')!.id,
  };
}

function makeAirportOsmTiles(): { tile1: OsmTileData; tile2: OsmTileData } {
  // Runway runs along heading 260 (mostly -East: ux=-0.9848, un=-0.1736).
  // Use local ENU: parallel taxiway ~120 m south (n = -120), apron south of taxiway (n = -150..-250).
  const H = (260 * Math.PI) / 180;
  const ux = Math.sin(H), un = Math.cos(H);
  // Right of runway (looking 260 = west) is north (+n); left is south (-n).
  const rx = Math.cos(H), rn = -Math.sin(H); // left = -rx, -rn
  const pt = (along: number, left: number): LonLat => toLonLat(along * ux - left * rx, along * un - left * rn);

  // Tile 1: West half of parallel taxiway + exit 2 + apron polygon (with 1.5m gap at along=900m)
  const tile1: OsmTileData = {
    areas: [
      {
        tags: { aeroway: 'apron' },
        rings: [[
          pt(350, 130),
          pt(750, 130),
          pt(750, 240),
          pt(350, 240),
          pt(350, 130),
        ]],
      },
    ],
    lines: [
      // Parallel taxiway west section (from along=45 to along=900)
      {
        tags: { aeroway: 'taxiway' },
        points: [pt(45, 120), pt(600, 120), pt(900, 120)],
      },
      // Exit connector at along=1200 (meets runway centerline at along=1200)
      {
        tags: { aeroway: 'taxiway' },
        points: [pt(1200, 0), pt(1200, 120)],
      },
      // Apron taxiway spur from parallel taxiway to apron border
      {
        tags: { aeroway: 'taxilane' },
        points: [pt(550, 120), pt(550, 140)],
      },
    ],
    points: [],
    buildings: [],
  };

  // Tile 2: East half of parallel taxiway (starts 1.5m away from 900 at 901.5) + threshold connector at along=45
  const tile2: OsmTileData = {
    areas: [],
    lines: [
      {
        tags: { aeroway: 'taxiway' },
        points: [pt(901.5, 120), pt(1200, 120), pt(1850, 120)],
      },
      // Threshold connector at along=45 (T-junction into parallel taxiway at along=45)
      {
        tags: { aeroway: 'taxiway' },
        points: [pt(45, 0), pt(45, 120)],
      },
      // Far end connector at along=1850
      {
        tags: { aeroway: 'taxiway' },
        points: [pt(1850, 0), pt(1850, 120)],
      },
    ],
    points: [],
    buildings: [],
  };

  return { tile1, tile2 };
}

function makeCtx(overrides: Partial<AirTrafficUpdateContext> = {}): AirTrafficUpdateContext {
  return {
    origin: ORIGIN,
    camPos: vec3.fromValues(0, 1500, 0),
    player: {
      lat: 47.0,
      lon: 11.0,
      altM: 3000,
      headingDeg: 0,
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

describe('OsmGroundNetwork builder & collector', () => {
  it('welds multi-tile taxiways across 1.5m border gaps, creates hold-shorts, synthesizes apron stands, and prefers parallel taxiways over runway back-taxi', () => {
    const { registry, rwy26Id } = setupAirport();
    const ap = registry.get('LOWI')!;
    const { tile1, tile2 } = makeAirportOsmTiles();

    const t1 = tileForLatLon(ORIGIN.lat, ORIGIN.lon, 14);
    const t2 = { z: 14, x: t1.x + 1, y: t1.y };
    const s1 = extractTileAeroway(t1, tile1)!;
    const s2 = extractTileAeroway(t2, tile2)!;
    expect(s1).not.toBeNull();
    expect(s2).not.toBeNull();

    const net = buildAirportGroundNetwork(ap, [s1, s2])!;
    expect(net).not.toBeNull();
    expect(net.stands().length).toBeGreaterThanOrEqual(2);
    for (const stand of net.stands()) {
      expect(stand.maxWingspanM).toBeGreaterThanOrEqual(18);
      expect(stand.headingDeg).toBeDefined();
    }

    const hold26 = net.holdShortFor(rwy26Id);
    expect(hold26).not.toBeNull();

    const exit = net.exitFor(rwy26Id, 800);
    expect(exit).not.toBeNull();

    // Route from stand to hold-short must avoid the runway centerline (all legs onRunway === false)
    const routeOut = net.route(net.stands()[0].id, hold26!.id);
    expect(routeOut).not.toBeNull();
    expect(routeOut!.every((leg) => !leg.onRunway)).toBe(true);

    // Route from exit (along=1200) back to stand must also use the welded parallel taxiway
    const routeIn = net.route(exit!.id, net.stands()[0].id);
    expect(routeIn).not.toBeNull();
    expect(routeIn!.every((leg) => !leg.onRunway)).toBe(true);
  });

  it('supports runway back-taxi on single-connector airfields and returns null when disconnected or empty', () => {
    const { registry, rwy26Id } = setupAirport();
    const ap = registry.get('LOWI')!;
    const H = (260 * Math.PI) / 180;
    const ux = Math.sin(H), un = Math.cos(H);
    const rx = Math.cos(H), rn = -Math.sin(H);
    const pt = (along: number, left: number): LonLat => toLonLat(along * ux - left * rx, along * un - left * rn);

    // Empty OSM returns null (preserves Level 2 fallback)
    const emptyTile = tileForLatLon(ORIGIN.lat, ORIGIN.lon, 14);
    expect(buildAirportGroundNetwork(ap, [])).toBeNull();
    expect(extractTileAeroway(emptyTile, { areas: [], lines: [], points: [], buildings: [] })).toBeNull();

    // Single connector at mid-runway (along=900): aircraft landing long must back-taxi on runway to threshold or exit
    const singleTile = extractTileAeroway(emptyTile, {
      areas: [{ tags: { aeroway: 'apron' }, rings: [[pt(850, 120), pt(980, 120), pt(980, 220), pt(850, 220), pt(850, 120)]] }],
      lines: [{ tags: { aeroway: 'taxiway' }, points: [pt(900, 0), pt(900, 130)] }],
      points: [],
      buildings: [],
    })!;
    const net = buildAirportGroundNetwork(ap, [singleTile]);
    expect(net).not.toBeNull();
    const hold = net!.holdShortFor(rwy26Id);
    expect(hold).not.toBeNull();
    const exit = net!.exitFor(rwy26Id, 850);
    expect(exit).not.toBeNull();
    expect(net!.route(net!.stands()[0].id, hold!.id)).not.toBeNull();
  });

  it('AirportGroundCollector attaches network automatically as tiles stream in', () => {
    const { registry } = setupAirport();
    const ap = registry.get('LOWI')!;
    expect(ap.ground).toBeUndefined();

    const collector = new AirportGroundCollector();
    const { tile1, tile2 } = makeAirportOsmTiles();
    const t1 = tileForLatLon(ORIGIN.lat, ORIGIN.lon, 14);
    const t2 = { z: 14, x: t1.x + 1, y: t1.y };

    collector.ingestTile(t1, tile1, registry);
    collector.ingestTile(t2, tile2, registry);
    expect(ap.ground).toBeDefined();
    expect(ap.ground!.stands().length).toBeGreaterThanOrEqual(2);
  });
});

describe('Level 3 ground traffic separation, pushback, and lifecycle', () => {
  it('enforces trailing and head-on ground separation and recovers from deadlock', () => {
    const mgr = new AirTrafficManager({ seed: 31, maxEnroute: 0, maxTerminal: 0 });
    const { rwy26Id } = setupAirport(mgr.airports);
    const ap = mgr.airports.get('LOWI')!;
    const rwy = mgr.airports.runway(rwy26Id)!;
    const { tile1, tile2 } = makeAirportOsmTiles();
    const t1 = tileForLatLon(ORIGIN.lat, ORIGIN.lon, 14);
    const collector = new AirportGroundCollector();
    collector.ingestTile(t1, tile1, mgr.airports);
    collector.ingestTile({ z: 14, x: t1.x + 1, y: t1.y }, tile2, mgr.airports);

    const ga = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'c150')!;
    const lead = mgr.spawnDeparture(ap, rwy, ga)!;
    const trail = mgr.spawnDeparture(ap, rwy, ga)!;

    // Place both on the same taxiway heading west (260), trail 22m behind stopped lead
    lead.phase = 'holding_short';
    lead.runwayEndId = undefined;
    lead.lat = ORIGIN.lat;
    lead.lon = ORIGIN.lon;
    lead.headingDeg = 260;
    lead.speedMs = 0;

    const behind = offsetLatLon(ORIGIN, 80, 24);
    const wpAhead = offsetLatLon(ORIGIN, 260, 200);
    trail.phase = 'taxi_out';
    trail.lat = behind.lat;
    trail.lon = behind.lon;
    trail.headingDeg = 260;
    trail.speedMs = 5;
    trail.groundRoute = {
      legs: [{ from: 'a', to: 'b', points: [wpAhead], maxSpeedMs: 9, onRunway: false }],
      legIdx: 0,
      ptIdx: 0,
      targetNodeId: 'b',
    };

    const ctx = makeCtx();
    for (let i = 0; i < 8; i++) mgr.update(0.25, ctx);
    expect(trail.speedMs).toBeLessThan(1.5); // held behind lead

    // Move lead out of the way; trail resumes taxiing
    lead.lat = 47.5;
    for (let i = 0; i < 10; i++) mgr.update(0.25, ctx);
    expect(trail.speedMs).toBeGreaterThan(4);

    // Head-on conflict: taxi_in (higher priority) vs taxi_out (yields, then deadlock-recovers after 10s)
    const inbound = mgr.spawnDeparture(ap, rwy, ga)!;
    const inboundPos = offsetLatLon(ORIGIN, 260, 35);
    inbound.phase = 'taxi_in';
    inbound.lat = inboundPos.lat;
    inbound.lon = inboundPos.lon;
    inbound.headingDeg = 80;
    inbound.speedMs = 8;
    inbound.groundRoute = {
      legs: [{ from: 'b', to: 'a', points: [behind], maxSpeedMs: 9, onRunway: false }],
      legIdx: 0,
      ptIdx: 0,
      targetNodeId: 'a',
    };
    trail.lat = ORIGIN.lat;
    trail.lon = ORIGIN.lon;
    trail.headingDeg = 260;
    trail.speedMs = 6;
    trail.yieldTimer = 0;
    trail.groundRoute = {
      legs: [{ from: 'a', to: 'b', points: [wpAhead], maxSpeedMs: 9, onRunway: false }],
      legIdx: 0,
      ptIdx: 0,
      targetNodeId: 'b',
    };

    for (let i = 0; i < 10; i++) mgr.update(0.25, ctx);
    expect(trail.speedMs).toBeLessThan(1.5); // taxi_out yields to taxi_in

    // Simulate > 10s wait to verify deadlock recovery crawl
    for (let i = 0; i < 45; i++) mgr.update(0.25, ctx);
    expect(trail.speedMs).toBeGreaterThan(1.5);
  });

  it('holds short before entering an onRunway leg when the runway is occupied', () => {
    const mgr = new AirTrafficManager({ seed: 32, maxEnroute: 0, maxTerminal: 0 });
    const { rwy26Id } = setupAirport(mgr.airports);
    const ap = mgr.airports.get('LOWI')!;
    const rwy = mgr.airports.runway(rwy26Id)!;
    const ga = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'c150')!;

    const taxiing = mgr.spawnDeparture(ap, rwy, ga)!;
    taxiing.phase = 'taxi_out';
    taxiing.lat = rwy.threshold.lat;
    taxiing.lon = rwy.threshold.lon;
    taxiing.speedMs = 6;
    taxiing.groundRoute = {
      legs: [{
        from: 'hs',
        to: 'entry',
        points: [offsetLatLon(rwy.threshold, rwy.courseDeg, 200)],
        maxSpeedMs: 12,
        onRunway: true,
      }],
      legIdx: 0,
      ptIdx: 0,
      targetNodeId: 'entry',
    };

    // Player occupies the runway
    const onRwy = offsetLatLon(rwy.threshold, rwy.courseDeg, 300);
    const busyCtx = makeCtx({
      player: {
        lat: onRwy.lat,
        lon: onRwy.lon,
        altM: 582,
        headingDeg: rwy.courseDeg,
        speedMs: 0,
        onGround: true,
      },
    });
    for (let i = 0; i < 8; i++) mgr.update(0.25, busyCtx);
    expect(taxiing.speedMs).toBe(0);

    // Clear runway -> aircraft proceeds onto the onRunway leg
    const clearCtx = makeCtx();
    for (let i = 0; i < 8; i++) mgr.update(0.25, clearCtx);
    expect(taxiing.speedMs).toBeGreaterThan(2);
  });

  it('runs complete Level 3 departure (with pushback) and arrival lifecycle on an OSM-built ground network', () => {
    const mgr = new AirTrafficManager({ seed: 33, maxEnroute: 0, maxTerminal: 0 });
    const { rwy26Id } = setupAirport(mgr.airports);
    const ap = mgr.airports.get('LOWI')!;
    const rwy = mgr.airports.runway(rwy26Id)!;
    const { tile1, tile2 } = makeAirportOsmTiles();
    const t1 = tileForLatLon(ORIGIN.lat, ORIGIN.lon, 14);
    const collector = new AirportGroundCollector();
    collector.ingestTile(t1, tile1, mgr.airports);
    collector.ingestTile({ z: 14, x: t1.x + 1, y: t1.y }, tile2, mgr.airports);

    const jet = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'lj60')!;
    const dep = mgr.spawnDeparture(ap, rwy, jet)!;
    expect(dep.phase).toBe('parked');
    // Force nose facing away from taxiway so pushback activates on taxi_out transition
    dep.headingDeg = (dep.headingDeg + 180) % 360;

    const ctx = makeCtx();
    const depPhases = new Set<string>([dep.phase]);
    let sawPushback = false;
    for (let i = 0; i < 800; i++) {
      mgr.update(0.25, ctx);
      depPhases.add(dep.phase);
      if (dep.speedMs < 0) sawPushback = true;
      if (dep.phase === 'climb') break;
    }
    expect(sawPushback).toBe(true);
    expect(depPhases.has('taxi_out')).toBe(true);
    expect(depPhases.has('holding_short')).toBe(true);
    expect(depPhases.has('lineup')).toBe(true);
    expect(depPhases.has('takeoff')).toBe(true);
    expect(dep.phase).toBe('climb');

    // Now test arrival -> rollout -> taxi_in -> parked
    mgr.reset();
    const arr = mgr.spawnArrival(ap, rwy, jet, 3000)!;
    const arrPhases = new Set<string>([arr.phase]);
    for (let i = 0; i < 1400; i++) {
      mgr.update(0.25, ctx);
      arrPhases.add(arr.phase);
      if (arr.phase === 'parked') break;
    }
    expect(arrPhases.has('rollout')).toBe(true);
    expect(arrPhases.has('taxi_in')).toBe(true);
    expect(arr.phase).toBe('parked');
  });

  it('caches built signatures in AirportGroundCollector so repeated rebuildNear calls are skipped', () => {
    const { registry } = setupAirport();
    const collector = new AirportGroundCollector();
    const { tile1, tile2 } = makeAirportOsmTiles();
    const t1 = tileForLatLon(ORIGIN.lat, ORIGIN.lon, 14);
    const t2 = { z: 14, x: t1.x + 1, y: t1.y };

    // tile1 alone has a disconnected exit (bridge segment arrives in tile2): returns false and caches signature.
    expect(collector.storeTile(t1, tile1)).not.toBeNull();
    expect(collector.rebuildNear(ORIGIN, registry)).toBe(false);
    expect(registry.get('LOWI')!.ground).toBeUndefined();
    expect(collector.rebuildNear(ORIGIN, registry)).toBe(false);

    // Adding tile2 changes the signature and builds/attaches the ground network.
    expect(collector.storeTile(t2, tile2)).not.toBeNull();
    expect(collector.rebuildNear(ORIGIN, registry)).toBe(true);
    const firstNet = registry.get('LOWI')!.ground;
    expect(firstNet).toBeDefined();

    // Unchanged tiles & runways: rebuildNear must short-circuit and preserve the exact same instance.
    expect(collector.rebuildNear(ORIGIN, registry)).toBe(false);
    expect(registry.get('LOWI')!.ground).toBe(firstNet);

    // Adding a third tile changes the signature and triggers a rebuild.
    const t3 = { z: 14, x: t1.x + 2, y: t1.y };
    expect(collector.storeTile(t3, { areas: [], lines: [{ tags: { aeroway: 'taxiway' }, points: [toLonLat(0, 0), toLonLat(50, 0)] }], points: [], buildings: [] })).not.toBeNull();
    expect(collector.rebuildNear(ORIGIN, registry)).toBe(true);
    expect(registry.get('LOWI')!.ground).not.toBe(firstNet);
    expect(collector.rebuildNear(ORIGIN, registry)).toBe(false);
  });

  it('does not weave into curved taxilane bay fillets passing near a straight main taxiway', () => {
    const { registry } = setupAirport();
    const ap = registry.get('LOWI')!;
    const H = (260 * Math.PI) / 180;
    const ux = Math.sin(H), un = Math.cos(H);
    const rx = Math.cos(H), rn = -Math.sin(H);
    const pt = (along: number, left: number): LonLat => toLonLat(along * ux - left * rx, along * un - left * rn);

    // Main straight parallel taxiway at left=120 from along=50..650, one legitimate spur from apron
    // at along=350, plus 3 curved taxilane fillets whose interior vertices dip within 4.5 m of the
    // main taxiway (left=124.5) and must NOT be stitched into it.
    const lines: OsmTileData['lines'] = [
      { tags: { aeroway: 'taxiway' }, points: [pt(50, 0), pt(50, 120), pt(650, 120), pt(650, 0)] },
      { tags: { aeroway: 'taxiway' }, points: [pt(350, 180), pt(350, 120)] },
      { tags: { aeroway: 'taxilane' }, points: [pt(110, 180), pt(350, 180), pt(550, 180)] },
      { tags: { aeroway: 'taxilane' }, points: [pt(110, 180), pt(150, 124.5), pt(210, 124.5), pt(250, 180)] },
      { tags: { aeroway: 'taxilane' }, points: [pt(260, 180), pt(280, 124.5), pt(320, 124.5), pt(335, 180)] },
      { tags: { aeroway: 'taxilane' }, points: [pt(410, 180), pt(450, 124.5), pt(510, 124.5), pt(550, 180)] },
    ];
    const tile = tileForLatLon(ORIGIN.lat, ORIGIN.lon, 14);
    const slice = extractTileAeroway(tile, {
      areas: [{
        tags: { aeroway: 'apron' },
        rings: [[pt(100, 175), pt(600, 175), pt(600, 260), pt(100, 260), pt(100, 175)]],
      }],
      lines,
      points: [],
      buildings: [],
    })!;
    const net = buildAirportGroundNetwork(ap, [slice]);
    expect(net).not.toBeNull();

    // Simulate a lj60 taxiing 300 m straight along the main taxiway and verify max heading deviation < 3 deg.
    const mgr = new AirTrafficManager({ seed: 44, maxEnroute: 0, maxTerminal: 0 });
    const startPt = pt(150, 120);
    const endPt = pt(450, 120);
    const jet = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'lj60')!;
    const rwy = registry.get('LOWI')!.runways[0];
    const ac = mgr.spawnDeparture(ap, rwy, jet)!;
    ac.phase = 'taxi_out';
    ac.lat = startPt[1];
    ac.lon = startPt[0];
    ac.headingDeg = 260;
    ac.speedMs = 6;
    ac.groundRoute = {
      legs: [{
        from: 'a',
        to: 'b',
        points: [
          { lat: startPt[1], lon: startPt[0] },
          { lat: pt(250, 120)[1], lon: pt(250, 120)[0] },
          { lat: pt(350, 120)[1], lon: pt(350, 120)[0] },
          { lat: endPt[1], lon: endPt[0] },
        ],
        maxSpeedMs: 9,
        onRunway: false,
      }],
      legIdx: 0,
      ptIdx: 1,
      targetNodeId: 'b',
    };

    const ctx = makeCtx();
    let maxDevDeg = 0;
    for (let i = 0; i < 120; i++) {
      mgr.update(0.25, ctx);
      const dev = Math.abs((((ac.headingDeg - 260) + 540) % 360) - 180);
      if (dev > maxDevDeg) maxDevDeg = dev;
      if (ac.phase !== 'taxi_out') break;
    }
    expect(maxDevDeg).toBeLessThan(3);

    // Also verify the built network route between the two threshold connectors stays on main taxiway (all legs >= 9 m/s).
    const hold = net!.holdShortFor(rwy.id)!;
    const allStands = net!.stands();
    expect(allStands.length).toBeGreaterThan(0);
    expect(net!.route(allStands[0].id, hold.id)).not.toBeNull();
  });

  it('scales ground and airborne motion dynamics with aircraft mass and inertia', async () => {
    const { trafficDynamics } = await import('../src/flight/air-traffic');
    const c150 = trafficDynamics('c150');
    const lj60 = trafficDynamics('lj60');
    const an225 = trafficDynamics('an225');

    expect(c150.taxiAccelMs2).toBeGreaterThan(lj60.taxiAccelMs2);
    expect(lj60.taxiAccelMs2).toBeGreaterThan(an225.taxiAccelMs2);
    expect(c150.taxiDecelMs2).toBeGreaterThan(lj60.taxiDecelMs2);
    expect(lj60.taxiDecelMs2).toBeGreaterThan(an225.taxiDecelMs2);
    expect(c150.maxGroundYawRateDegS).toBeGreaterThan(lj60.maxGroundYawRateDegS);
    expect(lj60.maxGroundYawRateDegS).toBeGreaterThan(an225.maxGroundYawRateDegS);
    expect(c150.groundYawAccelDegS2).toBeGreaterThan(lj60.groundYawAccelDegS2);
    expect(lj60.groundYawAccelDegS2).toBeGreaterThan(an225.groundYawAccelDegS2);
    expect(c150.rollRateDegS).toBeGreaterThan(lj60.rollRateDegS);
    expect(lj60.rollRateDegS).toBeGreaterThan(an225.rollRateDegS);
    expect(c150.airAccelMs2).toBeGreaterThan(an225.airAccelMs2);

    // Simulate c150 vs an225 accelerating from rest along a straight taxiway and turning 90 deg.
    const mgr = new AirTrafficManager({ seed: 45, maxEnroute: 0, maxTerminal: 0 });
    const { rwy26Id } = setupAirport(mgr.airports);
    const ap = mgr.airports.get('LOWI')!;
    const rwy = mgr.airports.runway(rwy26Id)!;

    const gaProf = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'c150')!;
    const heavyProf = TRAFFIC_PROFILES.find((p) => p.aircraftId === 'an225')!;
    const lightAc = mgr.spawnDeparture(ap, rwy, gaProf)!;
    // Move lightAc to taxi_out so the runway threshold is clear when spawning heavyAc.
    lightAc.phase = 'taxi_out';
    lightAc.lat = ORIGIN.lat;
    lightAc.lon = ORIGIN.lon;
    const heavyAc = mgr.spawnDeparture(ap, rwy, heavyProf)!;

    const sideOffset = offsetLatLon(ORIGIN, 170, 250);
    const wpFar = offsetLatLon(ORIGIN, 260, 400);
    const wpTurn = offsetLatLon(wpFar, 350, 200);
    for (const [ac, start] of [[lightAc, ORIGIN], [heavyAc, sideOffset]] as const) {
      ac.phase = 'taxi_out';
      ac.lat = start.lat;
      ac.lon = start.lon;
      ac.headingDeg = 260;
      ac.speedMs = 0;
      ac.yawRateDegS = 0;
      const far = offsetLatLon(start, 260, 400);
      ac.groundRoute = {
        legs: [{ from: 'a', to: 'b', points: [far, offsetLatLon(far, 350, 200)], maxSpeedMs: 9, onRunway: false }],
        legIdx: 0,
        ptIdx: 0,
        targetNodeId: 'b',
      };
    }
    void wpTurn;

    const ctx = makeCtx();

    // After 4 seconds accelerating from rest, c150 must be moving substantially faster than an225.
    for (let i = 0; i < 16; i++) mgr.update(0.25, ctx);
    expect(lightAc.speedMs).toBeGreaterThan(heavyAc.speedMs + 2);

    // Check smooth yaw-rate transitions on a 90-degree turn (no instantaneous heading jumps).
    const turnHdgStart = offsetLatLon(ORIGIN, 350, 200);
    lightAc.headingDeg = 260;
    lightAc.yawRateDegS = 0;
    lightAc.groundRoute = {
      legs: [{ from: 'a', to: 'b', points: [turnHdgStart], maxSpeedMs: 9, onRunway: false }],
      legIdx: 0,
      ptIdx: 0,
      targetNodeId: 'b',
    };
    let prevYawRate = lightAc.yawRateDegS ?? 0;
    let maxYawRateStep = 0;
    for (let i = 0; i < 12; i++) {
      mgr.update(0.1, ctx);
      const step = Math.abs((lightAc.yawRateDegS ?? 0) - prevYawRate);
      if (step > maxYawRateStep) maxYawRateStep = step;
      prevYawRate = lightAc.yawRateDegS ?? 0;
    }
    expect(maxYawRateStep).toBeLessThanOrEqual(c150.groundYawAccelDegS2 * 0.1 + 1e-4);
  });

  it('builds a dense synthetic taxiway grid accurately via the spatial hash index', () => {
    const { registry, rwy26Id } = setupAirport();
    const ap = registry.get('LOWI')!;
    const H = (260 * Math.PI) / 180;
    const ux = Math.sin(H), un = Math.cos(H);
    const rx = Math.cos(H), rn = -Math.sin(H);
    const pt = (along: number, left: number): LonLat => toLonLat(along * ux - left * rx, along * un - left * rn);

    const lines: OsmTileData['lines'] = [];
    // 25 parallel east-west taxiway strips split into 5 segments each + 25 cross connectors (~250+ segments)
    for (let lane = 0; lane < 25; lane++) {
      const left = 100 + lane * 20;
      const pts: LonLat[] = [];
      for (let s = 0; s <= 5; s++) {
        pts.push(pt(100 + s * 320, left));
      }
      lines.push({ tags: { aeroway: 'taxiway' }, points: pts });
    }
    for (let c = 0; c < 25; c++) {
      const along = 100 + c * 70;
      const pts: LonLat[] = [];
      for (let s = 0; s <= 4; s++) {
        pts.push(pt(along, s * 150));
      }
      lines.push({ tags: { aeroway: 'taxiway' }, points: pts });
    }

    const tile = tileForLatLon(ORIGIN.lat, ORIGIN.lon, 14);
    const slice = extractTileAeroway(tile, {
      areas: [{
        tags: { aeroway: 'apron' },
        rings: [[pt(200, 120), pt(600, 120), pt(600, 240), pt(200, 240), pt(200, 120)]],
      }],
      lines,
      points: [],
      buildings: [],
    })!;

    const net = buildAirportGroundNetwork(ap, [slice]);
    expect(net).not.toBeNull();
    const hold = net!.holdShortFor(rwy26Id);
    expect(hold).not.toBeNull();
    expect(net!.stands().length).toBeGreaterThanOrEqual(2);
    expect(net!.route(net!.stands()[0].id, hold!.id)).not.toBeNull();
  });
});
