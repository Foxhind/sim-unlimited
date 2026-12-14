import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { AIRCRAFT, AIRCRAFT_ORDER, LJ60, aircraftMesh } from '../src/flight/aircraft';
import { lightOn, newPoses, poseJoints, signals } from '../src/flight/articulation';
import { Autopilot } from '../src/flight/autopilot';
import { FlightModel, PHYSICS_STEP, type FlightControls } from '../src/flight/model';

const idle: FlightControls = {
  pitch: 0, roll: 0, yaw: 0, throttle: 0, gearDown: true, flaps: false, brakes: false, speedbrake: false,
};

describe('Learjet 60', () => {
  const mesh = aircraftMesh('lj60');

  it('uses the full-size Blender export and matches the landing gear contact points', () => {
    expect(AIRCRAFT_ORDER).toContain('lj60');
    expect(AIRCRAFT.lj60).toBe(LJ60);
    expect(mesh.vertices.every(Number.isFinite)).toBe(true);
    const extent = (axis: number) => {
      const coords = mesh.vertices.filter((_, i) => i % 6 === axis);
      return Math.max(...coords) - Math.min(...coords);
    };
    expect(extent(0)).toBeCloseTo(LJ60.wingSpan, 2);
    expect(extent(1)).toBeCloseTo(4.47, 2);
    expect(extent(2)).toBeCloseTo(17.88, 2);
    for (const [i, name] of ['MainGear_L', 'MainGear_R', 'NoseGear'].entries()) {
      const joint = mesh.joints.findIndex((j) => j.name === name) + 1;
      const contact = mesh.vertices.filter((_, k) => k % 6 === 1 && mesh.joint[Math.floor(k / 6)] === joint);
      expect(Math.min(...contact)).toBeCloseTo(LJ60.gear[i].pos[1], 3);
      expect(mesh.joints[joint - 1].pivot[0]).toBeCloseTo(LJ60.gear[i].pos[0]);
      expect(mesh.joints[joint - 1].pivot[2]).toBeCloseTo(LJ60.gear[i].pos[2]);
    }
    expect(LJ60.nozzles.map((n) => n.part)).toEqual([0, 0]);
    expect(LJ60.parts.map((p) => p.id)).toEqual(['wingL', 'wingR', 'stabL', 'stabR']);
  });

  it('moves the control surfaces and cycles the gear and landing light', () => {
    const state = (gear: number) => signals({ pitch: 1, roll: 1, yaw: 1, flaps: 1, speedbrake: 1, gear, nav: 1, beacon: 1, landing: 1 });
    const pose = (gear: number) => poseJoints(mesh.joints, state(gear), newPoses(mesh.joints));
    const down = pose(1), transit = pose(0.5), up = pose(0);
    const index = (name: string) => mesh.joints.findIndex((j) => j.name === name);
    const motion = (name: string, axis = 1) => {
      const j = index(name);
      const [x, y, z] = mesh.joints[j].pivot;
      const p = vec3.fromValues(x, y, z);
      p[2] += 1;
      const moved = vec3.transformMat3(vec3.create(), p, down[j].rot);
      return moved[axis] + down[j].off[axis] - p[axis];
    };
    for (const side of ['L', 'R']) {
      expect(motion('Flap_' + side)).toBeLessThan(0);
      expect(motion('Elevator_' + side)).toBeGreaterThan(0);
      expect(motion('Spoiler_' + side)).toBeGreaterThan(0);
      for (const door of ['NoseDoor_', 'MainDoor_']) {
        const j = index(door + side);
        expect(up[j].rot).toEqual(down[j].rot);
        expect(transit[j].rot).not.toEqual(up[j].rot);
      }
    }
    expect(motion('Aileron_L')).toBeLessThan(0);
    expect(motion('Aileron_R')).toBeGreaterThan(0);
    expect(motion('Rudder', 0)).toBeGreaterThan(0);
    for (const name of ['NoseGear', 'MainGear_L', 'MainGear_R']) {
      expect(up[index(name)].visible).toBe(false);
      expect(transit[index(name)].visible).toBe(true);
    }
    const light = mesh.lights.find((l) => l.kind === 'landing')!;
    expect(light.joint).toBe(index('NoseGear') + 1);
    expect(lightOn(light, state(0.5), 0)).toBe(false);
    expect(lightOn(light, state(1), 0)).toBe(true);
    expect(mesh.lights.filter((l) => l.kind === 'nav').map((l) => l.part)).toEqual([1, 2, 0]);
  });

  it('rotates, climbs away and retracts the gear', () => {
    const m = new FlightModel(LJ60);
    m.spawnGround(vec3.create(), 0, 0);
    for (let t = 0; t < 30 && m.onGround && !m.crashed; t += PHYSICS_STEP) {
      m.update(PHYSICS_STEP, { ...idle, throttle: 1, flaps: true, pitch: m.speed > 65 ? 0.45 : 0 });
    }
    expect(-m.pos[2]).toBeLessThan(1200);
    expect(m.onGround).toBe(false);
    for (let t = 0; t < 18; t += PHYSICS_STEP) {
      const pitch = Math.max(-0.3, Math.min(0.3, (10 - m.pitchDeg) * 0.04 - m.omega[0] * 0.6));
      m.update(PHYSICS_STEP, { ...idle, throttle: 1, pitch, gearDown: m.pos[1] < 4, flaps: m.speed < 85 });
    }
    expect(m.speed).toBeGreaterThan(85);
    expect(m.actuators.flaps).toBe(0);
    expect(m.crashed, m.crashReason).toBe(false);
    expect(m.damage).toHaveLength(0);
    expect(m.pos[1]).toBeGreaterThan(40);
    expect(m.actuators.gear).toBe(0);
  });

  it('flies an automatic approach to a full stop', () => {
    const m = new FlightModel(LJ60);
    m.spawnAir(vec3.fromValues(0, 500, 14000), 0);
    const ap = new Autopilot();
    ap.startLanding(m, 0, 0, 0);
    for (let t = 0; t < 360 && !m.crashed; t += PHYSICS_STEP) {
      m.update(PHYSICS_STEP, ap.update(PHYSICS_STEP, m, idle));
      if (m.onGround && m.speed < 1) break;
    }
    expect(ap.landing).toBe('rollout');
    expect(m.crashed, m.crashReason).toBe(false);
    expect(m.onGround).toBe(true);
    expect(m.speed).toBeLessThan(1);
    expect(Math.abs(m.pos[0])).toBeLessThan(20);
  });
});
