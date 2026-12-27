import { describe, expect, it, vi } from 'vitest';
import { vec3, vec4 } from 'gl-matrix';
import { CLEARANCE_M, LaneFlow, STOP_M, TRAFFIC_HZ, vehicleSize } from '../src/world/traffic-flow';
import { TrafficScene, TrafficTile, type CarBatch } from '../src/world/traffic-scene';
import { CAR_STRIDE, TrafficBuilder, trafficFlow, trafficLanes } from '../src/world/traffic';
import { solarHour } from '../src/engine/palette';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { data, osmMeshOf, road } from './roads-helpers';

const gate = { distance: 500, cycle: 60, start: 0, green: 27, duty: false };
const flowAt = (time: number, duty = false, hour = 12) => {
  const flow = new LaneFlow(900, 15, 65, 177, [{ ...gate, duty }]);
  flow.advance(time * TRAFFIC_HZ, hour);
  return flow;
};
const cars = (flow: LaneFlow) => {
  const rows: { id: number; from: number; to: number }[] = [];
  flow.cars((id, from, to) => rows.push({ id, from, to }));
  return rows;
};

describe('cumulative traffic', () => {
  it('measures clearance from the actual bumpers, including an offset trailer', () => {
    const sedan = vehicleSize(0xffff), lorry = vehicleSize(0x1200);
    expect(sedan.front + CLEARANCE_M + sedan.rear).toBeCloseTo(5.9);
    expect(sedan.front + CLEARANCE_M + lorry.rear).toBeCloseTo(14);
    expect(lorry.front + CLEARANCE_M + sedan.rear).toBeCloseTo(5.8);
    expect(lorry.front + CLEARANCE_M + lorry.rear).toBeCloseTo(13.9);
  });

  it('a red light builds a stationary queue, then releases the head first', () => {
    const flow = flowAt(59);
    const queued = cars(flow).filter(c => c.from < 500 && c.to - c.from < 0.01);
    expect(queued.length).toBeGreaterThanOrEqual(3);
    expect(queued.at(-1)!.to).toBeLessThanOrEqual(500 - STOP_M);
    flow.advance(61 * TRAFFIC_HZ, 12);
    const opening = cars(flow);
    expect(opening.find(c => c.id === queued.at(-1)!.id)!.to).toBeGreaterThan(queued.at(-1)!.to + 1);
    expect(opening.find(c => c.id === queued[0].id)!.to).toBeCloseTo(queued[0].to, 1);
  });

  it('keeps vehicle identities and monotone positions across ticks and blocks every red crossing', () => {
    const flow = flowAt(29);
    let previous = cars(flow);
    for (let tick = 29 * TRAFFIC_HZ + 1; tick < 90 * TRAFFIC_HZ; tick++) {
      flow.advance(tick, 12);
      const next = cars(flow);
      for (let i = 0; i < next.length; i++) {
        const c = next[i], last = previous.find(p => p.id === c.id);
        if (last) expect(c.from).toBeCloseTo(last.to, 6);
        expect(c.to).toBeGreaterThanOrEqual(c.from - 1e-7);
        expect(c.to - c.from).toBeLessThanOrEqual(15 / TRAFFIC_HZ + 1e-7);
        if (i) {
          const follower = next[i - 1];
          const gap = vehicleSize(flow.appearance(c.id)).rear + CLEARANCE_M + vehicleSize(flow.appearance(follower.id)).front;
          expect(c.to - follower.to).toBeGreaterThanOrEqual(gap - 1e-7);
        }
        if (tick >= 30 * TRAFFIC_HZ && tick < 60 * TRAFFIC_HZ && c.from <= 500 - STOP_M) expect(c.to).toBeLessThanOrEqual(500 - STOP_M);
      }
      previous = next;
    }
  });

  it('holds a delayed vehicle when a downstream light turns red before it arrives', () => {
    const gates = [115, 367, 605].map((distance, shift) => ({ ...gate, distance, start: -15 * shift }));
    const flow = new LaneFlow(720, 12, 55, 22000, gates);
    let held = false;
    for (let tick = 0; tick < 90 * TRAFFIC_HZ; tick++) {
      flow.advance(tick, 12);
      flow.cars((_, from, to) => {
        if (tick >= 60 * TRAFFIC_HZ && from <= 605 - STOP_M) {
          expect(to).toBeLessThanOrEqual(605 - STOP_M);
          held ||= to === 605 - STOP_M;
        }
      });
    }
    expect(held).toBe(true);
  });

  it('keeps moving on a flashing yellow, even after a backward seek', () => {
    const flow = flowAt(92, true, 2);
    flow.advance(59 * TRAFFIC_HZ, 2);
    for (const c of cars(flow)) expect(c.to - c.from).toBeCloseTo(15 / TRAFFIC_HZ, 5);
  });
});

