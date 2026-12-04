import { colourOf, LIGHT, type RGB } from '../engine/palette';
import { parseLength } from './building-mesher';
import { latLonToEnu, tileBounds, tileCenter, type Tile } from './geodesy';
import type { LonLat, OsmPoint } from './osm-types';
import { pushPrism } from './mast-mesher';
import type { HeightSampler } from './terrain-source';

/**
 * Lighthouses and the sea's lights (man_made=lighthouse | beacon, seamark:type=light_major |
 * light_minor | beacon_*): a tower, a harbour light's post or a cardinal beacon's banded pole, and
 * its light flashing at night as the chart gives it (seamark:light:character, period, group,
 * sequence; the first of a sectored light's). A lighthouse and its light are often two nodes a few
 * metres apart: the nodes within MERGE_M are one site. The light stands at its seamark height over
 * the sea where that is over the ground (the tower reaches up to it), else on a tower of its kind.
 *
 * Buoys (seamark:type=buoy_*) float on the water in their shape and colours as charted
 * (seamark:buoy_*:shape, colour, colour_pattern), their topmark on top (seamark:topmark:*; a
 * cardinal's and an isolated danger's by their kind when untagged), their light over it. A buoy is a
 * site of its own: a channel's pair often lie closer than MERGE_M.
 */
export const LIGHTHOUSE = {
  MERGE_M: 40,
  /** a tower's height without the light's: a lighthouse's, a harbour light's post */
  TOWER_M: { lighthouse: 14, post: 6, cardinal: 5, buoy: 0 } as Record<SiteKind, number>,
  /** the tower reaches its light's height within these */
  MIN_M: 3,
  MAX_M: 40,
  /** a lighthouse: its tower's radius at the foot and the top, its gallery, lantern and roof */
  FOOT_R: 2.2,
  TOP_R: 1.6,
  GALLERY: { R: 2.5, H: 0.4 },
  LANTERN: { R: 1.2, H: 2 },
  ROOF: { R: 1.5, H: 1.2 },
  /** a post's and a pole's radius */
  POST_R: 0.5,
  POLE_R: 0.35,
  SIDES: 8,
  WHITE: [232, 230, 222] as RGB,
  RED: [190, 44, 40] as RGB,
  GLASS: [40, 52, 60] as RGB,
  /** the light's colours on the chart: the fixed light colours (palette LIGHT.SEA_*), shining at night as a beacon does */
  COLOURS: {
    white: LIGHT.SEA_WHITE, red: LIGHT.SEA_RED, green: LIGHT.SEA_GREEN, yellow: LIGHT.SEA_YELLOW, blue: LIGHT.SEA_BLUE, orange: LIGHT.SEA_ORANGE,
  } as Record<string, number>,
  /** a flash, a long flash; a quick and a very quick light's period, its flash */
  FLASH_S: 0.5,
  LONG_S: 2,
  QUICK: [1, 0.3] as [number, number],
  VERY_QUICK: [0.5, 0.2] as [number, number],
  /** a flashing light's period without one on the chart */
  PERIOD_S: 5,
  /** at most this many flashes in a period, and sectors of one light */
  MAX_FLASHES: 6,
  MAX_SECTORS: 6,
} as const;

export type SiteKind = 'lighthouse' | 'post' | 'cardinal' | 'buoy';

/**
 * A buoy's float above the water, by its shape (metres): its radius at the waterline and at the top,
 * its height; a pillar's and a super-buoy's body on the float (radius at its foot and top, height)
 */
