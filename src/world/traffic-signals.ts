import { colour, selfLit } from '../engine/palette';
import { SIGNAL_SHAPE } from './props-mesher';
import type { P2 } from './ribbon-shapes';

export const SIGNAL = {
  MIN_GREEN_S: 8,
  WALK_MPS: 1.2,
  WALK_START_S: 3,
  MIN_WALK_S: 10,
  ALL_RED_S: 2,
  YELLOW_S: 3,
  RED_YELLOW_S: 2,
  /** the night duty: from, to, local solar hours */
  DUTY_H: [0, 5] as [number, number],
  /** the duty's flashing: a period, lit its first half, seconds (wall clock) */
  BLINK_S: 1,
} as const;

/** the lenses lit, a bit each */
export const LENS = { RED: 1, YELLOW: 2, GREEN: 4 } as const;

/** the lenses' colours: lit (light sources), and unlit by day */
export const LENS_RGB = {
  RED: colour(255, 45, 30),
  YELLOW: colour(255, 190, 30),
  GREEN: colour(40, 255, 130),
  DARK: colour(26, 28, 30),
} as const;

/** a lens on its head's face, a hair in front of it: the unlit one, the lit one over it, metres */
export const LENS_OUT = { DARK: 0.01, LIT: 0.02 } as const;

/** A green window in seconds, shared by the rendered head and the traffic simulation. */
export interface SignalTiming { cycle: number; start: number; green: number; duty: boolean }
type Tags = Record<string, string>;
export interface SignalApproach { facing: P2; prio: number; lanes: number; tags: Tags }

const mod = (v: number, m: number): number => ((v % m) + m) % m;

/** Keep the same offset on both sides of a tile boundary. */
function signalShift(key: string, cycle: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return ((h ^ (h >>> 16)) >>> 0) % cycle;
}

// Timing tags are sparse and non-standard. Only accept unambiguous fixed durations.
function seconds(value?: string): number | undefined {
  if (!value) return;
  const m = /^(?:(\d+):([0-5]\d)|(\d+)\s*s?|PT(\d+)S)$/i.exec(value.trim());
  if (!m) return;
  const n = m[1] ? Number(m[1]) * 60 + Number(m[2]) : Number(m[3] ?? m[4]);
  return n <= 600 ? n : undefined;
}

function greenSeconds(tags: Tags): number | undefined {
  return seconds(tags['traffic_signals:green_per_cycle'] ?? tags['traffic_signals:green'] ?? tags['traffic_signals:green:duration']);
}

function walkSeconds(width: number): number {
  return width > 0 ? Math.max(SIGNAL.MIN_WALK_S, SIGNAL.WALK_START_S + Math.ceil(width / SIGNAL.WALK_MPS)) : 0;
}

/**
 * Group opposing approaches and nearly parallel carriageways, checking every pair so a
 * fan of oblique roads cannot collapse into one phase. Serve the busiest group first.
 * Pass the widest crossing for an exclusive walk, or each crossing's walking direction
 * and width to share compatible vehicle phases.
 */
