import type { vec3 } from 'gl-matrix';
import type { Lane, TrafficScene } from './traffic-scene';
import { GAP_M, TRAFFIC_HZ } from './traffic-flow';
import { LENS, signalAspect } from './traffic-signals';

export const ROUTE_MARGIN_M = 350;
const TURN_M = 14;
const TURN_SPEED = 8;

interface Exit {
  from: Lane;
  target: Route;
  right: boolean;
  weight: number;
  bend: boolean;
}

export interface Vehicle {
  paint: number;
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
const slot = (lane: Lane, id: number) => (id % lane.variants + lane.variants) % lane.variants;

/** A cubic between the two offset lanes, parameterised by distance through their common node.
 * Sample both sides with the same tangents, including when a tick straddles the node. */
export function sampleVehicle(car: Vehicle, lane: Lane, s: number, row: Float32Array, at: number, scratch: Float32Array): void {
  const entering = s < lane.length / 2;
  const link = entering ? car.entry : car.exit;
  const d = entering ? s : s - lane.length;
  if (!link?.bend || Math.abs(d) >= trim(lane, entering ? link.from : link.target.lane, link.right)) {
    lane.sample(s, row, at, slot(lane, car.id));
    return;
  }
  const a = link.from, b = link.target.lane;
  const before = trim(a, b, link.right), after = trim(b, a, link.right);
  const handle = link.right ? 13 : 1.5 * TURN_M;
  a.sample(a.length - before, scratch, 0, slot(a, car.id));
  b.sample(after, row, at, slot(b, car.id));
  const t = (d + before) / (before + after), u = 1 - t;
  const h = t * t * (3 - 2 * t);
  for (let k = 0; k < 3; k++) {
    const delta = row[at + k] - scratch[k];
    const v0 = Math.min(handle, 1.8 * before) * scratch[8 + k], v1 = Math.min(handle, 1.8 * after) * row[8 + k];
    row[at + k] = scratch[k] + delta * h + t * u * (u * v0 - t * v1);
    row[8 + k] = (6 * u * t * delta + u * (1 - 3 * t) * v0 + t * (3 * t - 2) * v1) / (before + after);
  }
}

function recycle(car: Vehicle, pool: Vehicle[]): void {
  // The pool outlives tiles. Never retain an old network through a recycled car.
  car.entry = car.exit = undefined;
  pool.push(car);
}

/** Only streams touching a fork, turn or merge need persistent vehicle identities nearby.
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
  private weight = 0;
  private x = 0;
  private y = 0;
  private z = 0;

  constructor(readonly lane: Lane) {}

  link(target: Route, bend: boolean, preference: number, right = false): void {
    const weight = preference * target.lane.peak / target.lane.spacing;
    this.exits.push({ from: this.lane, target, weight, bend, right });
    target.incoming.push(this);
    this.weight += weight;
  }

  private choose(paint: number): Exit | undefined {
    if (this.exits.length < 2) return this.exits[0];
    // The high bits of paint also govern demand. Mix them before selecting a destination.
    let pick = (Math.imul(paint ^ this.lane.seed ^ (this.lane.base | 0), 0x9e3779b1) >>> 0) * (this.weight / 4294967296);
    for (const exit of this.exits) {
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
      car.exit = this.exits.find(e => e.target.lane === destination) ?? this.choose(car.paint);
    }
  }

  /** The visibility bound only moves when the chain or its world transform changes. */
  updateCentre(scratch: Float32Array): void {
    this.lane.sample(this.lane.length / 2, scratch, 0);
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
    lane.local = distance + lane.length / 2 + 90 < radius;
    lane.nearby = close;
    lane.feed = false;
    this.cold = close && (reset || !this.active);
    if (reset || !close) while (this.cars.length) recycle(this.cars.pop()!, pool);
    this.active = close;
  }

  /** Reuse the free-flow lattice or the queued contours for a cold start and boundary inflow. */
  admit(paint: number, id: number, from: number, to: number, pool: Vehicle[]): void {
    if (!this.cold && (!this.source || from >= 0)) return;
    if (from < 0 && !this.source) return;
    if (!this.cold && this.cars.length && this.cars[0].to < GAP_M + to) return;
    const car = pool.pop() ?? {} as Vehicle;
    car.paint = paint;
    car.id = id;
    car.entry = undefined;
    car.exit = this.choose(paint);
    car.from = from;
    car.to = this.cold ? to : from;
    if (this.cold) this.cars.push(car);
    else this.cars.unshift(car);
  }

  setSource(): void {
    this.source = true;
    for (const road of this.incoming) if (road.active) { this.source = false; break; }
    this.lane.feed = this.cold || this.source;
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
      car.entry = car.exit!.bend ? car.exit : undefined;
      car.exit = next.choose(car.paint);
      next.cars.unshift(car);
    }
  }

  advance(tick: number, hour: number): void {
    const lane = this.lane, cars = this.cars;
    let limit = Infinity, stop = lane.stops.length - 1;
    for (let i = cars.length - 1; i >= 0; i--) {
      const car = cars[i];
      if (!this.cold) car.from = car.to;
      const s = car.from;
      while (stop >= 0 && lane.stops[stop].distance - 6 >= s) {
        const gate = lane.stops[stop--];
        if (signalAspect(gate.phases, gate.shift, gate.duty, tick / TRAFFIC_HZ, hour, 0) & LENS.RED) {
          limit = Math.min(limit, gate.distance - 6);
        }
      }
      // Divert before entering the curve if a queue has filled the chosen exit.
      // Never change a decision once the car has begun its turn.
      if (this.exits.length > 1 && car.exit!.target.space < 0 && lane.length - s >= TURN_M) {
        for (const exit of this.exits) if (exit.target.space >= 0) { car.exit = exit; break; }
      }
      const target = car.exit?.target;
      if (target?.active) limit = Math.min(limit, lane.length + target.space);
      let speed = lane.streamSpeed;
      if (car.exit?.bend || car.entry) {
        const distance = Math.min(car.exit?.bend ? lane.length - s : Infinity, car.entry ? s : Infinity);
        speed = Math.min(speed, TURN_SPEED + Math.max(0, distance - TURN_M) * 0.35);
      }
      const end = this.cold ? Math.min(car.to, s + speed / TRAFFIC_HZ) : s + speed / TRAFFIC_HZ;
      car.to = Math.max(s, Math.min(limit, end));
      // Reserve the entrance before another approach tries to merge into the same gap.
      if (target?.active && car.to >= lane.length) target.space = car.to - lane.length - GAP_M;
      limit = car.to - GAP_M;
    }
  }

  draw(scene: TrafficScene): void {
    for (const car of this.cars) {
      scene.place(this.lane, car.from, car.to, car.paint, true, car.id, car);
      const next = car.exit?.target;
      if (car.to > this.lane.length && next?.active) {
        const entry = car.entry, exit = car.exit;
        car.entry = exit!.bend ? exit : undefined;
        car.exit = next.choose(car.paint);
        scene.place(next.lane, car.from - this.lane.length, car.to - this.lane.length, car.paint, true, car.id, car);
        car.entry = entry;
        car.exit = exit;
      }
    }
  }
}
