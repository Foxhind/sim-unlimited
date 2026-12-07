import { vec3, vec4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { C150 } from '../src/flight/aircraft';
import { FlightModel, PHYSICS_STEP, type FlightControls } from '../src/flight/model';
import { collideTurbines, strikesTurbine, type TurbineTile } from '../src/flight/turbine-collision';
import { TURBINE_BLADE_X } from '../src/world/wind-turbine';

const hub = 80, radius = 45;
const point = vec3.fromValues;
const crosses = (from: vec3, to: vec3, yaw = 0, phase = 0, turn = 0) =>
  strikesTurbine(from, to, 0.25, hub, radius, yaw, phase, turn);

describe('wind turbine collisions', () => {
  it('sweeps through the tapered tower and respects its width and height', () => {
    expect(crosses(point(-20, 40, 0), point(20, 40, 0))).toBe(true);
    expect(crosses(point(-20, 40, 4), point(20, 40, 4))).toBe(false);
    expect(crosses(point(-20, 130, 0), point(20, 130, 0))).toBe(false);
    expect(crosses(point(2.2, 2, 0), point(2.2, 2, 0))).toBe(true);
    expect(crosses(point(2.2, 77, 0), point(2.2, 77, 0))).toBe(false);
  });

  it('hits a blade or the nacelle with the same yaw as the mesh', () => {
    expect(crosses(point(-20, 113, 1), point(20, 113, 1))).toBe(true);
    expect(crosses(point(-1, 113, -20), point(-1, 113, 20), Math.PI / 2)).toBe(true);
    expect(crosses(point(-4, 81, 0), point(-4, 81, 0))).toBe(true);
    expect(crosses(point(-20, 113, 1), point(20, 113, 1), Math.PI / 2)).toBe(false);
  });

  it('allows a pass between stationary blades and detects a rotating blade crossing during the step', () => {
    const between = point(TURBINE_BLADE_X * radius, hub + 20, Math.sqrt(3) * 20);
    expect(crosses(between, between)).toBe(false);
    const tip = point(TURBINE_BLADE_X * radius, hub + 42, 1.1);
    expect(crosses(tip, tip, 0, -0.04)).toBe(false);
    expect(crosses(tip, tip, 0, 0.04)).toBe(false);
    expect(crosses(tip, tip, 0, -0.04, 0.08)).toBe(true);
  });

  const tile: TurbineTile = { offset: vec4.fromValues(100, 0, -250, Math.PI / 2), turbines: [{ x: 5, y: 55, z: 0, hub, radius, phase: 0 }] };
  const controls: FlightControls = { pitch: 0, roll: 0, yaw: 0, throttle: 0, gearDown: true, flaps: false, brakes: false, speedbrake: false };

  it('destroys the aircraft on a fuselage strike during fixed-step flight using the tile placement', () => {
    const model = new FlightModel(C150);
    model.spawnAir(point(94, 90, -245), 90);
    model.update(PHYSICS_STEP * 10, controls, undefined, undefined, (previous, attitude) => {
      collideTurbines(model, previous, attitude, [tile], 0, 0, 0);
    });
    expect(model.crashed).toBe(true);
    expect(model.crashReason).toBe('WIND TURBINE STRIKE');
  });

  it('tears off a wing that clips a tower while the fuselage clears it', () => {
    const model = new FlightModel(C150);
    const previous = point(91, 90, -240);
    model.spawnAir(previous, 90);
    model.pos[0] = 108;
    collideTurbines(model, previous, model.quat, [tile], 0, 0, 0);
    expect(model.crashed).toBe(false);
    expect(model.damage).toMatchObject([{ part: 'wingL', cause: 'collision' }]);
  });
});