export function signalPlan(approaches: readonly SignalApproach[], key: string, duty: boolean, tags: Tags,
  crossings: number | { parallel: readonly { normal: P2; width: number }[] } = 0) {
  const arms = approaches.map(({ facing, prio, lanes, tags }, index) => {
    const angle = mod(Math.round(Math.atan2(facing[1], facing[0]) * 1e6), Math.round(2 * Math.PI * 1e6));
    const phase = Number(tags['traffic_signals:phase']);
    const order = Number.isInteger(phase) && phase >= 0 ? phase : undefined;
    const green = greenSeconds(tags);
    return { index, facing, angle, prio, lanes, order, green, tags };
  }).sort((a, b) => b.prio - a.prio || b.lanes - a.lanes || a.angle - b.angle || (a.order ?? Infinity) - (b.order ?? Infinity));
  const groups: (typeof arms)[] = [];
  for (const a of arms) {
    const group = groups.find(g => g.every(b => {
      if (a.order !== undefined && b.order !== undefined && a.order !== b.order) return false;
      const dot = a.facing[0] * b.facing[0] + a.facing[1] * b.facing[1];
      return dot < -0.8660254 || dot > 0.9781476; // within 30° of opposing or 12° of parallel
    }));
    if (group) group.push(a); else groups.push([a]);
  }
  const phases = groups.map(group => {
    const lanes = group.reduce((sum, a) => sum + a.lanes, 0);
    // Use class and total inbound lanes as a proxy for demand. A single road
    // interrupted by a crossing can stay open longer between pedestrian phases.
    const demand = Math.round(2 * group[0].prio + 3 * Math.min(8, lanes) + (groups.length === 1 ? 12 : 0));
    const order = Math.min(...group.map(a => a.order ?? Infinity));
    const fixed = group.find(a => a.green)?.green ?? greenSeconds(tags);
    return { group, demand, order, fixed, minimum: SIGNAL.MIN_GREEN_S as number, green: fixed || SIGNAL.MIN_GREEN_S + demand };
  }).sort((a, b) => a.order - b.order || b.demand - a.demand || b.group[0].prio - a.group[0].prio);

  // Both directions of travel count. Require every arm in the phase to be within 30°
  // of the walk axis. Unmatched crossings share a separate all-red interval.
  let walk = typeof crossings === 'number' ? walkSeconds(crossings) : 0;
  const parallel = typeof crossings === 'number' ? [] : crossings.parallel.map(({ normal, width }) => {
    const duration = walkSeconds(width);
    let best = Math.cos(Math.PI / 6), phase: typeof phases[number] | undefined;
    for (const p of phases) {
      if (p.fixed && p.fixed < duration) continue;
      let alignment = 1;
      for (const { facing } of p.group) alignment = Math.min(alignment, Math.abs(facing[0] * normal[0] + facing[1] * normal[1]));
      if (alignment > best) {
        best = alignment;
        phase = p;
      }
    }
    if (!phase) {
      walk = Math.max(walk, duration);
      return -1;
    }
    phase.minimum = Math.max(phase.minimum, duration);
    phase.green = Math.max(phase.green, duration);
    return phase.group[0].index;
  });
  const gap = SIGNAL.YELLOW_S + SIGNAL.ALL_RED_S + SIGNAL.RED_YELLOW_S;
  const reserve = walk ? walk + SIGNAL.ALL_RED_S : groups.length === 1 && !parallel.length ? 12 : 0;
  const overhead = phases.length * gap + reserve;
  // Controller settings may be on the shared node or on individual approach nodes.
  // A green interval on an approach belongs only to its own phase.
  const sources = [tags, ...arms.map(a => a.tags)];
  const requested = sources.map(t => seconds(t['traffic_signals:cycle_time'] ?? t['traffic_signals:cycle'] ?? t['traffic_signals:duration'])).find(Boolean);
  const offset = sources.map(t => seconds(t['traffic_signals:offset'])).find(v => v !== undefined);
  const free = phases.filter(p => !p.fixed);
  const fixedTime = phases.reduce((sum, p) => sum + (p.fixed || 0), 0);
  // Distribute a mapped cycle's spare seconds proportionally, rounding cumulative shares
  // so the last boundary is exact. Ignore cycles too short for the required intervals.
  const minimum = free.reduce((sum, p) => sum + p.minimum, 0);
  if (requested && requested >= overhead + fixedTime + minimum) {
    const spare = requested - overhead - fixedTime - minimum;
    const total = free.reduce((sum, p) => sum + p.demand, 0);
    let used = 0, weight = 0;
    for (const p of free) {
      weight += p.demand;
      const end = Math.round(spare * weight / total);
      p.green = p.minimum + end - used;
      used = end;
    }
  }
  const natural = overhead + phases.reduce((sum, p) => sum + p.green, 0);
  const cycle = Math.max(1, natural, requested ?? 0);
  let start = offset ?? signalShift(key, cycle);
  const vehicles: SignalTiming[] = [];
  for (const p of phases) {
    for (const a of p.group) vehicles[a.index] = { start: start % cycle, cycle, green: p.green, duty };
    start += p.green + gap;
  }
  const pedestrian = { start: mod(start - SIGNAL.RED_YELLOW_S, cycle), cycle, green: walk, duty, pedestrian: true };
  const walks = parallel.map(i => i < 0 ? pedestrian : { ...vehicles[i], pedestrian: true });
  return { vehicles, pedestrian, walks };
}

/** Minor junctions can switch to flashing amber overnight. */
export function isMinorRoad(tags: Tags): boolean {
  return !/^(motorway|trunk|primary|secondary|tertiary)(_link)?$/.test(tags.highway ?? '');
}

function onDuty(duty: boolean, hour: number): boolean {
  return duty && hour >= SIGNAL.DUTY_H[0] && hour < SIGNAL.DUTY_H[1];
}

export function redElapsed(signal: SignalTiming, seconds: number, hour: number): number {
  if (onDuty(signal.duty, hour)) return 0;
  return Math.max(0, mod(seconds - signal.start, signal.cycle) - signal.green - SIGNAL.YELLOW_S);
}

export function signalAspect(signal: SignalTiming & { pedestrian?: boolean }, seconds: number, hour: number, blink = 0): number {
  return aspect(signal.cycle, signal.start, signal.green, signal.duty, !!signal.pedestrian, seconds, hour, blink);
}

