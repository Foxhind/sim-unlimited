import { describe, expect, it } from 'vitest';
import { vec3, vec4 } from 'gl-matrix';
import { LaneFlow, TRAFFIC_HZ } from '../src/world/traffic-flow';
import { TrafficScene, TrafficTile, type CarBatch } from '../src/world/traffic-scene';
import { CAR_STRIDE, TrafficBuilder, trafficLanes } from '../src/world/traffic';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { data, osmMeshOf, road } from './roads-helpers';

const gate = { distance: 500, phases: 3, shift: 0, duty: false };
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
  it('a red light builds a stationary queue, then releases the head first', () => {
    const flow = flowAt(59);
    const queued = cars(flow).filter(c => c.from < 500 && c.to - c.from < 0.01);
    expect(queued.length).toBeGreaterThanOrEqual(3);
    expect(queued.at(-1)!.to).toBeLessThanOrEqual(494);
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
        if (i) expect(c.to - next[i - 1].to).toBeGreaterThan(13.49);
        if (tick >= 30 * TRAFFIC_HZ && tick < 60 * TRAFFIC_HZ && c.from <= 494) expect(c.to).toBeLessThanOrEqual(494);
      }
      previous = next;
    }
  });

  it('holds a delayed vehicle when a downstream light turns red before it arrives', () => {
    const gates = [115, 367, 605].map((distance, shift) => ({ ...gate, distance, shift }));
    const flow = new LaneFlow(720, 12, 55, 22000, gates);
    let held = false;
    for (let tick = 0; tick < 90 * TRAFFIC_HZ; tick++) {
      flow.advance(tick, 12);
      flow.cars((_, from, to) => {
        if (tick >= 60 * TRAFFIC_HZ && from <= 599) {
          expect(to).toBeLessThanOrEqual(599);
          held ||= to === 599;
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
  builder.addWay([0, 0, 0, 0, length, 0, 0, length], length, { spacing: 52, speed: 15 },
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
    const shift = cover.signals[0].shift;
    scene.update(tiles, 59 - shift * 15, 12, vec3.create(), 1500, 3500);
    const stopped = rows(scene.near).filter(r => Math.hypot(r[0] - r[4], r[2] - r[6]) < 0.01);
    expect(stopped.some(r => r[0] < 0 && r[8] > 0)).toBe(true);
    expect(stopped.some(r => r[0] > 0 && r[8] < 0)).toBe(true);
    expect(stopped.every(r => Math.abs(r[10]) < Math.abs(r[8]))).toBe(true);
  });
});
