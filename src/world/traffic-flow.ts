import { LENS, SIGNAL, signalAspect } from './traffic-signals';

/** One pair of consecutive states drives all intervening frames. */
export const TRAFFIC_HZ = 4;
const DT = 1 / TRAFFIC_HZ;
const CELL_M = 18;
const WAVE_MPS = 9;
const SATURATION = 0.5;
/** Enough room even for two 12.4 m lorries. */
export const GAP_M = 13.5;
const JAM = 1 / GAP_M;
const CYCLE = SIGNAL.PHASE_S * SIGNAL.PHASES;

export interface Gate {
  distance: number;
  phases: number;
  shift: number;
  duty: boolean;
}

/**
 * Cell transmission in cumulative coordinates. N[i] counts cars that have crossed boundary i.
 * N[i] - N[i+1] is the number in cell i. An integer contour of N is one car, including while
 * it is standing still. A red gate freezes its own count, leaving the upstream cells to fill.
 */
export class LaneFlow {
  private readonly x: Float64Array;
  private readonly inverseLength: Float64Array;
  private readonly gates: { index: number; signal: Gate; closed: boolean }[] = [];
  private previous: Float64Array;
  private current: Float64Array;
  private tick = NaN;
  private readonly nominalRate: number;
  private rate = 0;
  private readonly positions: Float64Array;
  private readonly starts: Float64Array;
  private first = 0;
  private last = -1;
  private sampled = NaN;

  constructor(length: number, private speed: number, spacing: number, private seed: number, signals: Gate[]) {
    this.nominalRate = speed / spacing;
    const edges = [0];
    const append = (end: number) => {
      const start = edges[edges.length - 1];
      const n = Math.max(1, Math.floor((end - start) / CELL_M));
      for (let i = 1; i <= n; i++) edges.push(start + (end - start) * i / n);
    };
    for (const signal of signals) {
      // Stop the centre early enough to keep the front of the largest cab behind the line.
      const end = Math.max(0, Math.min(length, signal.distance - 6));
      if (end > edges[edges.length - 1]) append(end);
      this.gates.push({ index: edges.length - 1, signal, closed: false });
    }
    if (length > edges[edges.length - 1]) append(length);
    this.x = Float64Array.from(edges);
    this.inverseLength = new Float64Array(edges.length - 1);
    for (let i = 0; i < this.inverseLength.length; i++) this.inverseLength[i] = 1 / (edges[i + 1] - edges[i]);
    this.current = new Float64Array(edges.length);
    this.previous = new Float64Array(edges.length);
    // Consecutive integer contours wrap through a fixed-size ring, with room for entries and exits.
    this.positions = new Float64Array(Math.ceil(length * JAM) + 4);
    this.starts = new Float64Array(this.positions.length);
  }

  /** Seed a cold view with the queue and the gap produced by each current red phase. */
  private initialise(tick: number, hour: number): void {
    const x = this.x, n = this.current;
    const time = tick * DT;
    const phase = time * this.rate + this.seed / 65536;
    for (let i = 0; i < x.length; i++) n[i] = phase - x[i] * this.rate / this.speed;
    for (const { index, signal } of this.gates) {
      // All phase changes are on whole slot boundaries. Walk back at most one cycle.
      let start = time;
      while (time - start < CYCLE && (signalAspect(signal.phases, signal.shift, signal.duty, start, hour, 0) & LENS.RED)) {
        start = Math.floor(start / SIGNAL.PHASE_S) * SIGNAL.PHASE_S - DT;
      }
      if (start < time) n[index] -= this.rate * (time - start - DT);
    }
    // Each closed gate bounds the downstream count and the queue behind it by the available space.
    for (let i = 1; i < n.length; i++) n[i] = Math.min(n[i], n[i - 1]);
    for (let i = n.length - 2; i >= 0; i--) n[i] = Math.min(n[i], n[i + 1] + JAM * (x[i + 1] - x[i]));
    this.sampled = NaN;
    this.tick = tick;
  }

