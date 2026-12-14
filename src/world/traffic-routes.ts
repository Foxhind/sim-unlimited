import type { vec3 } from 'gl-matrix';
import type { Lane, TrafficScene } from './traffic-scene';
import { approachSpeed, type Steering } from './traffic-dynamics';
import { CLEARANCE_M, type Gate, hash, STOP_M, TRAFFIC_HZ, vehicleSize } from './traffic-flow';
import { LENS, SIGNAL, signalAspect } from './traffic-signals';

export const ROUTE_MARGIN_M = 350;
export const TAPER_M = 32;
const TURN_M = 14;
const DT = 1 / TRAFFIC_HZ;

interface Exit {
  from: Lane;
  target: Route;
  right: boolean;
  weight: number;
  bend: boolean;
  radius: number;
}

export interface Vehicle extends Steering {
  model: ReturnType<typeof vehicleSize>;
  speed: number;
  startSpeed: number;
  paint: number;
  decision: number;
  id: number;
  from: number;
  to: number;
  entry?: Exit;
  exit?: Exit;
}

// On right turns the offset lanes meet before the centreline intersection.
// Trim relative to that corner so the arc stays clear of the inner pavement.
const trim = (lane: Lane, other: Lane, right: boolean) =>
  Math.min(lane.length / 2, right ? 7 + Math.max(0, other.centre) : TURN_M);

/** A cubic between the two offset lanes, parameterised by distance through their common node.
 * Sample both sides with the same tangents, including when a tick straddles the node. */
export function sampleVehicle(car: Vehicle, lane: Lane, s: number, row: Float32Array, at: number, scratch: Float32Array): void {
  const entering = s < lane.length / 2;
  const link = entering ? car.entry : car.exit;
  const d = entering ? s : s - lane.length;
  if (!link?.bend || Math.abs(d) >= trim(lane, entering ? link.from : link.target.lane, link.right)) {
    lane.stream.sample(s, row, at, lane.slot(car.id));
    return;
  }
  const a = link.from, b = link.target.lane;
  const before = trim(a, b, link.right), after = trim(b, a, link.right);
  const handle = link.right ? 13 : 1.5 * TURN_M;
  a.stream.sample(a.length - before, scratch, 0, a.slot(car.id));
  b.stream.sample(after, row, at, b.slot(car.id));
  const t = (d + before) / (before + after), u = 1 - t;
  const h = t * t * (3 - 2 * t);
  for (let k = 0; k < 3; k++) {
    const delta = row[at + k] - scratch[k];
    const v0 = Math.min(handle, 1.8 * before) * scratch[8 + k], v1 = Math.min(handle, 1.8 * after) * row[8 + k];
    row[at + k] = scratch[k] + delta * h + t * u * (u * v0 - t * v1);
    row[8 + k] = (6 * u * t * delta + u * (1 - 3 * t) * v0 + t * (3 * t - 2) * v1) / (before + after);
  }
}

function mustStop(gate: Gate, seconds: number, hour: number, distance: number, braking: number): boolean {
  const aspect = signalAspect(gate.phases, gate.shift, gate.duty, seconds, hour, 0);
  if (aspect & LENS.RED) return true;
  // Brake on steady amber only if there is still room. Flashing amber stays permissive.
  return !!(aspect & LENS.YELLOW) && distance + 1e-6 >= braking &&
    !!(signalAspect(gate.phases, gate.shift, gate.duty, seconds + SIGNAL.YELLOW_S, hour, 0) & LENS.RED);
}

function turnSpeed(exit: Exit, distance: number, car: Vehicle): number {
  const goal2 = car.model.lateral * exit.radius;
  const before = distance - trim(exit.from, exit.target.lane, exit.right);
  return Math.max(Math.sqrt(goal2), approachSpeed(car.startSpeed, before, goal2, car.model.brake));
}

function recycle(car: Vehicle, pool: Vehicle[]): void {
  // The pool outlives tiles. Never retain an old network through a recycled car.
  car.entry = car.exit = undefined;
  pool.push(car);
}

/** Nearby bends, lights and junctions keep persistent speed and steering state.
 * Cars are ordered tail first. A transfer is committed on the next tick, so the order
 * of roads in the tile cannot move a vehicle twice. */