export const BUOY = {
  can: { R0: 0.75, R1: 0.75, H: 1.4 },
  barrel: { R0: 0.7, R1: 0.7, H: 0.8 },
  conical: { R0: 0.85, R1: 0.12, H: 2 },
  spherical: { R0: 0.9, R1: 0.9, H: 1.6 },
  pillar: { R0: 1.2, R1: 1.2, H: 0.6, BODY: [0.55, 0.35, 3] as [number, number, number] },
  spar: { R0: 0.2, R1: 0.15, H: 4 },
  'super-buoy': { R0: 2.5, R1: 2.5, H: 1.5, BODY: [0.6, 0.4, 2] as [number, number, number] },
  /** the float's part under the water, a topmark's size and its staff */
  SINK_M: 0.3,
  TOPMARK_M: 0.35,
  STAFF_M: 0.35,
  /** the chart's colours */
  RGB: {
    black: [30, 30, 32], yellow: [226, 188, 40], red: [190, 44, 40], green: [40, 150, 70], white: [232, 230, 222],
    orange: [226, 120, 36], blue: [40, 80, 170], grey: [130, 132, 134], brown: [110, 70, 40],
  } as Record<string, RGB>,
} as const;

export const BUOY_SHAPES = ['can', 'barrel', 'conical', 'spherical', 'pillar', 'spar', 'super-buoy'] as const;
export type BuoyShape = (typeof BUOY_SHAPES)[number];

export interface BuoyLook {
  shape: BuoyShape;
  /** top first */
  colours: string[];
  /** horizontal bands, or vertical stripes round it */
  vertical: boolean;
  topmark?: { shape: string; colour: string };
}

/** a cardinal buoy's colours (top first) and topmark by its quadrant */
const CARDINAL: Record<string, [string, string]> = {
  north: ['black;yellow', '2 cones up'],
  south: ['yellow;black', '2 cones down'],
  east: ['black;yellow;black', '2 cones base together'],
  west: ['yellow;black;yellow', '2 cones point together'],
};

/** a buoy's shape, colours and topmark as charted, its kind's where not */
export function buoyLook(tags: Record<string, string>): BuoyLook | undefined {
  const st = tags['seamark:type'] ?? '';
  if (!st.startsWith('buoy_')) return undefined;
  const p = `seamark:${st}:`;
  const category = tags[p + 'category'] ?? '';
  let shape = tags[p + 'shape'];
  let colour = tags[p + 'colour'];
  let pattern = tags[p + 'colour_pattern'];
  let topShape = tags['seamark:topmark:shape'];
  let topColour = tags['seamark:topmark:colour'];
  if (st === 'buoy_lateral') {
    const port = category.includes('port');
    shape ??= port ? 'can' : 'conical';
    colour ??= port ? 'red' : 'green';
  } else if (st === 'buoy_cardinal') {
    const c = CARDINAL[category];
    shape ??= 'pillar';
    colour ??= c?.[0] ?? 'black;yellow';
    pattern ??= 'horizontal';
    topShape ??= c?.[1];
    topColour ??= 'black';
  } else if (st === 'buoy_isolated_danger') {
    shape ??= 'pillar';
    colour ??= 'black;red;black';
    pattern ??= 'horizontal';
    topShape ??= '2 spheres';
    topColour ??= 'black';
  } else if (st === 'buoy_safe_water') {
    shape ??= 'spherical';
    colour ??= 'red;white';
    pattern ??= 'vertical';
  } else {
    shape ??= 'can';
    colour ??= 'yellow';
  }
  const known = (v: string): v is BuoyShape => (BUOY_SHAPES as readonly string[]).includes(v);
  const colours = colour.split(';').map((c) => c.trim()).filter((c) => c in BUOY.RGB);
  return {
    shape: known(shape) ? shape : 'pillar',
    colours: colours.length ? colours : ['yellow'],
    vertical: pattern === 'vertical',
    ...(topShape ? { topmark: { shape: topShape, colour: (topColour ?? colours[0] ?? 'black').split(';')[0].trim() } } : {}),
  };
}

/**
 * per light: x, y, z, colour (LIGHT.SEA_*), period s, flash count, then MAX_FLASHES × (start, end) s,
 * then its sector count and MAX_SECTORS × (start°, end°, colour), then its lantern type
 */
