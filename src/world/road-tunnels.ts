import { EARTH_R } from './geodesy';
import { LIFT_GRADE } from './road-levels';
import { roadWindow } from './road-heights';
import { isCarriageway, isRailWay, type RoadNet } from './road-net';
import type { RoadSurface } from './road-pull';

export const TUNNEL_OPENING_M = 4.8;
const CLEARANCE_M = TUNNEL_OPENING_M + 1.4;
const ROOF_PROBE_M = 22;
const NATURAL_COVER_M = 45;
const COVER_RUN_M = 8;
const APPROACH_PROBE_M = 16;
const MAX_CUT_M = 8;
const MAX_RAMP_M = 105;
/** Max grade correction for a smoothstep ramp, relative to the terrain's original road grade. */
const MAX_EXTRA_GRADE = 0.11;
const RAIL_EXTRA_GRADE = 0.075;
/** A turnout and the tracks immediately beside it share the excavated grade. */
const RAIL_CUT_BED_M = 11;
const RAIL_CUT_EDGE_M = 24;
const M_PER_DEG = EARTH_R * Math.PI / 180;

export interface TunnelMouth {
  floor: number;
  cut: boolean;
}

export interface TunnelApproaches {
  /** Floor height and approach type at each connected portal, by its lon,lat key. */
  mouths: ReadonlyMap<string, TunnelMouth>;
  /** Depression under the original road profile, indexed by network sample. */
  drop?: Float64Array;
}

/** Cut exposed road and rail approaches where the DEM leaves too little cover at a portal. */
export function lowerTunnelApproaches(net: RoadNet, h: Float64Array, dem: ArrayLike<number>): TunnelApproaches | undefined {
  const { ways, samples, next } = net;
  const mode = ways.map(({ line: { tags }, water }) => water ? undefined :
    isRailWay(tags) ? tags.railway : isCarriageway(tags) ? 'road' : undefined);
  if (!ways.some((w, i) => w.tunnel && mode[i])) return undefined;
  const portals: Array<{ key: string; sample: number; cut: boolean }> = [];
  let drop: Float64Array | undefined;
  const unit = (from: number, to: number): [number, number] => {
    const a = samples[from], b = samples[to];
    const x = (b.lon - a.lon) * Math.cos(a.lat * Math.PI / 180), y = b.lat - a.lat;
    const length = Math.hypot(x, y) || 1;
    return [x / length, y / length];
  };
  const continuations = (from: number) => next[from].filter(([s, d]) =>
    d === 0 && mode[samples[s].way] === mode[samples[from].way]).map(([s]) => s);
  const adjacent = (sample: number, sign: number) => next[sample].find(([s, d]) => d > 0 && s === sample + sign);
  const reliefAt = (way: RoadNet['ways'][number], from: number, sign: number, distance: number): number => {
    let s = from;
    while (s + sign >= way.first && s + sign < way.first + way.count) {
      const n = s + sign, d = Math.abs(samples[n].d - samples[from].d);
      if (d >= distance) {
        const previous = Math.abs(samples[s].d - samples[from].d);
        return dem[s] + (dem[n] - dem[s]) * ((distance - previous) / (d - previous));
      }
      s = n;
    }
    return dem[s];
  };

  for (let i = 0; i < ways.length; i++) {
    const way = ways[i];
    const rail = mode[i] !== 'road';
    if (!way.tunnel || !mode[i] || way.count < 2) continue;
    const last = way.first + way.count - 1;
    for (const [end, sign] of [[way.first, 1], [last, -1]]) {
      const joined = continuations(end);
      if (joined.some((s) => ways[samples[s].way].tunnel)) continue;
      const [x, y] = unit(end, end + sign);
      const candidates = joined.flatMap((s) => {
        const ground = ways[samples[s].way];
        const towards = s === ground.first ? 1 : s === ground.first + ground.count - 1 ? -1 : 0;
        if (!towards || ground.bridge || !adjacent(s, towards) || !Number.isFinite(h[s])) return [];
        const [u, v] = unit(s, s + towards);
        const alignment = -x * u - y * v;
        const sameClass = rail ? ground.line.tags.service === way.line.tags.service : ground.line.tags.highway === way.line.tags.highway;
        const length = samples[ground.first + ground.count - 1].d;
        return alignment > 0.7 ? [{ s, towards, length, score: alignment + (sameClass ? 0.25 : 0) }] : [];
      });
      candidates.sort((a, b) => b.score - a.score);
      const approach = candidates[0];
      if (!approach) continue;

      const { lon, lat } = samples[end];
      const key = `${lon},${lat}`;
      // Use the same DEM at a fixed distance from the mouth in either tile. A mountain may
      // gain enough cover after the first few samples, so check that the rise lasts.
      const buffer = roadWindow(lat) / 0.6;
      const coverReach = Math.min(NATURAL_COVER_M, buffer, samples[last].d / 2);
      const ground = ways[samples[approach.s].way];
      const roofAt = (distance: number) => reliefAt(way, end, sign, distance);
      // In a mountain cut the DEM can already be above the pavement at the tagged mouth.
      const approachGround = reliefAt(ground, approach.s, approach.towards, APPROACH_PROBE_M);
      const crown = Math.min(dem[end], approachGround) + CLEARANCE_M;
      const natural = coverReach >= ROOF_PROBE_M + COVER_RUN_M
        && roofAt(coverReach - COVER_RUN_M) >= crown && roofAt(coverReach) >= crown;
      const reach = Math.min(MAX_RAMP_M, buffer - coverReach, approach.length);
      const depth = Math.min(MAX_CUT_M, crown - roofAt(Math.min(coverReach, ROOF_PROBE_M)), reach * (rail ? RAIL_EXTRA_GRADE : MAX_EXTRA_GRADE) / 1.5);
      const cut = !natural && depth >= 1;
      portals.push({ key, sample: approach.s, cut });
      if (!cut) continue;
      drop ??= new Float64Array(samples.length);
      const { s: start, towards } = approach;
      const grade = (d: number) => depth * smoothStep(1 - d / reach);
      if (rail) {
        gradeRailCut(net, mode, mode[i]!, start, towards, reach, grade, drop);
        continue;
      }
      for (let s = start; s >= ground.first && s < ground.first + ground.count; s += towards) {
        const d = Math.abs(samples[s].d - samples[start].d);
        if (d >= reach) break;
        drop[s] = Math.max(drop[s], grade(d));
      }
    }
  }
  if (!portals.length) return undefined;
  if (drop) {
    gradeRoadForks(net, mode, h, drop);
    for (let i = 0; i < h.length; i++) h[i] -= drop[i];
  }
  return { mouths: new Map(portals.map(({ key, sample, cut }) => [key, { floor: h[sample], cut }])), drop };
}