export class Route {
  readonly exits: Exit[] = [];
  readonly incoming: Route[] = [];
  readonly cars: Vehicle[] = [];
  active = false;
  cold = true;
  source = true;
  space = Infinity;
  private tailSpeed = 0;
  private approach?: Route;
  private weight = 0;
  private x = 0;
  private y = 0;
  private z = 0;

  constructor(readonly lane: Lane) {}

  link(target: Route, bend: boolean, preference: number, right = false, cosine = 1): void {
    const weight = preference * target.lane.stream.peak / target.lane.spacing;
    const arc = trim(this.lane, target.lane, right) + trim(target.lane, this.lane, right);
    const radius = bend ? Math.max(4, 0.7 * arc / Math.sqrt(Math.max(0.001, 2 - 2 * cosine))) : Infinity;
    this.exits.push({ from: this.lane, target, weight, bend, right, radius });
    target.incoming.push(this);
    if (bend || this.exits.length === 1) this.weight += weight;
  }

  private fits(exit: Exit, id: number): boolean {
    const lane = exit.target.lane;
    return exit.bend || lane.stream.physical(this.lane.slot(id)) === lane;
  }

  private choose(decision: number, id: number): Exit | undefined {
    if (this.exits.length < 2) return this.exits[0];
    let pick = hash(decision ^ this.lane.seed ^ (this.lane.base | 0)) * (this.weight / 4294967296);
    for (const exit of this.exits) {
      // Multiple continuations of a widening share the weight of one through exit.
      if (!this.fits(exit, id)) continue;
      pick -= exit.weight;
      if (pick < 0) return exit;
    }
    return this.exits[0];
  }

  clearExits(): void {
    this.exits.length = this.weight = 0;
  }

  /** Rebind retained vehicles only after both sides of every link are available. */
  restore(routes: Map<Lane, Route>): void {
    for (const car of this.cars) {
      if (car.entry) car.entry = routes.get(car.entry.from)?.exits.find(e => e.target === this);
      const destination = car.exit?.target.lane;
      car.exit = this.exits.find(e => e.target.lane === destination && this.fits(e, car.id)) ?? this.choose(car.decision, car.id);
    }
  }

  /** The visibility bound only moves when the chain or its world transform changes. */
  updateCentre(scratch: Float32Array): void {
    this.lane.stream.sample(this.lane.length / 2, scratch, 0);
    this.x = scratch[0];
    this.y = scratch[1];
    this.z = scratch[2];
  }

  prepare(eye: vec3, radius: number, reset: boolean, pool: Vehicle[]): void {
    const lane = this.lane;
    const x = this.x - eye[0], y = this.y - eye[1], z = this.z - eye[2];
    const distance = Math.sqrt(x * x + y * y + z * z);
    const close = radius > 0 && distance <= radius + ROUTE_MARGIN_M + lane.length / 2;
    // Leave a margin for camera motion until the next visibility refresh.
    lane.stream.local = distance + lane.length / 2 + 90 < radius;
    lane.stream.nearby = close;
    lane.stream.feed = false;
    this.cold = close && (reset || !this.active);
    if (reset || !close) while (this.cars.length) recycle(this.cars.pop()!, pool);
    this.approach = undefined;
    this.active = close;
  }

  /** Reuse the free-flow lattice or the queued contours for a cold start and boundary inflow. */
  admit(paint: number, id: number, from: number, to: number, pool: Vehicle[]): void {
    if (!this.cold && (!this.source || from >= 0)) return;
    if (from < 0 && !this.source) return;
    const model = vehicleSize(paint);
    if (!this.cold && this.cars.length && this.cars[0].to - this.cars[0].model.rear < to + model.front + CLEARANCE_M) return;
    const car = pool.pop() ?? {} as Vehicle;
    car.model = model;
    car.speed = car.startSpeed = Math.max(0, (to - from) * TRAFFIC_HZ);
    car.steer = car.endSteer = car.joint = car.endJoint = 0;
    car.paint = car.decision = paint;
    car.id = id;
    car.entry = undefined;
    car.exit = this.choose(paint, id);
    car.from = from;
    car.to = this.cold ? to : from;
    if (this.cold) this.cars.push(car);
    else this.cars.unshift(car);
  }

  setSource(): void {
    this.source = true;
    for (const road of this.incoming) if (road.active) { this.source = false; break; }
    this.lane.stream.feed ||= this.cold || this.source;
  }