const SECTOR_AT = 6 + 2 * LIGHTHOUSE.MAX_FLASHES;
const LANTERN_AT = SECTOR_AT + 1 + 3 * LIGHTHOUSE.MAX_SECTORS;
export const FLASH_STRIDE = LANTERN_AT + 1;
const LANTERN = { NONE: 0, FIXED: 1, ROTATING: 2 } as const;
export const LANTERN_SURFACE_M = LIGHTHOUSE.LANTERN.R + 0.04;
const TURN = 2 * Math.PI;
/** Beam instances: x, y, z, direction x and z, LUT colour and distance fade. */
export const LIGHTHOUSE_BEAM_STRIDE = 7;
export const LIGHTHOUSE_BEAM_RANGE_M = 360;
const BEAM_FULL_M = 160;

export interface SeamarkLight {
  /** its LUT light colour (LIGHT.SEA_*) */
  colour: number;
  /** its height over the sea, metres, when charted */
  height?: number;
  period: number;
  /** when it is lit within its period, seconds from the period's start */
  on: [number, number][];
  /** Flashing optics can be shown as a rotating lens with a lobe for each flash. */
  rotating?: boolean;
  /**
   * a sectored light's sectors: its colour seen from bearings start…end (degrees true, clockwise,
   * from seaward towards the light, as the chart gives them); dark from any other
   */
  sectors?: { start: number; end: number; colour: number }[];
}

const num = (v: string | undefined): number | undefined => {
  const n = v === undefined ? NaN : parseFloat(v);
  return Number.isFinite(n) ? n : undefined;
};

/**
 * When a light is lit within its period: by its sequence (on times, darkness in brackets:
 * "0.3+(2.7)"), else by its character and group: F fixed; Fl n flashes (LFl long ones); Q, VQ
 * quick ones (a group of n, then dark to the period); Iso half lit; Oc lit but a second's darkness
 */