function tile(start: number, end: number, signal: boolean, reverse = false) {
  const builder = new TrafficBuilder();
  const length = end - start;
  builder.addWay([0, 0, 0, 0, length, 0, 0, length], length, { minimum: 1, peak: 1, spacing: 52, speed: 15 },
    trafficLanes(1, true, reverse, 4), 177, 2, signal ? [{ ...gate, dir: reverse ? -1 : 1, d: 35 }] : []);
  const { ways, cars } = builder.result();
  return new TrafficTile(ways, cars, vec4.fromValues(start, 0, 0, 0));
}
const rows = (batch: CarBatch) => Array.from({ length: batch.count }, (_, i) => batch.rows.slice(i * CAR_STRIDE, (i + 1) * CAR_STRIDE));

describe('traffic detail', () => {
  it('joins adjacent tiles, queues upstream of a red light and skips sub-tick uploads', () => {
    const scene = new TrafficScene(), eye = vec3.create();
    const tiles = [tile(-500, 0, false), tile(0, 300, true)];
    expect(scene.update(tiles, 59, 12, eye, 1000, 2500)).toBe(true);
    expect(scene.update(tiles, 59.1, 12, eye, 1000, 2500)).toBe(false);
    expect(rows(scene.near).filter(r => r[0] < 0 && Math.abs(r[4] - r[0]) < 0.01).length).toBeGreaterThan(1);
    expect(scene.far.count).toBe(0);
  });

  it('distant cars move freely through red and switch to meshes as the camera approaches', () => {
    const scene = new TrafficScene(), tiles = [tile(0, 900, true, true)];
    scene.update(tiles, 58, 12, vec3.fromValues(0, 1500, 0), 800, 2100);
    expect(scene.near.count).toBe(0);
    expect(scene.far.count).toBeGreaterThan(0);
    for (const r of rows(scene.far)) expect(r[4]).toBeLessThan(r[0]);
    scene.update(tiles, 59, 12, vec3.create(), 1000, 2100);
    expect(scene.far.count).toBe(0);
    expect(rows(scene.near).filter(r => r[0] > 35 && Math.abs(r[4] - r[0]) < 0.01).length).toBeGreaterThan(2);
  });

  it('uses the same stop lines and phases as the mesh of a mapped intersection', () => {
    const ew = road({ highway: 'secondary' }, [[8, 32], [32, 32], [56, 32]]);
    const ns = road({ highway: 'tertiary' }, [[32, 8], [32, 32], [32, 56]]);
    const town = data([ew, ns], [], [{ at: ew.points[1], tags: { highway: 'traffic_signals' } }]);
    const { opts, cover } = osmMeshOf(town, () => 0);
    const { ways, cars } = buildOsmMesh({ ...opts, cover }).traffic;
    const tiles = [new TrafficTile(ways, cars, vec4.create())];
    const scene = new TrafficScene();
    const main = cover.signals.find(s => Math.abs(s.facing[0]) > 0.9)!;
    scene.update(tiles, main.start + main.cycle - 5, 12, vec3.create(), 1500, 3500);
    const stopped = rows(scene.near).filter(r => Math.hypot(r[0] - r[4], r[2] - r[6]) < 0.01);
    expect(stopped.some(r => r[0] < 0 && r[8] > 0)).toBe(true);
    expect(stopped.some(r => r[0] > 0 && r[8] < 0)).toBe(true);
    expect(stopped.every(r => Math.abs(r[10]) < Math.abs(r[8]))).toBe(true);
  });
});

