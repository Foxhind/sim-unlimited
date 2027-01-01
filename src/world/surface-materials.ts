import { GROUND_SURFACE_NAMES, GROUND_SURFACE_START, HARD_SURFACE_FLAGS, LAID_SURFACES, MAT, MATERIAL_FLAG, PAVED_GROUND_SURFACES, PAVED_PARKING_FLAG, PAVING_DIRECTION_SHIFT, PAVING_DIRECTION_STEPS, PAVING_STONES_ID, PAYLOAD_MASK, RAMP, SNOW_FLAG, material, snowy, withoutPavingDirection } from '../engine/palette';
import { ringFrame } from './ring-frame';
import type { P2 } from './ribbon-shapes';

const ALIASES = { paved: 'asphalt', unpaved: 'gravel', ground: 'earth', dirt: 'earth' } as const;
export const SURFACE_PATTERN = `^(${[...GROUND_SURFACE_NAMES, ...Object.keys(ALIASES)].join('|')})$`;

export function surfaceMaterial(surface: string | undefined, collectsSnow = true): number | undefined {
  if (!surface) return undefined;
  const name = Object.hasOwn(ALIASES, surface) ? ALIASES[surface as keyof typeof ALIASES] : surface;
  const id = GROUND_SURFACE_NAMES.indexOf(name as typeof GROUND_SURFACE_NAMES[number]);
  if (id < 0) return undefined;
  const ramp = material(GROUND_SURFACE_START + id);
  return collectsSnow ? snowy(ramp) : ramp;
}

function surfaceKey(ramp: number): number {
  return withoutPavingDirection(ramp) & (MATERIAL_FLAG | (PAYLOAD_MASK & ~PAVED_PARKING_FLAG));
}

/** Kept in sync with groundIsNatural in the fragment shader. */
export const NATURAL_SURFACE_MATERIAL_IDS = [MAT.GRASS, MAT.FOREST, MAT.SAND, MAT.ROCK, MAT.SNOW, MAT.FIELD, MAT.GLACIER, MAT.PISTE,
  ...(['earth', 'gravel', 'fine_gravel', 'pebblestone', 'compacted', 'grass', 'sand'] as const).map(name => GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf(name)),
];
const naturalSurfaces = new Set(NATURAL_SURFACE_MATERIAL_IDS);

export function isNaturalSurface(ramp: number): boolean {
  if (!(ramp & MATERIAL_FLAG)) return !!(ramp & SNOW_FLAG);
  const id = surfaceKey(ramp) & PAYLOAD_MASK;
  return naturalSurfaces.has(id) || (id >= MAT.TULIP_RED && id <= MAT.TULIP_VIOLET);
}

export const HARD_SURFACE_MATERIAL_IDS = [MAT.ASPHALT, MAT.CONCRETE, MAT.AIRFIELD_ASPHALT, MAT.AIRFIELD_CONCRETE,
  ...([...PAVED_GROUND_SURFACES, 'grass_paver', 'wood', 'metal'] as const).map(name => GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf(name)),
];
const hardSurfaces = new Set(HARD_SURFACE_MATERIAL_IDS.map(material));

export function isHardSurface(ramp: number): boolean {
  return (ramp & HARD_SURFACE_FLAGS) === HARD_SURFACE_FLAGS ||
    ((ramp & MATERIAL_FLAG) !== 0 && hardSurfaces.has(surfaceKey(ramp)));
}

export function markHardSurface(ramp: number): number {
  return (ramp | HARD_SURFACE_FLAGS) >>> 0;
}

const laidSurfaces = new Set(LAID_SURFACES.map(([name]) => surfaceMaterial(name, false)!));

export function isLaidSurface(ramp: number): boolean {
  return laidSurfaces.has(surfaceKey(ramp));
}

/** Only paving stones get additional grout at patch boundaries. */
export function isPaving(ramp: number): boolean {
  return surfaceKey(ramp) === material(PAVING_STONES_ID);
}

/** A patch of laid surface, with its travel direction modulo a half turn. */
export interface PavingSegment { direction: number }

export function pavingSegment(a: P2, b: P2): PavingSegment {
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) / Math.PI;
  const bins = PAVING_DIRECTION_STEPS - 1;
  return { direction: 1 + ((Math.round(angle * bins) % bins) + bins) % bins };
}

/** One tile grid for the whole floor, parallel to the longest outer wall in tile metres. */
export function poolRamp(outer: P2[]): number {
  const { u } = ringFrame(outer);
  return RAMP.POOL | (pavingSegment([0, 0], u).direction << PAVING_DIRECTION_SHIFT);
}

export function pavingSegments(points: P2[], original: ReadonlySet<P2>): PavingSegment[] {
  let segment: PavingSegment | undefined;
  return points.slice(1).map((b, i) => {
    const a = points[i];
    // Paint can insert extra vertices along the same stretch.
    if (!segment || original.has(a)) segment = pavingSegment(a, b);
    return segment;
  });
}

export function pavingRamp(ramp: number, segment: PavingSegment | undefined): number {
  return segment && isLaidSurface(ramp) ? (withoutPavingDirection(ramp) | (segment.direction << PAVING_DIRECTION_SHIFT)) >>> 0 : ramp;
}

/** Standalone ribbons and bridge decks share one material per centre-line segment. */
export function pavingRamps(ramp: number, points: P2[]): number[] | undefined {
  if (!isLaidSurface(ramp)) return;
  return points.slice(1).map((b, i) => pavingRamp(ramp, pavingSegment(points[i], b)));
}
