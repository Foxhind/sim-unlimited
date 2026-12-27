import { vec3, vec4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { CAR_STRIDE, TRAILER_BASE_M, TrafficBuilder, trafficLanes } from '../src/world/traffic';
import { steerVehicle, timeVehicle } from '../src/world/traffic-dynamics';
import { STOP_M, TRAFFIC_HZ, vehicleSize } from '../src/world/traffic-flow';
import { Route, type Vehicle } from '../src/world/traffic-routes';
import { TrafficScene, TrafficTile } from '../src/world/traffic-scene';

const sedan = 255, lorry = 0;
const dt = 1 / TRAFFIC_HZ;

function road(turn: boolean, signal = false, length = 120) {
  const builder = new TrafficBuilder();
  const flow = { minimum: 1, peak: 1, speed: 15, spacing: 50 };
  const lanes = trafficLanes(1, true, false, 3.5);
  builder.addWay(turn ? [0, 0, 0, 0, 0, 0, length, length] : [-length, 0, 0, 0, 0, 0, 0, length],
    length, flow, lanes, 43, 0, signal ? [{ d: 90, dir: 1, cycle: 60, start: 0, green: 27, duty: false }] : []);
  const { ways, cars } = builder.result();
  const route = new Route(new TrafficTile(ways, cars, vec4.create()).prepare()[0]);
  route.active = true;
  return route;
}

describe('near vehicle dynamics', () => {
  it.each([sedan, lorry])('brakes progressively, holds on red and accelerates from rest (%i)', paint => {
    const route = road(false, true);
    route.admit(paint, 0, 0, 15 * dt, []);
    const car = route.cars[0];
    let braking = 0;
    for (let tick = 30 * TRAFFIC_HZ; tick < 60 * TRAFFIC_HZ; tick++) {
      route.prepareSpace(tick, 8);
      const before = car.speed;
      route.advance(tick, 8);
      route.cold = false;
      expect(car.to).toBeLessThanOrEqual(90 - STOP_M);
      if (before > car.speed) braking++;
      expect(before - car.speed).toBeLessThanOrEqual(car.model.brake * dt + 1e-6);
    }
    expect(braking).toBeGreaterThan(10);
    expect(car.to).toBeCloseTo(90 - STOP_M, 2);
    expect(car.speed).toBe(0);
    for (let tick = 0; tick < TRAFFIC_HZ; tick++) {
      route.prepareSpace(tick, 8);
      route.advance(60 * TRAFFIC_HZ + tick, 8);
      expect(car.speed).toBeCloseTo(car.model.acceleration * (tick + 1) * dt);
    }
    expect(car.to - (90 - STOP_M)).toBeCloseTo(paint === lorry ? 0.55 : 1.2, 3);
  });

  it('reserves the common exit for the closest approach before they reach the node', () => {
    const first = road(false), second = road(false), exit = road(true);
    first.link(exit, true, 1, true, 0);
    second.link(exit, true, 1, false, 0);
    first.admit(sedan, 0, 115, 116, []);
    second.admit(lorry, 1, 114, 115, []);
    for (const route of [first, second, exit]) route.prepareSpace(0, 8);
    second.advance(0, 8);
    first.advance(0, 8);
    expect(first.cars[0].to).toBeGreaterThan(115);
    expect(second.cars[0].to).toBe(114);
  });

  it('can leave a blocked five-metre ring segment only before the turn starts', () => {
    for (const position of [0.5, 3]) {
      const segment = road(false, false, 5), blocked = road(true), open = road(true);
      segment.link(blocked, true, 1, true, 0);
      segment.link(open, true, 1, false, 0);
      segment.admit(sedan, 0, position, position, []);
      segment.cars[0].exit = segment.exits[0];
      blocked.space = -5;
      segment.prepareSpace(0, 8);
      segment.advance(0, 8);
      expect(segment.cars[0].exit?.target).toBe(position < 2.5 ? open : blocked);
    }
  });

  it('interpolates acceleration across a split tick with one crossing time', () => {
    const a = new Float32Array(CAR_STRIDE), b = new Float32Array(CAR_STRIDE);
    a[7] = b[3] = 0.25;
    b[7] = 1;
    timeVehicle(a, 0, 1);
    timeVehicle(b, 0, 1);
    expect(a[7]).toBe(0.5);
    expect(b[3]).toBe(a[7]);
    expect(a[19]).toBe(1);
    expect(b[19]).toBeCloseTo(1 / 3);
  });

  it('tracks the smaller turning circles of the tractor rear axle and the trailer bogie', () => {
    const state = { steer: 0, joint: 0, endSteer: 0, endJoint: 0 };
    const model = vehicleSize(lorry);
    const radius = 14, angle = 0.5 / radius;
    const row = new Float32Array(CAR_STRIDE);
    row[12] = 1;
    row[4] = radius * Math.sin(angle);
    row[6] = radius * (1 - Math.cos(angle));
    row[8] = Math.cos(angle);
    row[10] = Math.sin(angle);
    for (let i = 0; i < 160; i++) steerVehicle(state, model, row, true);
    const tractorRadius = Math.sqrt(radius ** 2 - model.base ** 2);
    expect(state.endSteer).toBeCloseTo(Math.asin(model.base / radius), 3);
    expect(state.endJoint).toBeCloseTo(Math.asin(TRAILER_BASE_M / tractorRadius), 3);
    const held = state.endJoint;
    row[4] = row[6] = 0;
    steerVehicle(state, model, row, true);
    expect(state.endJoint).toBe(held);
    row[4] = row[8] = 1;
    row[10] = 0;
    for (let i = 0; i < 50; i++) steerVehicle(state, model, row, true);
    expect(Math.abs(state.endJoint)).toBeLessThan(0.001);
  });

  it('carries steering and articulation across a junction and slows a lorry more than a car', () => {
    const drive = (paint: number) => {
      const scene = new TrafficScene();
      scene.update([], 0, 8, vec3.create(), 500, 1000);
      const approach = road(false), exit = road(true);
      approach.link(exit, true, 1, true, 0);
      const pool: Vehicle[] = [];
      approach.admit(paint, 0, 0, 15 * dt, pool);
      const car = approach.cars[0];
      let crossing = 0, joint = 0;
      for (let tick = 0; tick < 30 * TRAFFIC_HZ; tick++) {
        scene.near.count = 0;
        approach.commit(pool);
        exit.commit(pool);
        approach.prepareSpace(tick, 8);
        exit.prepareSpace(tick, 8);
        approach.advance(tick, 8);
        exit.advance(tick, 8);
        approach.draw(scene);
        exit.draw(scene);
        approach.cold = exit.cold = false;
        if (scene.near.count === 2) {
          const r = scene.near.rows;
          expect(r[17]).toBeCloseTo(r[CAR_STRIDE + 15], 6);
          expect(r[18]).toBeCloseTo(r[CAR_STRIDE + 16], 6);
          expect(r[7]).toBe(r[CAR_STRIDE + 3]);
          expect(r[17]).toBeGreaterThan(0.1);
          crossing = car.speed;
        }
        joint = Math.max(joint, car.endJoint);
        if (exit.cars.length && car.to > 65) break;
      }
      expect(crossing).toBeGreaterThan(0);
      expect(car.speed).toBeGreaterThan(crossing);
      expect(car.endJoint).toBeCloseTo(0, 2);
      return { crossing, joint };
    };
    const car = drive(sedan), truck = drive(lorry);
    expect(car.joint).toBe(0);
    expect(truck.joint).toBeGreaterThan(0.35);
    expect(truck.crossing).toBeLessThan(car.crossing);
  });
});