  /** The interpolated crossing and the committed transfer must use the same slot and exit. */
  private enter(car: Vehicle, next: Route): void {
    car.entry = car.exit!.bend ? car.exit : undefined;
    if (!car.entry && this.lane.stream.span > 1) car.id = this.lane.slot(car.id);
    // A repeated visit to a junction (e.g. the next lap) gets a fresh choice.
    car.decision = (car.decision + 0x9e3779b1) | 0;
    car.exit = next.choose(car.decision, car.id);
  }

  commit(pool: Vehicle[]): void {
    if (this.cold) return;
    const cars = this.cars;
    while (cars.length && cars[cars.length - 1].to >= this.lane.length) {
      const car = cars.pop()!;
      const next = car.exit?.target;
      if (!next?.active || next.cold) {
        recycle(car, pool);
        continue;
      }
      car.to -= this.lane.length;
      this.enter(car, next);
      next.cars.unshift(car);
    }
  }

  /** Furthest available front bumper, measured from this lane's entrance. */
  prepareSpace(tick: number, hour: number): void {
    if (!this.cold) for (const car of this.cars) {
      car.from = car.to;
      car.startSpeed = car.speed;
      car.steer = car.endSteer;
      car.joint = car.endJoint;
    }
    const tail = this.cars[0];
    this.tailSpeed = tail?.startSpeed ?? 0;
    this.space = tail ? tail.from - tail.model.rear - CLEARANCE_M : Infinity;
    // Reserve a shared exit before either nose reaches the node. Use the frozen
    // start positions so the order in which routes advance cannot choose the winner.
    this.approach = undefined;
    if (this.incoming.length > 1) {
      let nearest = TURN_M;
      for (const other of this.incoming) {
        const head = other.cars[other.cars.length - 1];
        if (head?.exit?.target !== this) continue;
        const distance = other.lane.length - (other.cold ? head.from : head.to);
        if (distance >= nearest) continue;
        const stops = other.lane.stops, gate = stops[stops.length - 1];
        if (gate && gate.distance - STOP_M >= other.lane.length - distance &&
            (signalAspect(gate.phases, gate.shift, gate.duty, tick * DT, hour, 0) & LENS.RED)) continue;
        nearest = distance;
        this.approach = other;
      }
    }
  }

  /** Use the start-of-tick order in the taper only. A side-by-side pair
   * outside it can travel freely until the lanes physically converge. */
  private mergingLeader(car: Vehicle, target: Route): Vehicle | undefined {
    const lane = this.lane;
    let leader: Vehicle | undefined;
    for (const other of target.incoming) {
      if (other === this || other.lane.stream !== lane.stream) continue;
      for (let i = other.cars.length - 1; i >= 0; i--) {
        const ahead = other.cars[i];
        if (ahead.from < car.from || (ahead.from === car.from && other.lane.band > lane.band)) break;
        if (ahead.exit?.target === target && (!leader || ahead.from - ahead.model.rear < leader.from - leader.model.rear)) leader = ahead;
      }
    }
    return leader;
  }

