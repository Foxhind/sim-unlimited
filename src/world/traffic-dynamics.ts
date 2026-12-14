import { TRAFFIC_HZ, type vehicleSize } from './traffic-flow';
import { TRAILER_BASE_M } from './traffic';

const DT = 1 / TRAFFIC_HZ;
type Model = ReturnType<typeof vehicleSize>;

/** End speed that still leaves room to brake after this trapezoidal step. */
export function approachSpeed(speed: number, distance: number, goal2: number, brake: number): number {
  const step = brake * DT;
  return Math.max(0, Math.sqrt(Math.max(0, goal2 + 2 * brake * distance - step * speed + step * step / 4)) - step / 2);
}

// Invert f = t + k*t*(t-1) without cancellation at constant speed.
function timeAt(f: number, k: number): number {
  if (f <= 0 || f >= 1) return f;
  const b = 1 - k;
  return 2 * f / (b + Math.sqrt(Math.max(0, b * b + 4 * k * f)));
}

/** Convert clipped distance fractions to time and the acceleration on that piece. */
export function timeVehicle(row: Float32Array, start: number, end: number): void {
  const k = start + end > 0 ? (end - start) / (end + start) : 0;
  const a = row[3] = timeAt(row[3], k);
  const b = row[7] = timeAt(row[7], k);
  row[19] = k * (b - a) / Math.max(1e-6, 1 + k * (a + b - 1));
}

export interface Steering {
  steer: number;
  joint: number;
  endSteer: number;
  endJoint: number;
}

/**
 * The guide point is the front axle. In distance coordinates the chassis turns
 * by sin(steer)/wheelbase per metre. The kingpin at the tractor rear axle
 * travels cos(steer) metres and pulls the trailer bogie along its own axis.
 * Store angles relative to the path so floating-origin changes are harmless.
 */
export function steerVehicle(state: Steering, model: Model, row: Float32Array, continuation: boolean): void {
  let steer = continuation ? state.endSteer : state.steer;
  let joint = continuation ? state.endJoint : state.joint;
  row[15] = steer;
  row[16] = joint;
  const cross = row[12] * row[10] - row[14] * row[8];
  const dot = row[12] * row[8] + row[14] * row[10];
  if (Math.abs(cross) > 1e-6 || dot < 0 || steer || joint) {
    const dx = row[4] - row[0], dz = row[6] - row[2];
    const distance = Math.sqrt(dx * dx + dz * dz);
    if (distance > 1e-5) {
      // Midpoint integration, including the two halves of a junction crossing.
      const n = Math.min(16, Math.ceil(distance));
      const ds = distance / n, turn = Math.atan2(cross, dot) / n;
      for (let i = 0; i < n; i++) {
        const yaw = ds * Math.sin(steer) / model.base;
        const mid = steer + (turn - yaw) / 2;
        const rotation = ds * Math.sin(mid) / model.base;
        if (model.articulated) {
          const trailer = ds * Math.cos(steer) * Math.sin(joint) / TRAILER_BASE_M;
          const half = joint + (yaw - trailer) / 2;
          joint += rotation - ds * Math.cos(mid) * Math.sin(half) / TRAILER_BASE_M;
          joint = Math.max(-1.25, Math.min(1.25, joint));
        }
        steer = Math.max(-0.85, Math.min(0.85, steer + turn - rotation));
      }
      if (Math.abs(steer) < 1e-5) steer = 0;
      if (Math.abs(joint) < 1e-5) joint = 0;
    }
  }
  row[17] = state.endSteer = steer;
  row[18] = state.endJoint = joint;
}