function section(a: number, b: number, count: number, reverse = false, stop = false) {
  const builder = new TrafficBuilder();
  const length = b - a;
  builder.addWay([0, 0, 0, 0, length, 0, 0, length], length, { minimum: 1, peak: 1, spacing: 60, speed: 15 },
    trafficLanes(count, true, reverse, count * 3.5), a + 900, 2,
    stop ? [{ ...gate, dir: reverse ? -1 : 1, d: reverse ? 12 : length - 12 }] : []);
  const { ways, cars } = builder.result();
  return new TrafficTile(ways, cars, vec4.fromValues(a, 0, 0, 0));
}

describe('changes in lane count', () => {
  it.each([
    { reverse: false, stop: false, far: false },
    { reverse: true, stop: true, far: false },
    { reverse: false, stop: true, far: true },
  ])('keeps each car through 3/2/1/3 lanes with %o', ({ reverse, stop, far }) => {
    const scene = new TrafficScene();
    const tiles = [section(-400, -100, 3, reverse), section(-100, 0, 2, reverse),
      section(0, 100, 1, reverse), section(100, 400, 3, reverse, stop)];
    const eye = vec3.fromValues(0, far ? 1600 : 0, 0);
    const crossings = [0, 0, 0];
    const slots = new Set<number>();
    let maxShift = 0, stopped = 0;
    for (let tick = 0; tick < 100 * TRAFFIC_HZ; tick++) {
      scene.update(tiles, tick / TRAFFIC_HZ, 12, eye, 1500, 3500);
      const cars = rows(far ? scene.far : scene.near);
      for (const r of cars) {
        if (r[0] < -150) slots.add(r[2]);
        maxShift = Math.max(maxShift, Math.abs(r[6] - r[2]));
        if (r[0] === r[4] && r[0] > 100) stopped++;
        const join = [-100, 0, 100].indexOf(r[4]);
        if (join < 0 || r[7] === 1) continue;
        const next = cars.filter(other => other[11] === r[11] && other[0] === r[4]);
        expect(next).toHaveLength(1);
        expect(next[0][2]).toBeCloseTo(r[6], 5);
        expect(next[0][3]).toBeCloseTo(r[7], 5);
        crossings[join]++;
      }
    }
    expect(slots.size).toBe(3);
    expect(Math.min(...crossings)).toBeGreaterThan(8);
    expect(maxShift).toBeGreaterThan(0);
    expect(maxShift).toBeLessThan(1.2);
    expect(stopped > 0).toBe(stop && !far);
  });

  it('queues abreast before a narrowing and merges into a single spaced line', () => {
    const builder = new TrafficBuilder();
    const profile = { minimum: 1, peak: 1, spacing: 40, speed: 15 };
    builder.addWay([-500, 0, 0, 0, 0, 0, 0, 500], 500, profile, trafficLanes(2, true, false, 7),
      177, 2, [{ ...gate, dir: 1, d: 410 }]);
    builder.addWay([0, 0, 0, 0, 300, 0, 0, 300], 300, profile, trafficLanes(1, true, false, 3.5), 122, 2);
    const { ways, cars } = builder.result();
    const tiles = [new TrafficTile(ways, cars, vec4.create())];
    const scene = new TrafficScene(), eye = vec3.create();
    const waiting = new Set<number>();
    // Allow the tail released on green to drive the 90 m to the merge.
    for (let tick = 0; tick < 100 * TRAFFIC_HZ; tick++) {
      scene.update(tiles, tick / TRAFFIC_HZ, 8, eye, 1000, 2500, false, undefined, 2);
      const batch = rows(scene.near);
      if (tick === 59 * TRAFFIC_HZ) {
        for (const z of [-1.75, 1.75]) {
          const queue = batch.filter(r => r[2] === z && r[0] <= -90 && r[0] === r[4]).sort((a, b) => b[0] - a[0]);
          expect(queue.length).toBeGreaterThan(2);
          expect(queue[0][0]).toBe(-90 - STOP_M);
          expect(queue[0][0] - queue[1][0]).toBeCloseTo(5.9, 3);
          for (const r of queue) waiting.add(r[11]);
        }
      }
      if (tick < 60 * TRAFFIC_HZ) continue;
      const merged = batch.filter(r => r[0] >= -16 && r[3] === 0).sort((a, b) => a[0] - b[0]);
      for (let i = 0; i < merged.length; i++) {
        const r = merged[i];
        if (r[0] > 0) waiting.delete(r[11]);
        if (!i) continue;
        const behind = merged[i - 1];
        const gap = r[0] - vehicleSize(r[11]).rear - behind[0] - vehicleSize(behind[11]).front;
        expect(gap).toBeGreaterThanOrEqual(CLEARANCE_M - 1e-4);
      }
    }
    expect(waiting.size).toBe(0);
  });

  it('keeps the through lanes straight across a short, widened junction', () => {
    const scene = new TrafficScene();
    const tiles = [section(-200, 0, 2), section(0, 7, 5), section(7, 13, 5), section(13, 200, 2)];
    const offsets = new Set<number>();
    for (let tick = 0; tick < 160; tick++) {
      scene.update(tiles, tick / TRAFFIC_HZ, 12, vec3.create(), 1500, 3500);
      for (const row of rows(scene.near)) if (row[0] >= 0 && row[0] < 13) offsets.add(row[2]);
    }
    expect(offsets).toEqual(new Set([-1.75, 1.75]));
  });

  it('gives the straight 3-to-2 continuation priority over a side road loaded first', () => {
    const spur = new TrafficBuilder();
    const length = Math.hypot(150, 80);
    spur.addWay([-150, 0, -80, 0, 0, 0, 0, length], length, { minimum: 1, peak: 1, spacing: 65, speed: 13 },
      trafficLanes(1, true, false, 3.5), 24, 2);
    const { ways, cars } = spur.result();
    const tiles = [new TrafficTile(ways, cars, vec4.create()), section(-300, 0, 3), section(0, 300, 2)];
    const scene = new TrafficScene();
    const seen = new Set<number>();
    for (let tick = 0; tick < 180; tick++) {
      scene.update(tiles, tick / TRAFFIC_HZ, 12, vec3.create(), 1500, 3500);
      const batch = rows(scene.near);
      for (const r of batch) {
        if (r[4] !== 0 || r[7] === 1 || r[10] > 0.4) continue;
        expect(batch.some(n => n[0] === 0 && n[2] === r[6] && n[11] === r[11])).toBe(true);
        seen.add(r[6]);
      }
    }
    expect(seen).toEqual(new Set([-1.75, 1.75]));
  });
});

