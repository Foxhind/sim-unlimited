import { describe, expect, it } from 'vitest';
import { CAR_VS } from '../src/engine/shaders';
import { buildOsmMesh } from '../src/world/osm-mesher';
import type { OsmTileData } from '../src/world/osm-types';
import { tileBounds, type Tile } from '../src/world/geodesy';
import { buildTerrainTin, tinSampler } from '../src/world/terrain-tin';
import {
  CAR_GEOMETRY, CAR_LIGHT_POINTS, CAR_MESH, CAR_SHAPES, LANE_STRIDE, CAR_VERTEX_FLOATS, TrafficBuilder, WAY_PIECE_FLOATS,
  trafficDensity, trafficFlow, trafficLanes, waySeed,
} from '../src/world/traffic';

describe('traffic by road class', () => {
  it('the higher the class, the denser and faster', () => {
    const order = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential'];
    const flows = order.map((highway) => trafficFlow({ highway })!);
    for (let i = 1; i < flows.length; i++) {
      expect(flows[i].spacing, order[i]).toBeGreaterThan(flows[i - 1].spacing);
      expect(flows[i].speed, order[i]).toBeLessThanOrEqual(flows[i - 1].speed);
    }
  });

  it('no cars on minor, closed or non-road ways', () => {
    for (const highway of ['road', 'busway', 'service', 'track', 'pedestrian', 'living_street', 'footway', 'raceway', 'construction']) {
      expect(trafficFlow({ highway }), highway).toBeUndefined();
    }
    expect(trafficFlow({ highway: 'primary', access: 'no' })).toBeUndefined();
    expect(trafficFlow({ highway: 'residential', area: 'yes' })).toBeUndefined();
    expect(trafficFlow({ railway: 'rail' })).toBeUndefined();
  });

  it('has two smooth daily peaks, with a busy motorway and quiet residential streets', () => {
    const motorway = trafficFlow({ highway: 'motorway' })!;
    const residential = trafficFlow({ highway: 'residential' })!;
    for (const flow of [motorway, residential]) {
      const at = (hour: number) => trafficDensity(flow, hour);
      expect(at(4)).toBeLessThan(at(0));
      expect(at(0)).toBeLessThan(at(12));
      expect(at(12)).toBeLessThan(at(8));
      expect(at(18)).toBe(at(8));
      expect(at(7.5)).toBeCloseTo((at(7) + at(8)) / 2);
      expect(at(-0.01)).toBeCloseTo(at(23.99));
      expect(at(23.99999)).toBeCloseTo(at(0), 5);
    }
    expect(trafficDensity(motorway, 0)).toBeGreaterThan(0.4);
    expect(trafficDensity(residential, 8)).toBeLessThan(0.4);
    expect(trafficDensity(trafficFlow({ highway: 'motorway_link' })!, 0)).toBe(trafficDensity(motorway, 0));
    expect(trafficDensity(trafficFlow({ highway: 'residential', surface: 'gravel' })!, 8)).toBe(residential.peak);
    expect(trafficFlow({ highway: 'unclassified' })).toBeDefined();
  });

  it('a gravel road carries fewer, slower cars', () => {
    const paved = trafficFlow({ highway: 'tertiary' })!, gravel = trafficFlow({ highway: 'tertiary', surface: 'gravel' })!;
    expect(gravel.spacing).toBeGreaterThan(paved.spacing);
    expect(gravel.speed).toBeLessThan(paved.speed);
  });
});

