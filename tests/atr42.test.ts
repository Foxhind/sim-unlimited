import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { AIRCRAFT, AIRCRAFT_ORDER, ATR42, aircraftMesh, flameMesh } from '../src/flight/aircraft';
import { engineVoice } from '../src/flight/audio';
import { Autopilot } from '../src/flight/autopilot';
import { FlightModel, PHYSICS_STEP, type FlightControls } from '../src/flight/model';
import { propellerRpm, propellers, propVertices } from '../src/flight/propeller';

const idle: FlightControls = {
  pitch: 0, roll: 0, yaw: 0, throttle: 0, gearDown: true, flaps: false, brakes: false, speedbrake: false,
};

describe('ATR 42-600', () => {
  const mesh = aircraftMesh('atr42');

  it('matches the three-view and puts the wheels on the ground', () => {
    expect(AIRCRAFT_ORDER).toContain('atr42');
    expect(AIRCRAFT.atr42).toBe(ATR42);
    for (const [axis, size] of [24.57, 7.59, 22.67].entries()) {
      const coords = mesh.vertices.filter((_, i) => i % 6 === axis);
      expect(Math.max(...coords) - Math.min(...coords)).toBeCloseTo(size, 2);
    }
    for (const [i, name] of ['MainGear_L', 'MainGear_R', 'NoseGear'].entries()) {
      const j = mesh.joints.findIndex((joint) => joint.name === name);
      const ys = mesh.vertices.filter((_, k) => k % 6 === 1 && mesh.joint[Math.floor(k / 6)] === j + 1);
      const [x, y, z] = ATR42.gear[i].pos;
      expect(Math.min(...ys)).toBeCloseTo(y, 3);
      expect(mesh.joints[j].pivot[0]).toBeCloseTo(x);
      expect(mesh.joints[j].pivot[2]).toBeCloseTo(z);
    }
  });

  it('spins only the six blades on each wing and loses the corresponding engine with it', () => {
    const props = propellers(ATR42);
    expect(props.map((p) => p.part)).toEqual([1, 2]);
    expect(propellerRpm(0, 0, props[0])).toBe(720);
    expect(propellerRpm(1, 0, props[0])).toBe(1200);
    for (const prop of props) {
      const mask = propVertices(mesh.vertices, prop);
      const blades = [...mask.keys()].filter((v) => mask[v]);
      // Six blades, each with three double-sided quads.
      expect(blades.length).toBe(6 * 3 * 2 * 6);
      expect(blades.every((v) => mesh.parts[v] === prop.part)).toBe(true);
      const tip = Math.max(...blades.map((v) => Math.hypot(mesh.vertices[v * 6] - prop.hub[0], mesh.vertices[v * 6 + 1] - prop.hub[1])));
      expect(tip).toBeCloseTo(prop.radius, 2);
    }
    expect(flameMesh(ATR42, 1, 0).vertices).toHaveLength(0);
    const voice = engineVoice(ATR42);
    expect(voice.kind).toBe('turboprop');
    expect(voice.fan).toBe(120);
    expect(voice.pans[0]).toBeLessThan(0);
    expect(voice.pans[1]).toBeGreaterThan(0);
    const m = new FlightModel(ATR42);
    m.spawnAir(vec3.fromValues(0, 500, 0), 0);
    m.detach('wingL', 'strike');
    expect(m.engineShare).toBe(0.5);
  });

  it('takes off from a regional runway and climbs with the gear retracted', () => {
    const m = new FlightModel(ATR42);
    m.spawnGround(vec3.create(), 0, 0);
    for (let t = 0; t < 35 && m.onGround && !m.crashed; t += PHYSICS_STEP) {
      m.update(PHYSICS_STEP, { ...idle, throttle: 1, flaps: true, pitch: m.speed > 54 ? 0.45 : 0 });
    }
    expect(m.onGround).toBe(false);
    expect(-m.pos[2]).toBeLessThan(1107);
    for (let t = 0; t < 45 && !m.crashed; t += PHYSICS_STEP) {
      const pitch = Math.max(-0.3, Math.min(0.3, ((m.speed < 66 ? 3 : 9) - m.pitchDeg) * 0.04 - m.omega[0] * 0.6));
      m.update(PHYSICS_STEP, { ...idle, throttle: 1, pitch, gearDown: m.pos[1] < 4, flaps: m.speed < 62 });
    }
    expect(m.pos[1]).toBeGreaterThan(70);
    expect(m.actuators.gear).toBe(0);
    expect(m.actuators.flaps).toBe(0);
    expect(m.damage).toHaveLength(0);
    expect(m.crashed).toBe(false);
  });

  it('holds cruise speed, altitude and heading at 6000 m', () => {
    const m = new FlightModel(ATR42);
    m.spawnAir(vec3.fromValues(0, 6000, 0), 0);
    const ap = new Autopilot();
    ap.engage(m);
    Object.assign(ap.targets, { altitude: 6000, speed: ATR42.cruiseSpeed, heading: 30 });
    const clean = { ...idle, gearDown: false };
    for (let i = 0; i < 240 / PHYSICS_STEP && !m.crashed; i++) {
      m.update(PHYSICS_STEP, ap.update(PHYSICS_STEP, m, clean));
    }
    expect(m.damage).toHaveLength(0);
    expect(Math.abs(m.speed - ATR42.cruiseSpeed)).toBeLessThan(2);
    expect(Math.abs(m.pos[1] - 6000)).toBeLessThan(5);
    expect(Math.abs(m.headingDeg - 30)).toBeLessThan(1);
  });

  it('flies an automatic approach and stops on the runway', () => {
    const m = new FlightModel(ATR42);
    m.spawnAir(vec3.fromValues(0, 500, 14000), 0);
    const ap = new Autopilot();
    ap.startLanding(m, 0, 0, 0);
    for (let t = 0; t < 360 && !m.crashed; t += PHYSICS_STEP) {
      m.update(PHYSICS_STEP, ap.update(PHYSICS_STEP, m, idle));
      if (m.onGround && m.speed < 1) break;
    }
    expect(m.crashed, m.crashReason).toBe(false);
    expect(ap.landing).toBe('rollout');
    expect(m.onGround).toBe(true);
    expect(m.speed).toBeLessThan(1);
    expect(-m.pos[2]).toBeGreaterThan(0);
    expect(-m.pos[2]).toBeLessThan(1200);
  });
});