describe('daily density in the scene', () => {
  function roads(highway: string, signal: boolean) {
    const builder = new TrafficBuilder();
    const flow = trafficFlow({ highway })!;
    const lanes = trafficLanes(1, true, false, 3.5);
    for (let i = 0; i < 40; i++) {
      const z = 6 * i;
      builder.addWay([-500, 0, z, 0, 500, 0, z, 1000], 1000, flow, lanes, 1613 * i, 0,
        signal ? [{ ...gate, dir: 1, d: 500 }] : []);
    }
    const { ways, cars } = builder.result();
    return [new TrafficTile(ways, cars, vec4.create())];
  }

  it.each([
    { signal: false, far: false },
    { signal: true, far: false },
    { signal: true, far: true },
  ])('follows longitude at the same instant with %o', ({ signal, far }) => {
    const time = new Date(Date.UTC(2026, 11, 14, 4));
    const scene = new TrafficScene();
    const eye = vec3.fromValues(0, far ? 1700 : 0, 0);
    const batch = far ? scene.far : scene.near;
    const count = (tiles: TrafficTile[], lon: number) => {
      expect(scene.update(tiles, time.getTime() / 1000, solarHour(time, lon), eye, 1500, 3500)).toBe(true);
      return batch.count;
    };
    const main = roads('motorway', signal);
    const peak = count(main, 60), midnight = count(main, -60);
    expect(midnight).toBeGreaterThan(peak * 0.30);
    expect(midnight).toBeLessThan(peak * 0.65);
    expect(count(main, 60)).toBe(peak);
    const local = roads('residential', signal);
    const busy = count(local, 60);
    expect(busy).toBeLessThan(midnight / 4);
    expect(busy).toBeGreaterThan(10);
    expect(count(local, -60)).toBeLessThan(busy / 3);
  });

  it.each([
    { signal: false, far: false },
    { signal: true, far: false },
    { signal: true, far: true },
  ])('rescales or disables demand in the same tick with %o', ({ signal, far }) => {
    const scene = new TrafficScene(), tiles = roads('secondary', signal);
    const eye = vec3.fromValues(0, far ? 1700 : 0, 0);
    const batch = far ? scene.far : scene.near;
    const count = (density: number) => {
      scene.update(tiles, 59, 8, eye, 1500, 3500, false, undefined, density);
      return batch.count;
    };
    expect(scene.update(tiles, 59, 8, eye, 1500, 3500)).toBe(true);
    const usual = batch.count;
    expect(usual).toBeGreaterThan(50);
    expect(count(0.5)).toBeLessThan(usual * 0.65);
    expect(count(2)).toBeGreaterThan(usual * 1.65);
    expect(count(0)).toBe(0);
    expect(count(1)).toBe(usual);
    expect(scene.update(tiles, 59, 8, eye, 1500, 3500)).toBe(false);
  });

  it('wakes an empty view on the next simulation tick at low density', () => {
    const scene = new TrafficScene(), tiles = roads('residential', false);
    scene.update(tiles, 180, 8, vec3.create(), 1500, 3500, false, undefined, 0.0001);
    expect(scene.near.count + scene.far.count).toBe(0);
    expect(scene.needsFrame(180.1)).toBe(false);
    expect(scene.needsFrame(180.25)).toBe(true);
  });

  it('preserves existing cars during a morning increase and across midnight', () => {
    for (const signal of [true, false]) {
      const tiles = roads('secondary', signal), scene = new TrafficScene();
      for (const hour of [6.5, 23.99999]) {
        scene.update(tiles, 59, hour, vec3.create(), 1500, 3500);
        const before = rows(scene.near);
        scene.update(tiles, 59.25, (hour + 0.25 / 3600) % 24, vec3.create(), 1500, 3500);
        const after = rows(scene.near);
        for (const r of before) {
          if (r[4] >= 500) continue;
          expect(after.some(n => n[11] === r[11] && n[0] === r[4] && n[2] === r[6])).toBe(true);
        }
      }
    }
  });
});