describe('lanes', () => {
  it('two-way: each direction on its own right, inside the carriageway', () => {
    const lanes = trafficLanes(4, false, false, 14);
    expect(lanes.map((l) => l.dir)).toEqual([1, 1, -1, -1]);
    for (const l of lanes) {
      expect(l.offset).toBeGreaterThan(0);
      expect(l.offset).toBeLessThan(7);
    }
    // the lane by the centreline is the fast one
    expect(lanes[0].speed).toBeGreaterThan(lanes[1].speed);
    expect(lanes[1].speed).toBe(1);
  });

  it('one-way: every lane the same way across the whole width; oneway=-1 against the drawing direction', () => {
    const lanes = trafficLanes(2, true, false, 8);
    expect(lanes.map((l) => l.dir)).toEqual([1, 1]);
    expect(lanes.map((l) => l.offset)).toEqual([-2, 2]);
    expect(trafficLanes(1, true, true, 4)).toEqual([{ offset: 0, dir: -1, speed: 1 }]);
  });

  it('a two-way road without lanes still has one lane each way', () => {
    expect(trafficLanes(1, false, false, 6).map((l) => l.dir)).toEqual([1, -1]);
    expect(trafficLanes(NaN, false, false, 6)).toHaveLength(2);
  });
});

describe('TrafficBuilder', () => {
  const flow = { spacing: 50, speed: 20, minimum: 0.125, peak: 0.75 };
  const piece = (d0: number, d1: number) => [d0, 0, 0, d0, d1, 0, 0, d1];

  it('stores a lane once, including only lights facing the incoming traffic', () => {
    const b = new TrafficBuilder();
    b.addWay([...piece(400, 500), ...piece(500, 600)], 1000, flow, trafficLanes(1, true, false, 4), 7, 2, [
      { d: 430, dir: -1, cycle: 65, start: 31, green: 27, duty: true },
      { d: 560, dir: 1, cycle: 65, start: 1, green: 23, duty: true },
    ]);
    const { ways, cars } = b.result();
    expect(ways.length).toBe(2 * WAY_PIECE_FLOATS);
    expect([...cars]).toEqual([0, 2, 1000, 0, 50, 20, 7, 1, 1, 2, 0.125, 0.75, 560, 65, 1, 23, 1]);
  });

  it('ways index their pieces one after another; lanes of a way differ in seed', () => {
    const b = new TrafficBuilder();
    b.addWay(piece(0, 40), 40, flow, trafficLanes(2, false, false, 7), 100, 0);
    b.addWay(piece(0, 40), 40, flow, trafficLanes(2, false, false, 7), 200, 0);
    const { cars } = b.result();
    const rows = [...Array(cars.length / LANE_STRIDE)].map((_, i) => [...cars.slice(i * LANE_STRIDE, (i + 1) * LANE_STRIDE)]);
    expect(new Set(rows.map((r) => r[0]))).toEqual(new Set([0, 1]));
    expect(new Set(rows.filter((r) => r[0] === 0).map((r) => r[6])).size).toBe(2);
  });

  it('nothing from a way outside the tile, of no length, or with broken numbers', () => {
    const b = new TrafficBuilder();
    b.addWay([], 500, flow, trafficLanes(2, false, false, 7), 1, 0);
    b.addWay(piece(0, 10), 0, flow, trafficLanes(2, false, false, 7), 1, 0);
    b.addWay([NaN, 0, 0, 0, 1, 0, 0, 1], 10, flow, trafficLanes(2, false, false, 7), 1, 0);
    const { ways, cars } = b.result();
    expect(ways.length).toBe(0);
    expect(cars.length).toBe(0);
  });

  it('a way has the same seed in every tile', () => {
    expect(waySeed(29.1234567, 36.7654321)).toBe(waySeed(29.1234567, 36.7654321));
    expect(waySeed(29.1234567, 36.7654321)).not.toBe(waySeed(29.1234568, 36.7654321));
    expect(waySeed(-179.9, -80)).toBeGreaterThanOrEqual(0);
    expect(waySeed(-179.9, -80)).toBeLessThan(65536);
  });
});