export function flashTimes(character: string | undefined, period: number | undefined, group: string | undefined, sequence: string | undefined): { period: number; on: [number, number][] } {
  const ch = (character ?? 'F').replace(/\s/g, '');
  if (sequence) {
    const on: [number, number][] = [];
    let t = 0;
    for (const part of sequence.split('+')) {
      const dark = /^\((.*)\)$/.exec(part.trim());
      const d = num(dark ? dark[1] : part);
      if (d === undefined) continue;
      if (!dark) on.push([t, t + d]);
      t += d;
    }
    if (on.length && t > 0) return { period: period ?? t, on: on.slice(0, LIGHTHOUSE.MAX_FLASHES) };
  }
  const n = Math.max(1, Math.min(LIGHTHOUSE.MAX_FLASHES, Math.round(num(group?.split(/[+(]/)[0]) ?? 1)));
  if (ch === 'F' || ch === '') return { period: 1, on: [[0, 1]] };
  if (/^V?Q/.test(ch) || /^I?V?Q/.test(ch)) {
    const [p, f] = ch.includes('VQ') ? LIGHTHOUSE.VERY_QUICK : LIGHTHOUSE.QUICK;
    // continuous quick: one flash per its period; grouped: n then dark to the charted period
    if (!period || n === 1 && !group) return { period: p, on: [[0, f]] };
    return { period, on: Array.from({ length: n }, (_, k): [number, number] => [k * p, k * p + f]) };
  }
  const P = period ?? LIGHTHOUSE.PERIOD_S;
  if (ch.startsWith('Iso')) return { period: P, on: [[0, P / 2]] };
  if (ch.startsWith('Oc')) return { period: P, on: [[0, Math.max(P - 1, P / 2)]] };
  const f = ch.startsWith('LFl') ? LIGHTHOUSE.LONG_S : LIGHTHOUSE.FLASH_S;
  const gap = Math.min(1, (P - n * f) / Math.max(1, n));
  return { period: P, on: Array.from({ length: n }, (_, k): [number, number] => [k * (f + gap), k * (f + gap) + f]) };
}

const colourOfName = (v: string | undefined): number => LIGHTHOUSE.COLOURS[(v ?? 'white').split(';')[0].trim()] ?? LIGHTHOUSE.COLOURS.white;

/**
 * A point's charted light, or none: its rhythm the first light's; a sectored one (seamark:light:N:*
 * with sector_start and sector_end) with its sectors, each its own colour
 */
export function seamarkLight(tags: Record<string, string>): SeamarkLight | undefined {
  const key = tags['seamark:light:colour'] !== undefined || tags['seamark:light:character'] !== undefined ? 'seamark:light:' : tags['seamark:light:1:colour'] !== undefined ? 'seamark:light:1:' : undefined;
  if (!key) return undefined;
  const colour = colourOfName(tags[key + 'colour']);
  const character = tags[key + 'character'];
  const { period, on } = flashTimes(character, num(tags[key + 'period']), tags[key + 'group'], tags[key + 'sequence']);
  const sectors: { start: number; end: number; colour: number }[] = [];
  for (let k = 1; k <= 9 && sectors.length < LIGHTHOUSE.MAX_SECTORS; k++) {
    const p = `seamark:light:${k}:`, start = num(tags[p + 'sector_start']), end = num(tags[p + 'sector_end']);
    if (start === undefined || end === undefined) continue;
    sectors.push({ start: ((start % 360) + 360) % 360, end: ((end % 360) + 360) % 360, colour: colourOfName(tags[p + 'colour']) });
  }
  return {
    colour, height: num(tags[key + 'height']), period, on,
    ...(sectors.length ? { sectors } : { rotating: /^(?:L?Fl|(?:I?V?)Q)/.test(character?.replace(/\s/g, '') ?? '') }),
  };
}

const DEFAULT_TOWER_LIGHT: SeamarkLight = {
  colour: LIGHT.SEA_WHITE, ...flashTimes('Fl', undefined, undefined, undefined), rotating: true,
};

/** whether bearing `b` lies in the sector clockwise from `start` to `end` (degrees) */
export function inSector(b: number, start: number, end: number): boolean {
  const x = ((b % 360) + 360) % 360;
  return start <= end ? x >= start && x < end : x >= start || x < end;
}

function isSite(tags: Record<string, string>): boolean {
  const st = tags['seamark:type'] ?? '';
  return tags.man_made === 'lighthouse' || tags.man_made === 'beacon' || st === 'light_major' || st === 'light_minor' || st.startsWith('beacon_') || st.startsWith('buoy_') || seamarkLight(tags) !== undefined;
}

function siteKind(tags: Record<string, string>): SiteKind {
  const st = tags['seamark:type'] ?? '';
  if (tags.man_made === 'lighthouse' || st === 'light_major') return 'lighthouse';
  if (st === 'beacon_cardinal') return 'cardinal';
  if (st.startsWith('buoy_')) return 'buoy';
  return 'post';
}

/** the light sites among `points`: the nodes within MERGE_M of each other as one, a lighthouse's kind first */
export function lightSites(points: ReadonlyArray<OsmPoint>): { at: LonLat; tags: Record<string, string> }[] {
  const sites: { at: LonLat; tags: Record<string, string> }[] = [];
  const near = (a: LonLat, b: LonLat) => {
    const k = 111320 * Math.cos((a[1] * Math.PI) / 180);
    return Math.hypot((a[0] - b[0]) * k, (a[1] - b[1]) * 111320) <= LIGHTHOUSE.MERGE_M;
  };
  // the lighthouses first, so a site's structure is theirs and its place the tower's
  const list = points.filter((p) => isSite(p.tags)).sort((a, b) => (siteKind(a.tags) === 'lighthouse' ? 0 : 1) - (siteKind(b.tags) === 'lighthouse' ? 0 : 1) || a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  for (const p of list) {
    // a buoy stands alone, and no light joins one
    const buoy = siteKind(p.tags) === 'buoy';
    const s = buoy ? undefined : sites.find((x) => siteKind(x.tags) !== 'buoy' && near(x.at, p.at));
    if (s) {
      // the light from whichever node charts it; the tower's own tags kept
      for (const [k, v] of Object.entries(p.tags)) if (s.tags[k] === undefined) s.tags[k] = v;
    } else {
      sites.push({ at: p.at, tags: { ...p.tags } });
    }
  }
  return sites;
}

export interface LighthouseData {
  /** pos + normal (stride 6) with face colours, as the building mesh */
  vertices: Float32Array;
  ramps: Uint32Array;
  /** the lights: FLASH_STRIDE floats each */
  flashes: Float32Array;
}

type V3 = [number, number, number];

/** the light sites among `points` standing in `tile` */
export function buildLighthouses(tile: Tile, points: ReadonlyArray<OsmPoint>, sampleHeight: HeightSampler): LighthouseData {
  const center = tileCenter(tile);
  const b = tileBounds(tile);
  const owns = ([lon, lat]: LonLat) => lon >= b.west && lon < b.east && lat > b.south && lat <= b.north;
  const verts: number[] = [];
  const ramps: number[] = [];
  const flashes: number[] = [];
  const tri = (a: V3, c: V3, d: V3, n: V3, ramp: number) => {
    for (const p of [a, c, d]) verts.push(p[0], p[1], p[2], n[0], n[1], n[2]);
    ramps.push(ramp, ramp, ramp);
  };
  /** a SIDES-sided frustum from y0 (radius r0) to y1 (r1), closed at both ends; a cone when r1 is 0 */
  const frustum = (x: number, z: number, y0: number, y1: number, r0: number, r1: number, paint: number | ((side: number) => number)) => {
    const S = LIGHTHOUSE.SIDES;
    const at = (k: number, y: number, r: number): V3 => [x + Math.cos((2 * Math.PI * k) / S) * r, y, z + Math.sin((2 * Math.PI * k) / S) * r];
    const slope = (r0 - r1) / Math.max(1e-6, y1 - y0);
    for (let k = 0; k < S; k++) {
      const ramp = typeof paint === 'number' ? paint : paint(k);
      const m = (2 * Math.PI * (k + 0.5)) / S;
      const n: V3 = [Math.cos(m), slope, Math.sin(m)];
      const l = Math.hypot(n[0], n[1], n[2]);
      const nn: V3 = [n[0] / l, n[1] / l, n[2] / l];
      // counter-clockwise from outside: round the axis the other way from x towards z
      const a0 = at(k, y0, r0), a1 = at(k + 1, y0, r0), b0 = at(k, y1, r1), b1 = at(k + 1, y1, r1);
      tri(a0, b0, a1, nn, ramp);
      if (r1 > 0) tri(a1, b0, b1, nn, ramp);
      if (r1 > 0) tri([x, y1, z], b1, b0, [0, 1, 0], ramp);
      tri([x, y0, z], a0, a1, [0, -1, 0], ramp);
    }
  };

  /** a buoy floating at g in its look; the height its light stands at */
  const buoy = (x: number, z: number, g: number, look: BuoyLook): number => {
    const B = BUOY;
    const paints = look.colours.map((c) => colourOf(B.RGB[c]));
    /** a frustum in the buoy's colours: bands top first between `top` and `foot`, or stripes round it */
    const painted = (y0: number, y1: number, r0: number, r1: number, top: number, foot: number) => {
      if (look.vertical || paints.length === 1) {
        frustum(x, z, y0, y1, r0, r1, (k) => paints[k % paints.length]);
        return;
      }
      const n = paints.length;
      for (let i = 0; i < n; i++) {
        const b1 = top - ((top - foot) * i) / n, b0 = top - ((top - foot) * (i + 1)) / n;
        const lo = Math.max(y0, b0), hi = Math.min(y1, b1);
        if (hi <= lo) continue;
        const r = (y: number) => r0 + ((r1 - r0) * (y - y0)) / Math.max(1e-6, y1 - y0);
        frustum(x, z, lo, hi, r(lo), r(hi), paints[i]);
      }
    };
    const s = B[look.shape];
    const y0 = g - B.SINK_M;
    let top: number;
    if (look.shape === 'spherical') {
      // three bands of a ball
      const R = s.R0, c = g + s.H / 2 - B.SINK_M;
      painted(y0, c - R * 0.4, R * 0.75, R, c + R, y0);
      painted(c - R * 0.4, c + R * 0.4, R, R, c + R, y0);
      painted(c + R * 0.4, c + R, R, R * 0.45, c + R, y0);
      top = c + R;
    } else if ('BODY' in s) {
      // the float in the bottom colour, the body in the bands
      const [br0, br1, bh] = s.BODY;
      frustum(x, z, y0, g + s.H, s.R0, s.R1, paints[paints.length - 1]);
      painted(g + s.H, g + s.H + bh, br0, br1, g + s.H + bh, g + s.H);
      top = g + s.H + bh;
    } else {
      painted(y0, g + s.H, s.R0, s.R1, g + s.H, y0);
      top = g + s.H;
    }
    const tm = look.topmark;
    if (tm) {
      const T = B.TOPMARK_M, ramp = colourOf(B.RGB[tm.colour] ?? B.RGB.black);
      frustum(x, z, top, top + B.STAFF_M, 0.05, 0.05, ramp);
      const t = top + B.STAFF_M;
      const up = (y: number) => frustum(x, z, y, y + T * 1.6, T, 0, ramp);
      const down = (y: number) => frustum(x, z, y, y + T * 1.6, 0, T, ramp);
      const ball = (y: number) => { frustum(x, z, y, y + T, T * 0.5, T, ramp); frustum(x, z, y + T, y + 2 * T, T, T * 0.5, ramp); };
      const sh = tm.shape;
      if (sh === '2 cones up') { up(t); up(t + T * 2); top = t + T * 3.6; }
      else if (sh === '2 cones down') { down(t); down(t + T * 2); top = t + T * 3.6; }
      else if (sh === '2 cones base together') { down(t); up(t + T * 1.6); top = t + T * 3.2; }
      else if (sh === '2 cones point together') { up(t); down(t + T * 1.6); top = t + T * 3.2; }
      else if (sh === '2 spheres') { ball(t); ball(t + 2.4 * T); top = t + 4.4 * T; }
      else if (sh === 'sphere') { ball(t); top = t + 2 * T; }
      else if (sh === 'cylinder' || sh === 'can') { frustum(x, z, t, t + T * 2, T * 0.8, T * 0.8, ramp); top = t + T * 2; }
      else if (sh === 'cone, point up' || sh === 'cone' || sh === 'cone, point down') { (sh === 'cone, point down' ? down : up)(t); top = t + T * 1.6; }
      else if (sh === 'x-shape' || sh === 'cross') {
        const c = t + T * 1.2;
        if (sh === 'cross') {
          pushPrism(verts, ramps, ramp, [x - T, c, z], [x + T, c, z], 0.12);
          pushPrism(verts, ramps, ramp, [x, c - T, z], [x, c + T, z], 0.12);
        } else {
          pushPrism(verts, ramps, ramp, [x - T, c - T, z], [x + T, c + T, z], 0.12);
          pushPrism(verts, ramps, ramp, [x - T, c + T, z], [x + T, c - T, z], 0.12);
        }
        top = c + T;
      }
    }
    return top + 0.3;
  };

  for (const site of lightSites(points)) {
    if (!owns(site.at)) continue;
    const [e, nn] = latLonToEnu(center, site.at[1], site.at[0], 0);
    const x = e, z = -nn;
    const g = Math.max(0, sampleHeight(site.at[0], site.at[1]));
    const kind = siteKind(site.tags);
    const light = seamarkLight(site.tags) ?? (kind === 'lighthouse' ? DEFAULT_TOWER_LIGHT : undefined);
    const tagged = parseLength(site.tags.height) ?? num(site.tags['seamark:beacon_cardinal:height']);
    const L = LIGHTHOUSE;
    // the tower up to the charted light where that stands over the ground, else its own height
    const top = kind === 'lighthouse' ? L.GALLERY.H + L.LANTERN.H / 2 : 0.6;
    let H = tagged ?? L.TOWER_M[kind];
    if (light?.height !== undefined && tagged === undefined && light.height - g - top > L.MIN_M) H = Math.min(L.MAX_M, light.height - g - top);
    H = Math.max(L.MIN_M, Math.min(L.MAX_M, H));
    const white = colourOf(L.WHITE), red = colourOf(L.RED);
    let lightY: number;
    if (kind === 'lighthouse') {
      // a white tower, a red band under its gallery, the lantern's dark glass, a red roof
      frustum(x, z, g - 1, g + H * 0.85, L.FOOT_R, L.TOP_R + (L.FOOT_R - L.TOP_R) * 0.15, white);
      frustum(x, z, g + H * 0.85, g + H, L.TOP_R + (L.FOOT_R - L.TOP_R) * 0.15, L.TOP_R, red);
      frustum(x, z, g + H, g + H + L.GALLERY.H, L.GALLERY.R, L.GALLERY.R, white);
      frustum(x, z, g + H + L.GALLERY.H, g + H + L.GALLERY.H + L.LANTERN.H, L.LANTERN.R, L.LANTERN.R, colourOf(L.GLASS));
      frustum(x, z, g + H + L.GALLERY.H + L.LANTERN.H, g + H + L.GALLERY.H + L.LANTERN.H + L.ROOF.H, L.ROOF.R, 0, red);
      lightY = g + H + L.GALLERY.H + L.LANTERN.H / 2;
    } else if (kind === 'cardinal') {
      // a pole in its bands (seamark:beacon_cardinal:colour, top first), a cone on it
      const bands = (site.tags['seamark:beacon_cardinal:colour'] ?? 'black;yellow').split(';').map((c) => c.trim());
      const rgb = (c: string): RGB => (c === 'black' ? [30, 30, 32] : c === 'yellow' ? [226, 188, 40] : c === 'red' ? L.RED : c === 'green' ? [40, 150, 70] : L.WHITE);
      bands.forEach((c, i) => {
        const y1 = g + H * (1 - i / bands.length), y0 = i === bands.length - 1 ? g - 1 : g + H * (1 - (i + 1) / bands.length);
        frustum(x, z, y0, y1, L.POLE_R, L.POLE_R, colourOf(rgb(c)));
      });
      frustum(x, z, g + H, g + H + 0.8, 0.5, 0, colourOf([30, 30, 32]));
      lightY = g + H + 1;
    } else if (kind === 'buoy') {
      lightY = buoy(x, z, g, buoyLook(site.tags)!);
    } else {
      // a post in its light's colour (a white one for a white or yellow light), its lamp on top
      const c = light?.colour === L.COLOURS.red ? red : light?.colour === L.COLOURS.green ? colourOf([40, 150, 70]) : white;
      frustum(x, z, g - 1, g + H, L.POST_R * 1.3, L.POST_R, c);
      lightY = g + H + 0.4;
    }
    if (!light) continue;
    const row = new Array<number>(FLASH_STRIDE).fill(0);
    row[0] = x; row[1] = lightY; row[2] = z;
    row[3] = light.colour;
    row[4] = light.period;
    row[5] = light.on.length;
    light.on.forEach(([s, t], k) => { row[6 + 2 * k] = s; row[7 + 2 * k] = t; });
    row[SECTOR_AT] = light.sectors?.length ?? 0;
    light.sectors?.forEach((s, k) => { row[SECTOR_AT + 1 + 3 * k] = s.start; row[SECTOR_AT + 2 + 3 * k] = s.end; row[SECTOR_AT + 3 + 3 * k] = s.colour; });
    row[LANTERN_AT] = kind === 'lighthouse' ? (light.rotating ? LANTERN.ROTATING : LANTERN.FIXED) : LANTERN.NONE;
    flashes.push(...row);
  }
  return { vertices: new Float32Array(verts), ramps: new Uint32Array(ramps), flashes: new Float32Array(flashes) };
}

/**
 * The lights of `flashes` lit at `seconds` as seen from `eye` (x, z in the tile's frame: x east,
 * z south): x, y, z, colour each (the points drawLights draws). A sectored light in the colour of
 * the sector the eye's bearing to it falls in, unseen from outside them; without `eye`, its first.
 * For a rotating lantern, the flash windows describe the view from the east. Other bearings shift
 * those same windows with the sweep so the far point lights up when the near beam faces the eye.
 */
export function litFlashes(flashes: Float32Array, seconds: number, out: Float32Array, eye?: [number, number]): number {
  let n = 0;
  for (let i = 0; i + FLASH_STRIDE <= flashes.length; i += FLASH_STRIDE) {
    const x = flashes[i], y = flashes[i + 1], z = flashes[i + 2], lantern = flashes[i + LANTERN_AT];
    const azimuth = eye && lantern ? Math.atan2(eye[1] - z, eye[0] - x) : 0;
    const period = flashes[i + 4] || 1;
    const phase = seconds - (lantern === LANTERN.ROTATING ? azimuth * period / TURN : 0);
    const t = ((phase % period) + period) % period;
    let lit = false;
    for (let k = 0; k < flashes[i + 5]; k++) if (t >= flashes[i + 6 + 2 * k] && t < flashes[i + 7 + 2 * k]) lit = true;
    if (!lit) continue;
    let colour = flashes[i + 3];
    const sectors = flashes[i + SECTOR_AT];
    if (sectors > 0 && eye) {
      // the bearing from the eye to the light, degrees true (north is −z)
      const b = (Math.atan2(flashes[i] - eye[0], -(flashes[i + 2] - eye[1])) * 180) / Math.PI;
      let found = -1;
      for (let k = 0; k < sectors && found < 0; k++) {
        const at = i + SECTOR_AT + 1 + 3 * k;
        if (inSector(b, flashes[at], flashes[at + 1])) found = flashes[at + 2];
      }
      if (found < 0) continue;
      colour = found;
    } else if (sectors > 0) {
      colour = flashes[i + SECTOR_AT + 3];
    }
    // Place the point outside the opaque glass. The roof and surrounding terrain still occlude it.
    const surface = eye && lantern ? LANTERN_SURFACE_M : 0;
    out[n * 4] = x + surface * Math.cos(azimuth);
    out[n * 4 + 1] = y;
    out[n * 4 + 2] = z + surface * Math.sin(azimuth);
    out[n * 4 + 3] = colour;
    n++;
  }
  return n;
}

/** One sweeping beam per charted flash, all completing a turn in the charted period. */
export function lighthouseBeams(flashes: Float32Array, seconds: number, eye: V3, out: Float32Array): number {
  let n = 0;
  for (let i = 0; i + FLASH_STRIDE <= flashes.length; i += FLASH_STRIDE) {
    if (flashes[i + LANTERN_AT] !== LANTERN.ROTATING) continue;
    const x = flashes[i], y = flashes[i + 1], z = flashes[i + 2];
    const d = Math.hypot(x - eye[0], y - eye[1], z - eye[2]);
    if (d >= LIGHTHOUSE_BEAM_RANGE_M) continue;
    const fade = Math.min(1, (LIGHTHOUSE_BEAM_RANGE_M - d) / (LIGHTHOUSE_BEAM_RANGE_M - BEAM_FULL_M));
    const period = flashes[i + 4] || 1, t = ((seconds % period) + period) % period;
    for (let k = 0; k < flashes[i + 5]; k++) {
      const middle = (flashes[i + 6 + 2 * k] + flashes[i + 7 + 2 * k]) * 0.5;
      const angle = (t - middle) * TURN / period;
      const dx = Math.cos(angle), dz = Math.sin(angle);
      const at = n++ * LIGHTHOUSE_BEAM_STRIDE;
      out[at] = x + dx * LANTERN_SURFACE_M;
      out[at + 1] = y;
      out[at + 2] = z + dz * LANTERN_SURFACE_M;
      out[at + 3] = dx;
      out[at + 4] = dz;
      out[at + 5] = flashes[i + 3];
      out[at + 6] = fade;
    }
  }
  return n;
}