describe('junction traffic', () => {
  const eye = vec3.create();
  function arm(x: number, z: number, reverse = false, height = 0, stop = false) {
    const b = new TrafficBuilder();
    const length = Math.hypot(x, z);
    b.addWay([0, height, 0, 0, x, height, z, length], length,
      { speed: 15, spacing: 52, peak: 1, minimum: 1 }, trafficLanes(1, true, reverse, 3.5),
      1600 + 3 * x + z, 2, stop ? [{ ...gate, d: 12, dir: -1 }] : []);
    const { ways, cars } = b.result();
    return new TrafficTile(ways, cars, vec4.create());
  }

  it('eventually drains a ring with one exit and no incoming traffic', () => {
    const builder = new TrafficBuilder();
    const profile = { minimum: 1, peak: 1, spacing: 32, speed: 12 };
    const lanes = trafficLanes(2, true, false, 7);
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4, next = angle + Math.PI / 4;
      const length = 60 * Math.sin(Math.PI / 8);
      builder.addWay([30 * Math.cos(angle), 0, 30 * Math.sin(angle), 0,
        30 * Math.cos(next), 0, 30 * Math.sin(next), length], length, profile, lanes, 71 * i, 2);
    }
    builder.addWay([30, 0, 0, 0, 130, 0, 80, 128], 128, profile, lanes, 45, 2);
    const { ways, cars } = builder.result();
    const tiles = [new TrafficTile(ways, cars, vec4.create())];
    const scene = new TrafficScene();
    scene.update(tiles, 0, 8, eye, 600, 1500);
    expect(rows(scene.near).filter(r => Math.hypot(r[0], r[2]) < 35).length).toBeGreaterThan(3);
    for (let tick = 1; tick <= 240 * TRAFFIC_HZ; tick++) scene.update(tiles, tick / TRAFFIC_HZ, 8, eye, 600, 1500);
    expect(scene.near.count).toBe(0);
  });

  it('carries the same car around both arms of a T across tiles and a view refresh', () => {
    const scene = new TrafficScene();
    const tiles = [arm(-250, 0, true), arm(0, 250), arm(0, -250)];
    const exits = new Set<number>();
    let previous: Float32Array[] = [], turns = 0;
    for (let tick = 0; tick < 360; tick++) {
      if (tick === 100) tiles.push(tile(800, 900, false));
      scene.update(tiles, tick / TRAFFIC_HZ, 8, eye, 600, 1500);
      const batch = rows(scene.near);
      for (const r of previous) {
        if (Math.hypot(r[4], r[6]) > 40 || r[7] < 1) continue;
        const next = batch.filter(n => n[11] === r[11] && n[3] === 0);
        expect(next).toHaveLength(1);
        expect(next[0][0]).toBeCloseTo(r[4], 5);
        expect(next[0][2]).toBeCloseTo(r[6], 5);
        expect(next[0][12]).toBeCloseTo(r[8], 5);
        expect(next[0][14]).toBeCloseTo(r[10], 5);
      }
      for (const r of batch) {
        if (Math.hypot(r[0], r[2]) > 25) continue;
        expect(Math.hypot(r[4] - r[0], r[6] - r[2])).toBeLessThan(4);
        if (r[7] === 1) continue;
        const next = batch.find(n => n[11] === r[11] && n[3] === r[7])!;
        expect(next[0]).toBeCloseTo(r[4], 5);
        expect(next[2]).toBeCloseTo(r[6], 5);
        expect(next[12]).toBeCloseTo(r[8], 5);
        expect(next[14]).toBeCloseTo(r[10], 5);
        expect(r[8]).toBeGreaterThan(0.3);
        expect(Math.abs(r[10])).toBeGreaterThan(0.3);
        exits.add(Math.sign(next[10]));
        turns++;
      }
      previous = batch;
    }
    expect(exits).toEqual(new Set([-1, 1]));
    expect(turns).toBeGreaterThan(10);
  });

  it('preserves a turn during a same-tick rebuild and returns to free flow at distance', () => {
    const tiles = [arm(-200, 0, true), arm(0, 200)];
    const scene = new TrafficScene();
    for (let tick = 0; tick < 120; tick++) {
      const time = tick / TRAFFIC_HZ;
      scene.update(tiles, time, 8, eye, 600, 2000);
      const before = rows(scene.near);
      if (!before.some(r => r[8] > 0.3 && r[10] > 0.3)) continue;
      scene.update(tiles, time, 8, eye, 600, 2000, true);
      expect(rows(scene.near)).toEqual(before);
      scene.update(tiles, time, 8, vec3.fromValues(0, 1600, 0), 600, 2000);
      expect(scene.near.count).toBe(0);
      expect(scene.far.count).toBeGreaterThan(0);
      expect(rows(scene.far).every(r => r[8] === 0 || r[10] === 0)).toBe(true);
      return;
    }
    throw new Error('Expected a vehicle on the arc');
  });

  it('removes vanished exits and reattaches a new branch without resetting the surviving turn', () => {
    const scene = new TrafficScene();
    const approach = arm(-240, 0, true), north = arm(0, -240), south = arm(0, 240);
    const tiles = [approach, north];
    let tick = 0, turns = 0;
    for (; tick < 120; tick++) {
      const seconds = tick / TRAFFIC_HZ;
      scene.update(tiles, seconds, 8, eye, 600, 1500);
      const turning = rows(scene.near).find(r => r[8] > 0.3 && r[10] < -0.3);
      if (!turning) continue;
      tiles.push(south);
      scene.update(tiles, seconds, 8, eye, 600, 1500);
      expect(rows(scene.near)).toContainEqual(turning);
      break;
    }
    expect(tick).toBeLessThan(120);
    for (const remaining of [south, north, south]) {
      for (let i = 0; i < 120; i++) {
        scene.update([approach, remaining], ++tick / TRAFFIC_HZ, 8, eye, 600, 1500);
        for (const r of rows(scene.near)) {
          expect(remaining === south ? r[2] : -r[2]).toBeGreaterThanOrEqual(0);
          if (r[7] < 1 && r[0] < 0) turns++;
        }
      }
    }
    expect(turns).toBeGreaterThan(8);
  });

  it('rounds bends inside a way and supplies continuous headings for every frame', () => {
    const b = new TrafficBuilder();
    b.addWay([-80, 0, 0, 0, 0, 0, 0, 80, 0, 0, 0, 80, 0, 0, 80, 160], 160,
      { speed: 12, spacing: 45, peak: 1, minimum: 1 }, trafficLanes(2, false, false, 7), 123, 0);
    const { ways, cars } = b.result();
    const tiles = [new TrafficTile(ways, cars, vec4.create())];
    const scene = new TrafficScene();
    let rotating = 0;
    for (let tick = 0; tick < 120; tick++) {
      scene.update(tiles, tick / TRAFFIC_HZ, 8, eye, 400, 600);
      for (const r of rows(scene.near)) {
        if (Math.hypot(r[0], r[2]) > 15) continue;
        const dot = r[12] * r[8] + r[14] * r[10];
        expect(dot).toBeGreaterThan(0.94);
        if (dot < 0.999) rotating++;
      }
    }
    expect(rotating).toBeGreaterThan(20);
  });

  it('takes both the straight and diverging paths without reversing or joining a bridge', () => {
    const tiles = [arm(-200, 0, true), arm(200, 0), arm(180, 120), arm(-200, 0), arm(0, -200, false, 6)];
    const scene = new TrafficScene();
    const exits = new Set<string>();
    for (let tick = 0; tick < 480; tick++) {
      scene.update(tiles, tick / TRAFFIC_HZ, 8, eye, 600, 1500);
      const batch = rows(scene.near);
      for (const r of batch) {
        if (r[8] < 0.5 || r[7] === 1 || r[0] < -12 || r[0] > 12) continue;
        const next = batch.find(n => n[3] === r[7] && n[11] === r[11])!;
        expect(next[1]).toBe(0);
        expect(next[8]).toBeGreaterThan(0);
        exits.add(next[10] > 0.1 ? 'fork' : 'straight');
      }
    }
    expect(exits).toEqual(new Set(['fork', 'straight']));
  });

  it('holds turns on red, then releases them to the outgoing lane', () => {
    const scene = new TrafficScene(), tiles = [arm(-300, 0, true, 0, true), arm(0, 300)];
    let crossings = 0;
    for (let tick = 32 * TRAFFIC_HZ; tick < 80 * TRAFFIC_HZ; tick++) {
      scene.update(tiles, tick / TRAFFIC_HZ, 8, eye, 600, 1500);
      for (const r of rows(scene.near)) {
        if (tick < 60 * TRAFFIC_HZ && r[0] <= -12 - STOP_M) expect(r[4]).toBeLessThanOrEqual(-12 - STOP_M);
        if (tick >= 60 * TRAFFIC_HZ && r[7] < 1 && r[0] < 0) crossings++;
      }
    }
    expect(crossings).toBeGreaterThan(3);
  });

  it('turns from a one-way approach onto a shared node inside a mapped way', () => {
    const trunk = road({ highway: 'primary', lanes: '2' }, [[10, 32], [32, 32], [54, 32]]);
    const spur = road({ highway: 'primary', lanes: '1', oneway: 'yes' }, [[32, 10], [32, 32]]);
    const { opts, cover } = osmMeshOf(data([trunk, spur]), () => 0);
    const { ways, cars } = buildOsmMesh({ ...opts, cover }).traffic;
    const scene = new TrafficScene(), tiles = [new TrafficTile(ways, cars, vec4.create())];
    const sides = new Set<number>();
    for (let tick = 0; tick < 320; tick++) {
      scene.update(tiles, tick / TRAFFIC_HZ, 8, eye, 900, 1500);
      for (const r of rows(scene.near)) {
        if (r[7] < 1 && r[10] > 0.35 && Math.abs(r[2]) < 15) sides.add(Math.sign(r[8]));
      }
    }
    expect(sides).toEqual(new Set([-1, 1]));
  });
});

