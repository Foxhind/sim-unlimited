import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { AIRCRAFT, AIRCRAFT_ORDER, P51, aircraftMesh } from '../src/flight/aircraft';
import { FlightModel, PHYSICS_STEP, type FlightControls } from '../src/flight/model';
import { pistonRpm, propVertices } from '../src/flight/propeller';

const idle: FlightControls = {
  pitch: 0, roll: 0, yaw: 0, throttle: 0, gearDown: true, flaps: false, brakes: false, speedbrake: false,
};

function run(model: FlightModel, seconds: number, controls: Partial<FlightControls>): void {
  for (let i = 0; i < Math.round(seconds / PHYSICS_STEP) && !model.crashed; i++) {
    model.update(PHYSICS_STEP, { ...idle, ...controls });
  }
}

describe('P-51D Mustang', () => {
  it('uses the rigged Tika IV mesh in the aircraft selector', () => {
    expect(AIRCRAFT_ORDER).toContain('p51');
    expect(AIRCRAFT.p51).toBe(P51);
    const mesh = aircraftMesh('p51');
    expect(mesh.vertices.every(Number.isFinite)).toBe(true);
    expect(mesh.joints.map((j) => j.name)).toEqual(expect.arrayContaining(['TailWheel', 'MainGear_L', 'Flap_R', 'Rudder']));
    expect(mesh.lights.map((l) => l.name)).toEqual(['LandingLight', 'NavLight_L', 'NavLight_R', 'NavLight_Tail']);
    const prop = P51.prop!;
    // Four blades, each with three sections triangulated on both sides.
    expect(propVertices(mesh.vertices, prop).filter(Boolean)).toHaveLength(4 * 3 * 2 * 2 * 3);
    expect(pistonRpm(1, 0, prop.governedRpm)).toBe(3000);
    expect(pistonRpm(1, 120, prop.governedRpm)).toBe(3000);
  });

  it('settles on three wheels and turns towards the commanded heading at taxi speed', () => {
    const model = new FlightModel(P51);
    model.spawnGround(vec3.create(), 0, 0);
    run(model, 5, { brakes: true });
    expect(model.crashed).toBe(false);
    expect(model.onGround).toBe(true);
    expect(model.pitchDeg).toBeCloseTo(10, 0);
    expect(model.gearCompression.every((c) => c > 0.1 && c < 0.2)).toBe(true);

    vec3.set(model.vel, 0, 0, -5);
    run(model, 2, { throttle: 0.06, yaw: 1 });
    expect(model.crashed).toBe(false);
    expect(model.onGround).toBe(true);
    expect(model.headingDeg).toBeGreaterThan(15);
    expect(model.headingDeg).toBeLessThan(100);
  });

  it('raises its tail during the take-off roll, climbs, and retracts its gear', () => {
    const model = new FlightModel(P51);
    model.spawnGround(vec3.create(), 0, 0);
    let raisedTail = false;
    for (let t = 0; t < 25 && model.onGround && !model.crashed; t += PHYSICS_STEP) {
      const pitch = model.speed < 52 ? -0.8 : 0.45;
      model.update(PHYSICS_STEP, { ...idle, throttle: 1, pitch });
      if (model.onGround && model.pitchDeg < 6 && model.gearCompression[2] === 0) raisedTail = true;
    }
    expect(raisedTail).toBe(true);
    expect(model.crashed).toBe(false);
    expect(model.onGround).toBe(false);
    run(model, 7, { throttle: 1, pitch: 0.3, gearDown: false });
    expect(model.crashed).toBe(false);
    expect(model.pos[1]).toBeGreaterThan(25);
    expect(model.actuators.gear).toBe(0);
  });
});
