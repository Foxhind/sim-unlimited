import { parseLength } from './building-mesher';
import { latLonToEnu } from './geodesy';
import { projectOutline } from './level-outline';
import { DEM_MAX_Z, demHeights } from './terrain-source';
import { channelArea } from './water-flow';
import { interiorWaterSamples } from './water-reference';
import type { Pad } from './aerodrome';
import type { LonLat, OsmArea } from './osm-types';

const WATER_BLEND_M = 35;
const MAX_ELE_DELTA_M = 20;
const PROFILE_STEP_M = 60;

interface Station { site: LonLat; x: number; y: number; h: number; nx: number; ny: number }
export type WaterProfile = Station[][];

/** Interpolate between successive cross sections measured along the mapped channel. */
export function riverHeight(profile: WaterProfile, x: number, y: number, reach = Infinity): number {
  let nearest = reach * reach, height = NaN;
  for (const run of profile) for (let i = 1; i < run.length; i++) {
    const a = run[i - 1], b = run[i], dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length2));
    const d = (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2;
    if (d >= nearest) continue;
    nearest = d;
    // Bisect a bend at the station. The entire section through it has its measured height.
    const startSpan = dx * a.nx + dy * a.ny, endSpan = dx * b.nx + dy * b.ny;
    const before = startSpan > 1e-6 ? Math.max(0, ((x - a.x) * a.nx + (y - a.y) * a.ny) / startSpan) : t;
    const after = endSpan > 1e-6 ? Math.max(0, ((b.x - x) * b.nx + (b.y - y) * b.ny) / endSpan) : 1 - t;
    const f = before + after > 0 ? before / (before + after) : t;
    height = a.h + f * (b.h - a.h);
  }
  return height;
}

/** Carry the network's smoothed, incised grade across the full polygon. The cached
 * DEM profile is shared with terrain-only tiles and must stay unchanged. */
export function gradeWaterPad(pad: Pad, levelAt: (p: LonLat) => number | undefined): Pad {
  if (!pad.profile) return pad;
  const profile = pad.profile.map(run => {
    const levels = run.map(s => {
      const h = levelAt(s.site);
      return h === undefined ? undefined : s.h === 0 ? 0 : Math.max(0, h);
    });
    // Use the shared run's endpoints, not the extent of this tile's network:
    // neighbours see different lengths of the same reach across their seam.
    const last = run.length - 1;
    const outlet = levels[last] ?? run[last].h;
    const descending = (levels[0] ?? run[0].h) >= outlet;
    if (descending) for (let i = 1; i < last; i++) {
      const h = levels[i], previous = levels[i - 1];
      if (h !== undefined && previous !== undefined && run[i].h > 0)
        levels[i] = Math.max(outlet, Math.min(previous, h));
    }
    return run.map((s, i) => levels[i] === undefined ? s : { ...s, h: levels[i] });
  });
  return { ...pad, profile, h0: profile[0][0].h };
}

/** Clip a station's cross section to the visible water, even when its axis is outside the tile. */
function waterSections(s: Station, polygon: NonNullable<Pad['polygon']>, profile: WaterProfile): LonLat[][] {
  const cuts: { d: number; at: LonLat }[] = [];
  for (let r = 0; r < polygon.local.length; r++) {
    const ring = polygon.local[r], ll = polygon.rings[r];
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
      const a = (ax - s.x) * s.nx + (ay - s.y) * s.ny, b = (bx - s.x) * s.nx + (by - s.y) * s.ny;
      if ((a > 0) === (b > 0)) continue;
      const t = a / (a - b);
      const d = -(ax + t * (bx - ax) - s.x) * s.ny + (ay + t * (by - ay) - s.y) * s.nx;
      cuts.push({ d, at: [ll[i - 1][0] + t * (ll[i][0] - ll[i - 1][0]), ll[i - 1][1] + t * (ll[i][1] - ll[i - 1][1])] });
    }
  }
  cuts.sort((a, b) => a.d - b.d);
  const sections: LonLat[][] = [];
  for (let i = 1; i < cuts.length; i += 2) {
    const a = cuts[i - 1], b = cuts[i], mid = (a.d + b.d) / 2;
    // A transect can meet the same river again on the other side of a meander.
    if (b.d - a.d > 0.05 && Math.abs(riverHeight(profile, s.x - mid * s.ny, s.y + mid * s.nx) - s.h) < 0.02)
      sections.push([a.at, b.at]);
  }
  return sections;
}