describe('vehicle mesh', () => {
  it('two boxes and four lamps as triangles, then the two light points', () => {
    expect(CAR_MESH).toEqual({ first: 0, count: 2 * 36 + 4 * 6 });
    expect(CAR_LIGHT_POINTS).toEqual({ first: CAR_MESH.count, count: 2 });
    expect(CAR_GEOMETRY.length).toBe((CAR_MESH.count + 2) * CAR_VERTEX_FLOATS);
    for (let i = 0; i < CAR_GEOMETRY.length; i += CAR_VERTEX_FLOATS) {
      expect(Math.hypot(CAR_GEOMETRY[i + 3], CAR_GEOMETRY[i + 4], CAR_GEOMETRY[i + 5])).toBe(1);
    }
    expect(CAR_SHAPES.reduce((s, c) => s + c.share, 0)).toBeCloseTo(1, 6);
  });

  it('the shader interpolates only within the time spent on this piece', () => {
    expect(CAR_VS).toContain('const vec4 BODY_BOX[3] = vec4[3](vec4(0.00, 0.55, 4.40, 0.70)');
    expect(CAR_VS).toContain('uCarTime < aStart.w || uCarTime >= aEnd.w');
    expect(CAR_VS).toContain('vLogW = logW(gl_Position);');
  });
});

describe('traffic of a tile', () => {
  const TILE: Tile = { z: 14, x: 9518, y: 6396 };
  const GRID = 16;
  const tin = buildTerrainTin(TILE, GRID, new Float32Array((GRID + 1) * (GRID + 1)).fill(100));
  const surface = tinSampler(tin, TILE);
  const b = tileBounds(TILE);
  const midLat = (b.north + b.south) / 2, w = b.east - b.west;
  const build = (tags: Record<string, string>, lon0 = b.west - w, lon1 = b.east + w) => {
    const data: OsmTileData = { areas: [], points: [], buildings: [], lines: [{ points: [[lon0, midLat], [lon1, midLat]], tags }] };
    return buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: surface, tin }).traffic;
  };
  const rows = (a: Float32Array, n: number) => [...Array(a.length / n)].map((_, i) => [...a.slice(i * n, (i + 1) * n)]);

  it('a road across the tile: its pieces lie on the terrain inside the tile, in order along the way', () => {
    const { ways, cars } = build({ highway: 'primary' });
    const pieces = rows(ways, WAY_PIECE_FLOATS);
    expect(pieces.length).toBeGreaterThan(0);
    const size = pieces[pieces.length - 1][7] - pieces[0][3];
    // the way is three tiles long; the tile's share is its middle third
    expect(pieces[0][3]).toBeCloseTo(size, -1);
    for (let i = 0; i < pieces.length; i++) {
      const [ax, ay, , d0, bx, by, , d1] = pieces[i];
      expect(d1).toBeGreaterThan(d0);
      expect(bx).toBeGreaterThan(ax);
      expect(bx - ax).toBeCloseTo(d1 - d0, 0);
      // on the flat terrain at 100 m, raised by the road's bias
      expect(ay).toBeGreaterThan(100);
      expect(ay).toBeLessThan(103);
      expect(by).toBeCloseTo(ay, 6);
      if (i) expect(d0).toBeCloseTo(pieces[i - 1][7], 3);
    }
    const lanes = rows(cars, LANE_STRIDE);
    // four lanes, two each way
    expect(new Set(lanes.map((s) => `${s[3]}/${s[8]}`)).size).toBe(4);
    expect(lanes.every((s) => s.every(Number.isFinite))).toBe(true);
  });

  it('higher density on a motorway than on a residential street', () => {
    const density = (highway: string) => rows(build({ highway }).cars, LANE_STRIDE).reduce((sum, lane) => sum + 1 / lane[4], 0);
    expect(density('motorway')).toBeGreaterThan(density('residential') * 3);
  });

  it('no cars in a tunnel, on a footway, or on a way that does not reach the tile', () => {
    expect(build({ highway: 'primary', tunnel: 'yes' }).cars.length).toBe(0);
    for (const highway of ['road', 'service', 'track', 'footway', 'living_street', 'busway']) {
      expect(build({ highway }).cars.length).toBe(0);
    }
    expect(build({ highway: 'primary' }, b.east + w, b.east + 2 * w).cars.length).toBe(0);
  });

  it('a single-point way gives nothing', () => {
    const data: OsmTileData = { areas: [], points: [], buildings: [], lines: [{ points: [[(b.west + b.east) / 2, midLat]], tags: { highway: 'primary' } }] };
    expect(buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: surface, tin }).traffic.cars.length).toBe(0);
  });
});
