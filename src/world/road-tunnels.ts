import { EARTH_R } from './geodesy';
import { roadWindow } from './road-heights';
import { isCarriageway, type RoadNet } from './road-net';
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

export interface TunnelMouth {
  floor: number;
  cut: boolean;
}

export interface TunnelApproaches {
  /** Road height and approach type at each connected vehicle portal, by its lon,lat key. */
  mouths: ReadonlyMap<string, TunnelMouth>;
  /** Depression under the original road profile, indexed by network sample. */
  drop?: Float64Array;
}

/** Lower the exposed carriageway where the DEM leaves too little cover at a vehicle tunnel. */
export function lowerTunnelApproaches(net: RoadNet, h: Float64Array, dem: ArrayLike<number>): TunnelApproaches | undefined {
  const { ways, samples, next } = net;
  const isVehicleWay = (w: RoadNet['ways'][number]) => !w.water && isCarriageway(w.line.tags);
  if (!ways.some((w) => w.tunnel && isVehicleWay(w))) return undefined;
  const portals: Array<{ key: string; sample: number; cut: boolean }> = [];
  let drop: Float64Array | undefined;
  const vehicular = ways.map(isVehicleWay);
  const unit = (from: number, to: number): [number, number] => {
    const a = samples[from], b = samples[to];
    const x = (b.lon - a.lon) * Math.cos(a.lat * Math.PI / 180), y = b.lat - a.lat;
    const length = Math.hypot(x, y) || 1;
    return [x / length, y / length];
  };
  const continuations = (from: number) => next[from].filter(([s, d]) => d === 0 && vehicular[samples[s].way]).map(([s]) => s);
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
    if (!way.tunnel || !vehicular[i] || way.count < 2) continue;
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
        const sameClass = ground.line.tags.highway === way.line.tags.highway;
        return alignment > 0.7 ? [{ s, towards, score: alignment + (sameClass ? 0.25 : 0) }] : [];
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
      const approachLength = samples[ground.first + ground.count - 1].d;
      const reach = Math.min(MAX_RAMP_M, buffer - coverReach, approachLength);
      const depth = Math.min(MAX_CUT_M, crown - roofAt(Math.min(coverReach, ROOF_PROBE_M)), reach * MAX_EXTRA_GRADE / 1.5);
      const cut = !natural && depth >= 1;
      portals.push({ key, sample: approach.s, cut });
      if (!cut) continue;
      drop ??= new Float64Array(samples.length);
      for (let s = approach.s; s >= ground.first && s < ground.first + ground.count; s += approach.towards) {
        const d = Math.abs(samples[s].d - samples[approach.s].d);
        if (d >= reach) break;
        const t = 1 - d / reach;
        drop[s] = Math.max(drop[s], depth * t * t * (3 - 2 * t));
      }
    }
  }
  if (!portals.length) return undefined;
  if (drop) for (let i = 0; i < h.length; i++) h[i] -= drop[i];
  return { mouths: new Map(portals.map(({ key, sample, cut }) => [key, { floor: h[sample], cut }])), drop };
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