async function riverProfile(area: OsmArea, origin: Pad['origin']): Promise<WaterProfile> {
  const { axes, mouths } = area.waterReference!;
  const sites: LonLat[] = [];
  const runs: Station[][] = [];
  const mouthXY = mouths.map(([lon, lat]) => latLonToEnu(origin, lat, lon, 0));
  for (const axis of axes) {
    const run: Station[] = [];
    for (let i = 1; i < axis.length; i++) {
      const a = axis[i - 1], b = axis[i];
      const [ax, ay] = latLonToEnu(origin, a[1], a[0], 0), [bx, by] = latLonToEnu(origin, b[1], b[0], 0);
      const length = Math.hypot(bx - ax, by - ay);
      if (length < 0.05) continue;
      const n = Math.ceil(length / PROFILE_STEP_M);
      for (let j = run.length ? 1 : 0; j <= n; j++) {
        const t = j / n;
        const site: LonLat = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        sites.push(site);
        run.push({ site, x: ax + t * (bx - ax), y: ay + t * (by - ay), h: 0, nx: 0, ny: 0 });
      }
    }
    if (run.length) runs.push(run);
  }
  const heights = await demHeights(sites, DEM_MAX_Z);
  let k = 0;
  for (const run of runs) for (let i = 0; i < run.length; i++) {
    const s = run[i], a = run[Math.max(0, i - 1)], b = run[Math.min(i + 1, run.length - 1)];
    const l = Math.hypot(s.x - a.x, s.y - a.y) || 1, r = Math.hypot(b.x - s.x, b.y - s.y) || 1;
    const dx = (s.x - a.x) / l + (b.x - s.x) / r, dy = (s.y - a.y) / l + (b.y - s.y) / r;
    const len = Math.hypot(dx, dy) || 1;
    s.nx = dx / len; s.ny = dy / len;
    s.h = Math.max(0, heights[k++]);
    if (mouthXY.some(([x, y]) => Math.hypot(x - s.x, y - s.y) < 2)) s.h = 0;
  }
  return runs.filter((run) => run.every((s) => Number.isFinite(s.h)));
}

export async function buildWaterPad({ key, area }: { key: string; area: OsmArea }): Promise<Pad | null> {
  const { rings, tags, waterReference: ref } = area;
  if (!rings[0] || rings[0].length < 4) return null;
  const anchor = ref?.anchor ?? ref?.axes[0]?.[0];
  const { origin, polygon } = projectOutline(rings, anchor && { lon: anchor[0], lat: anchor[1] });
  const base = { key, origin, hull: polygon.local[0], ring: rings[0], ge: 0, gn: 0, blend: WATER_BLEND_M, polygon, water: true as const };
  if (ref?.axes.length) {
    const profile = await riverProfile(area, origin);
    if (!profile.length) return null;
    const sections: LonLat[][] = [];
    for (const run of profile) for (const s of run) sections.push(...waterSections(s, polygon, profile));
    return { ...base, h0: profile[0][0].h, profile, sections, flowAxes: channelArea(area) ? ref.axes : undefined };
  }
  if (['river', 'riverbank', 'canal', 'stream'].includes(tags.waterway ?? tags.water)) return null;
  if (ref?.mouths.length) return { ...base, h0: 0 };
  const samples = ref?.samples ?? interiorWaterSamples(rings);
  if (!samples.length) return null;
  const heights = (await demHeights(samples, DEM_MAX_Z)).filter(Number.isFinite).sort();
  if (heights.length < Math.ceil(samples.length / 2)) return null;
  const median = (heights[Math.floor((heights.length - 1) / 2)] + heights[Math.floor(heights.length / 2)]) / 2;
  const ele = parseLength(tags.ele);
  const h0 = Math.fround(ele !== undefined && Math.abs(ele - median) <= MAX_ELE_DELTA_M ? ele : median);
  if (h0 < 0) return null;
  return { ...base, h0 };
}