function aspect(cycle: number, start: number, green: number, duty: boolean, pedestrian: boolean,
  seconds: number, hour: number, blink: number): number {
  if (onDuty(duty, hour)) return !pedestrian && mod(blink, SIGNAL.BLINK_S) < SIGNAL.BLINK_S / 2 ? LENS.YELLOW : 0;
  const t = mod(seconds - start, cycle);
  if (t < green) return LENS.GREEN;
  if (pedestrian) return LENS.RED;
  if (t < green + SIGNAL.YELLOW_S) return LENS.YELLOW;
  return t >= cycle - SIGNAL.RED_YELLOW_S ? LENS.RED | LENS.YELLOW : LENS.RED;
}

/** Post x/y/z, yaw, cycle, start, green, night duty, pedestrian. */
export const SIGNAL_STRIDE = 9;
export const WALK_SCALE = 0.78;
/** at most this many lenses of a light lit at once (red and yellow) */
export const MAX_LIT = 2;
/** vertices of a lens: a square, both windings */
export const LENS_VERTICES = 12;

/** the height of a lens (one LENS bit) over the post's foot, metres */
export function lensY(lens: number, pedestrian = false): number {
  if (pedestrian) return WALK_SCALE * (SIGNAL_SHAPE.YELLOW_Y + (lens === LENS.RED ? 0.18 : -0.18));
  return lens === LENS.RED ? SIGNAL_SHAPE.RED_Y : lens === LENS.YELLOW ? SIGNAL_SHAPE.YELLOW_Y : SIGNAL_SHAPE.GREEN_Y;
}

/** a lens's corners: a square LENS_HALF each way at height `y`, `out` in front of the head's face of a post at (x, z) facing `yaw` */
export function lensCorners(x: number, y: number, z: number, yaw: number, out: number, pedestrian = false): { x: number; y: number; z: number }[] {
  const scale = pedestrian ? WALK_SCALE : 1;
  const cx = Math.cos(yaw), cz = Math.sin(yaw), d = SIGNAL_SHAPE.HEAD_FRONT * scale + out, h = SIGNAL_SHAPE.LENS_HALF * scale;
  const px = x + cx * d, pz = z + cz * d;
  const at = (side: number, up: number) => ({ x: px - cz * side * h, y: y + up * h, z: pz + cx * side * h });
  return [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
}

/**
 * Each light's lenses lit now into `aspects` (one per light of `signals`, SIGNAL_STRIDE); true when
 * any is not what it held
 */
export function signalAspects(signals: Float32Array, simSeconds: number, localHour: number, blinkSeconds: number, aspects: Uint8Array): boolean {
  let changed = false;
  for (let i = 0, n = 0; i + SIGNAL_STRIDE <= signals.length; i += SIGNAL_STRIDE, n++) {
    const a = aspect(signals[i + 4], signals[i + 5], signals[i + 6], signals[i + 7] !== 0, signals[i + 8] !== 0, simSeconds, localHour, blinkSeconds);
    if (aspects[n] !== a) { aspects[n] = a; changed = true; }
  }
  return changed;
}

// Two triangles and their reverse winding. Write straight into the reusable GPU upload buffer.
const LENS_SIDES = [-1, 1, 1, -1, 1, -1, -1, 1, 1, -1, -1, 1];
const LENS_UP = [-1, -1, 1, -1, 1, 1, -1, 1, -1, -1, 1, 1];

/** Emit lit faces just in front of the dark lenses, returning the number of vertices. */
export function litLenses(signals: Float32Array, aspects: Uint8Array, verts: Float32Array, ramps: Uint32Array): number {
  let v = 0;
  for (let i = 0, n = 0; i + SIGNAL_STRIDE <= signals.length; i += SIGNAL_STRIDE, n++) {
    if (!aspects[n]) continue;
    const pedestrian = signals[i + 8] !== 0, scale = pedestrian ? WALK_SCALE : 1;
    const cx = Math.cos(signals[i + 3]), cz = Math.sin(signals[i + 3]);
    const d = SIGNAL_SHAPE.HEAD_FRONT * scale + LENS_OUT.LIT, h = SIGNAL_SHAPE.LENS_HALF * scale;
    const x = signals[i] + cx * d, z = signals[i + 2] + cz * d;
    for (let lens: number = LENS.RED; lens <= LENS.GREEN; lens <<= 1) {
      if (!(aspects[n] & lens)) continue;
      const ramp = selfLit(lens === LENS.RED ? LENS_RGB.RED : lens === LENS.YELLOW ? LENS_RGB.YELLOW : LENS_RGB.GREEN);
      const y = signals[i + 1] + lensY(lens, pedestrian);
      for (let k = 0; k < LENS_VERTICES; k++) {
        const side = LENS_SIDES[k] * h, normal = k < 6 ? -1 : 1;
        verts[v * 6] = x - cz * side;
        verts[v * 6 + 1] = y + LENS_UP[k] * h;
        verts[v * 6 + 2] = z + cx * side;
        verts[v * 6 + 3] = normal * cx;
        verts[v * 6 + 4] = 0;
        verts[v * 6 + 5] = normal * cz;
        ramps[v++] = ramp;
      }
    }
  }
  return v;
}