  advance(tick: number, hour: number): void {
    const lane = this.lane, cars = this.cars;
    let limit = Infinity, leaderSpeed = 0, stop = lane.stops.length - 1;
    for (let i = cars.length - 1; i >= 0; i--) {
      const car = cars[i];
      const s = car.from, v = car.startSpeed;
      const { acceleration, brake, lateral, front, rear } = car.model;
      const braking = v * v / (2 * brake);
      limit -= front;
      while (stop >= 0 && Math.max(0, lane.stops[stop].distance - STOP_M) >= s) {
        const gate = lane.stops[stop--];
        const line = Math.max(0, gate.distance - STOP_M);
        if (mustStop(gate, tick * DT, hour, line - s, braking)) {
          limit = Math.min(limit, line);
          leaderSpeed = 0;
        }
      }
      // Divert before entering the curve if a queue has filled the chosen exit.
      // Never change a decision once the car has begun its turn.
      if (this.exits.length > 1 && car.exit!.target.space < front && lane.length - s >= Math.min(TURN_M, lane.length / 2)) {
        for (const exit of this.exits) {
          if (exit.target.space < front || !this.fits(exit, car.id)) continue;
          car.exit = exit;
          break;
        }
      }
      const target = car.exit?.target, remaining = lane.length - s;
      let desired = lane.bendSpeed(s, v, lane.streamSpeed, brake, lateral);
      if (car.exit?.bend) desired = Math.min(desired, turnSpeed(car.exit, remaining, car));
      if (car.entry && s < trim(lane, car.entry.from, car.entry.right)) {
        desired = Math.min(desired, Math.sqrt(lateral * car.entry.radius));
      }
      if (target?.active) {
        // A tile seam or short approach may lie inside the braking distance.
        const reach = braking + v * DT + 1;
        if (remaining <= reach) {
          desired = target.lane.bendSpeed(-remaining, v, desired, brake, lateral);
          for (const gate of target.lane.stops) {
            const line = lane.length + gate.distance - STOP_M;
            if (line - s > reach || line >= limit) break;
            if (mustStop(gate, tick * DT, hour, line - s, braking)) {
              limit = line;
              leaderSpeed = 0;
              break;
            }
          }
          const ahead = remaining + target.lane.length;
          if (ahead <= reach + TURN_M) {
            const id = !car.exit!.bend && lane.stream.span > 1 ? lane.slot(car.id) : car.id;
            const following = target.choose((car.decision + 0x9e3779b1) | 0, id);
            if (following?.bend) desired = Math.min(desired, turnSpeed(following, ahead, car));
          }
        }
        if (target.approach && target.approach.lane.stream !== lane.stream) {
          const yieldLine = lane.length - Math.min(6, lane.length / 2);
          if (yieldLine < limit) { limit = yieldLine; leaderSpeed = 0; }
        }
        const downstream = lane.length + target.space - front;
        if (downstream < limit) {
          limit = downstream;
          leaderSpeed = target.tailSpeed;
        }
        if (!car.exit!.bend && lane.stream.span > 1 && target.incoming.length > 1 &&
            remaining <= TAPER_M + reach) {
          const ahead = this.mergingLeader(car, target);
          if (ahead) {
            // Open the longitudinal gap progressively while lateral clearance remains.
            const start = lane.length - TAPER_M;
            const overlap = Math.min(1, Math.max(0, (ahead.from - start) / (TAPER_M * 0.5)));
            const merge = Math.max(start, ahead.from - overlap * (ahead.model.rear + CLEARANCE_M + front));
            if (merge < limit) { limit = merge; leaderSpeed = ahead.startSpeed; }
          }
        }
      }
      // Match a moving leader's stopping distance. The hard bound remains authoritative
      // when a light changes late or another approach claims the last available space.
      const gap = Math.max(0, limit - s);
      if (gap < desired * desired / (2 * brake) + v * DT + 1) {
        desired = Math.min(desired, approachSpeed(v, gap, leaderSpeed * leaderSpeed, brake));
        // Wait for the leader to pull away before releasing a standing queue.
        if (v < 0.05 && leaderSpeed > 0 && gap < 0.45) desired = 0;
      }
      const initial = this.cold ? Math.min(v, desired) : v;
      const next = this.cold ? initial : Math.max(initial - brake * DT, Math.min(desired, initial + acceleration * DT));
      car.startSpeed = initial;
      const step = (initial + next) * DT / 2;
      const room = Math.min(gap, target?.active ? remaining + target.lane.length - 1e-6 : Infinity);
      car.to = s + Math.max(0, Math.min(step, room));
      car.speed = step > room + 1e-6 ? Math.max(0, 2 * room / DT - initial) : next;
      if (target?.active && car.to >= lane.length) {
        target.space = car.to - lane.length - rear - CLEARANCE_M;
        target.tailSpeed = car.speed;
      }
      limit = car.to - rear - CLEARANCE_M;
      leaderSpeed = car.speed;
    }
  }

  draw(scene: TrafficScene, poseOnly = false): void {
    for (const car of this.cars) {
      scene.place(this.lane, car.from, car.to, car.paint, true, car.id, car, poseOnly);
      const next = car.exit?.target;
      if (car.to > this.lane.length && next?.active) {
        const { entry, exit, id, decision } = car;
        this.enter(car, next);
        scene.place(next.lane, car.from - this.lane.length, car.to - this.lane.length, car.paint, true, car.id, car, poseOnly);
        car.decision = decision;
        car.id = id;
        car.entry = entry;
        car.exit = exit;
      }
    }
  }
}