  private step(tick: number, hour: number): void {
    const from = this.current, to = this.previous;
    const last = from.length - 1;
    let send = this.rate;
    for (let i = 0; i < last; i++) {
      const occupancy = from[i] - from[i + 1];
      const density = occupancy * this.inverseLength[i];
      // Also cap transfers by actual space and contents for short cells between close gates.
      const room = JAM * (this.x[i + 1] - this.x[i]) - occupancy;
      to[i] = from[i] + Math.max(0, Math.min(send * DT, (JAM - density) * WAVE_MPS * DT, room));
      send = Math.min(SATURATION, density * this.speed, occupancy * TRAFFIC_HZ);
    }
    to[last] = from[last] + Math.max(0, send * DT);
    for (let k = 0; k < this.gates.length; k++) {
      const { index, signal } = this.gates[k];
      // Flashing yellow at night permits traffic throughout the blink cycle.
      const aspect = signalAspect(signal.phases, signal.shift, signal.duty, tick * DT, hour, 0);
      this.gates[k].closed = (aspect & LENS.RED) !== 0;
      if (this.gates[k].closed) to[index] = from[index];
    }
    this.previous = from;
    this.current = to;
  }

  /** A short lead-in resolves a recent green, even after a seek or a large time acceleration. */
  advance(tick: number, hour: number, density = 1): void {
    if (tick === this.tick) return;
    // Modulate arrivals only. Keep the cumulative counts, including all queued vehicles.
    this.rate = Math.min(this.nominalRate * density, SATURATION);
    if (!(tick > this.tick && tick - this.tick <= 8)) this.initialise(tick - 4, hour);
    while (this.tick < tick) {
      this.step(++this.tick, hour);
      // Preserve the speed limit across dropped frames, but skip invisible cold-start samples.
      if (this.tick < tick && this.sampled === this.tick - 1) this.sample();
    }
  }

  /** Invert the two monotone profiles in one sweep, including entries and exits during this tick. */
  private sample(): void {
    const a = this.previous, b = this.current, x = this.x;
    const last = x.length - 1, size = this.positions.length;
    const continuous = this.sampled === this.tick - 1;
    // Defer entries if a visible queue still fills the lane after its contours have advanced.
    const admitted = Math.floor(b[0]);
    const first = continuous ? Math.min(admitted, this.last + size - 1) : admitted;
    let i = 0, j = 0;
    let id = first;
    for (; id > a[last] || (continuous && id >= this.last); id--) {
      const slot = ((id % size) + size) % size;
      let start: number;
      if (continuous && id <= this.first && id >= this.last) {
        start = this.positions[slot];
        if (start >= x[last]) break;
      } else if (id > a[0]) {
        start = (a[0] - id) * this.speed / this.rate;
      } else {
        while (i < last - 1 && a[i + 1] >= id) i++;
        start = x[i] + (x[i + 1] - x[i]) * (a[i] - id) / Math.max(1e-9, a[i] - a[i + 1]);
      }
      while (j < last - 1 && b[j + 1] >= id) j++;
      const end = id <= b[last] ? x[last] + (b[last] - id) * this.speed / this.rate
        : x[j] + (x[j + 1] - x[j]) * (b[j] - id) / Math.max(1e-9, b[j] - b[j + 1]);
      // A nearly empty cell amplifies interpolation errors at the head of a departing queue.
      // Limit the visible contour to free speed and carry the remainder to the next tick.
      this.starts[slot] = start;
      this.positions[slot] = Math.max(start, Math.min(end, start + this.speed * DT));
    }
    // Speed limiting can leave a visible car behind its contour when the phase changes.
    // Sweep back from the leader, enforcing each red line and the jam spacing behind it.
    let limit = Infinity, gate = this.gates.length - 1;
    for (let n = id + 1; n <= first; n++) {
      const slot = ((n % size) + size) % size;
      const start = this.starts[slot];
      while (gate >= 0 && x[this.gates[gate].index] >= start) {
        const g = this.gates[gate--];
        if (g.closed) limit = Math.min(limit, x[g.index]);
      }
      this.positions[slot] = Math.max(start, Math.min(this.positions[slot], limit));
      limit = this.positions[slot] - GAP_M;
    }
    this.first = first;
    this.last = id + 1;
    this.sampled = this.tick;
  }

  cars(emit: (id: number, from: number, to: number) => void): void {
    if (this.sampled !== this.tick) this.sample();
    const size = this.positions.length;
    for (let id = this.first; id >= this.last; id--) {
      const slot = ((id % size) + size) % size;
      emit(id, this.starts[slot], this.positions[slot]);
    }
  }
}