describe('streaming traffic tiles', () => {
  const eye = vec3.create();

  it('admits one new tile per frame, reprioritises on camera motion and drops stale requests', () => {
    const scene = new TrafficScene();
    const west = tile(-700, -550, false), centre = tile(0, 200, false), east = tile(400, 600, false);
    const frame = (tiles: TrafficTile[], camera = eye) => {
      scene.streamTiles(tiles, camera);
      scene.update(tiles, 0, 8, camera, 900, 2000);
      return tiles;
    };
    expect(frame([east, west, centre])).toEqual([centre]);
    expect(scene.pendingTiles).toBe(true);
    expect(frame([east, centre, west], vec3.fromValues(-400, 0, 0))).toEqual([centre, west]);
    expect(scene.pendingTiles).toBe(true);
    expect(frame([centre])).toEqual([centre]);
    expect(scene.pendingTiles).toBe(false);
    expect(rows(scene.near).every(r => r[0] >= 0 && r[0] <= 200)).toBe(true);
    expect(frame([])).toEqual([]);
    expect(scene.near.count + scene.far.count).toBe(0);
  });

  it('keeps an unrelated queue intact and only decodes the arriving tile', () => {
    const scene = new TrafficScene(), main = tile(-500, 0, false), light = tile(0, 300, true);
    scene.update([main, light], 59, 12, eye, 800, 2000);
    const before = rows(scene.near);
    expect(before.some(r => r[0] < 0 && r[4] === r[0])).toBe(true);
    const prepare = vi.spyOn(main, 'prepare');
    const neighbour = tile(1000, 1600, false);
    scene.update([main, light, neighbour], 59, 12, eye, 800, 2000);
    expect(scene.far.count).toBeGreaterThan(0);
    expect(rows(scene.near)).toEqual(before);
    scene.update([main, light], 59, 12, eye, 800, 2000);
    expect(scene.far.count).toBe(0);
    expect(rows(scene.near)).toEqual(before);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('splits and rejoins a chain across a missing tile, including its lane tapers', () => {
    const scene = new TrafficScene();
    const a = section(-500, -100, 3), b = section(-100, 100, 1), c = section(100, 500, 2);
    const snapshot = (tiles: TrafficTile[]) => {
      scene.update(tiles, 42, 8, eye, 800, 2000);
      return rows(scene.near).sort((x, y) => x[0] - y[0]);
    };
    const separated = snapshot([a, c]);
    const linked = snapshot([a, b, c]);
    expect(linked.some(r => Math.abs(r[0]) < 100)).toBe(true);
    expect(snapshot([a, c])).toEqual(separated);
    expect(snapshot([a, c, b])).toEqual(linked);
  });
});