function smoothStep(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

/** Keep a slip road in the plane of the tunnel approach while their beds overlap.
 * Only follow arms leaving the same node in the same direction. A street crossing
 * the tunnel or passing beside its portal must stay on the original terrain. */
function gradeRoadForks(net: RoadNet, modes: readonly (string | undefined)[], h: Float64Array, drop: Float64Array): void {
  const { samples, ways, next } = net;
  const ground = ways.map((w, i) => modes[i] === 'road' && !w.bridge && !w.tunnel);
  const forkDrop = new Map<number, number>();
  for (const [wi, w] of ways.entries()) {
    if (!ground[wi] || !drop.subarray(w.first, w.first + w.count).some(d => d > 0)) continue;
    const last = w.first + w.count - 1;
    for (let i = w.first; i <= last; i++) {
      for (const [j, distance] of next[i]) {
        const v = ways[samples[j].way];
        if (distance || !ground[samples[j].way] || v === w) continue;
        const origin = samples[i], kx = M_PER_DEG * Math.cos(origin.lat * Math.PI / 180);
        const x = (p: number) => (samples[p].lon - origin.lon) * kx;
        const y = (p: number) => (samples[p].lat - origin.lat) * M_PER_DEG;
        for (const [a, da] of next[i]) for (const [b, db] of next[j]) {
          if (!da || !db || !drop[a] || x(a) * x(b) + y(a) * y(b) < 0.8 * da * db) continue;
          const step = a - i, branch = b - j;
          for (let p = j; p >= v.first && p < v.first + v.count; p += branch) {
            if (Math.abs(samples[p].d - samples[j].d) > MAX_RAMP_M) break;
            let best = Infinity, floor = Infinity;
            for (let r = i, s = a; s >= w.first && s <= last && drop[s]; r = s, s += step) {
              const dx = x(s) - x(r), dy = y(s) - y(r), px = x(p) - x(r), py = y(p) - y(r);
              const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
              const off = Math.hypot(px - t * dx, py - t * dy);
              if (off >= best) continue;
              best = off;
              floor = (1 - t) * (h[r] - drop[r]) + t * (h[s] - drop[s]);
            }
            if (best > w.half + v.half + 2) break;
            const cut = Math.min(MAX_CUT_M, h[p] - floor);
            if (cut > drop[p]) forkDrop.set(p, Math.max(forkDrop.get(p) ?? 0, cut));
          }
        }
      }
    }
  }
  // Release the cut along the branch, including short continuations.
  const queue: number[] = [];
  const released = new Map<number, number>();
  for (const [p, cut] of forkDrop) {
    drop[p] = cut;
    queue.push(p);
  }
  for (let k = 0; k < queue.length; k++) {
    const p = queue[k];
    for (const [s, length] of next[p]) {
      if (!ground[samples[s].way] || (drop[s] && !released.has(s))) continue;
      // Even on a rising hillside the excavation must taper back to zero.
      const distance = (released.get(p) ?? 0) + length;
      const limit = MAX_CUT_M * (1 - distance / MAX_RAMP_M);
      const cut = Math.min(limit, h[s] - (h[p] - drop[p] + LIFT_GRADE * length));
      if (!(cut > drop[s] + 1e-6)) continue;
      drop[s] = cut;
      released.set(s, distance);
      queue.push(s);
    }
  }
}

/** Extend the smooth approach profile across adjacent tracks, including short sidings and turnouts. */
function gradeRailCut(
  net: RoadNet, modes: readonly (string | undefined)[], mode: string, start: number, direction: number,
  reach: number, grade: (station: number) => number, drop: Float64Array,
): void {
  const { samples, ways } = net;
  const origin = samples[start], way = ways[origin.way];
  const kx = M_PER_DEG * Math.cos(origin.lat * Math.PI / 180);
  const axis: Array<{ x: number; y: number; d: number }> = [];
  let west = 0, east = 0, south = 0, north = 0;
  for (let s = start; s >= way.first && s < way.first + way.count; s += direction) {
    const p = samples[s], d = Math.abs(p.d - origin.d);
    const x = (p.lon - origin.lon) * kx, y = (p.lat - origin.lat) * M_PER_DEG;
    axis.push({ x, y, d });
    west = Math.min(west, x); east = Math.max(east, x);
    south = Math.min(south, y); north = Math.max(north, y);
    if (d >= reach) break;
  }
  for (let s = 0; s < samples.length; s++) {
    const p = samples[s], track = ways[p.way];
    if (modes[p.way] !== mode || track.tunnel || track.bridge) continue;
    const x = (p.lon - origin.lon) * kx, y = (p.lat - origin.lat) * M_PER_DEG;
    if (x < west - RAIL_CUT_EDGE_M || x > east + RAIL_CUT_EDGE_M || y < south - RAIL_CUT_EDGE_M || y > north + RAIL_CUT_EDGE_M) continue;
    let distance = Infinity, station = 0;
    for (let i = 1; i < axis.length; i++) {
      const a = axis[i - 1], b = axis[i], dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
      const off = Math.hypot(x - a.x - dx * t, y - a.y - dy * t);
      if (off >= distance) continue;
      distance = off;
      station = a.d + (b.d - a.d) * t;
    }
    const share = smoothStep((RAIL_CUT_EDGE_M - distance) / (RAIL_CUT_EDGE_M - RAIL_CUT_BED_M));
    drop[s] = Math.max(drop[s], grade(station) * share);
  }
}

/** Find the road floor and the original grade under a mapped roadside retaining wall. */
export function tunnelWallGrade(roads: RoadSurface | undefined) {
  const drop = roads?.tunnels?.drop;
  if (!drop) return undefined;
  const { net, z } = roads;
  const ramps = net.samples.flatMap((a, i) => {
    const b = net.samples[i + 1];
    if (!b || a.way !== b.way || !(drop[i] || drop[i + 1])) return [];
    return [{ a, b, i, half: net.ways[a.way].half }];
  });
  return (lon: number, lat: number, east: number, north: number): { floor: number; rim: number } | undefined => {
    const k = Math.PI * EARTH_R / 180, kx = k * Math.cos(lat * Math.PI / 180);
    let best = Infinity;
    let grade: { floor: number; rim: number } | undefined;
    for (const { a, b, i, half } of ramps) {
      const reach = half + 3;
      if (lat < Math.min(a.lat, b.lat) - reach / k || lat > Math.max(a.lat, b.lat) + reach / k ||
          lon < Math.min(a.lon, b.lon) - reach / kx || lon > Math.max(a.lon, b.lon) + reach / kx) continue;
      const dx = (b.lon - a.lon) * kx, dy = (b.lat - a.lat) * k, len = Math.hypot(dx, dy);
      if (Math.abs(dx * east + dy * north) < len * Math.hypot(east, north) * 0.75) continue;
      const x = (lon - a.lon) * kx, y = (lat - a.lat) * k;
      const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (len * len)));
      const distance = Math.hypot(x - t * dx, y - t * dy);
      const depression = drop[i] + (drop[i + 1] - drop[i]) * t;
      if (distance >= best || distance > reach || distance < half / 2 || depression < 0.15) continue;
      const floor = z[i] + (z[i + 1] - z[i]) * t;
      best = distance;
      grade = { floor, rim: floor + depression };
    }
    return grade;
  };
}
