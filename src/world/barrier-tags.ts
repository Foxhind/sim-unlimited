export const POINT_BARRIERS = [
  'bollard', 'lift_gate', 'swing_gate', 'block', 'cycle_barrier', 'cattle_grid', 'stile', 'kissing_gate', 'chain', 'log', 'jersey_barrier',
] as const;
export type PointBarrier = typeof POINT_BARRIERS[number];
const POINT_VALUES: ReadonlySet<string> = new Set(POINT_BARRIERS);

export function isPointBarrier(value: string): value is PointBarrier {
  return POINT_VALUES.has(value);
}

export const WAY_BARRIERS = [...POINT_BARRIERS, 'guard_rail'] as const;
export const WAY_BARRIER_VALUES: ReadonlySet<string> = new Set(WAY_BARRIERS);

export function isEnclosurePoint(tags: Record<string, string>): boolean {
  return (isPointBarrier(tags.barrier) || tags.barrier === 'gate' || tags.barrier === 'entrance') && isSurfaceBarrier(tags);
}

export function isSurfaceBarrier(tags: Record<string, string>): boolean {
  return tags.location !== 'underground' && (!tags.tunnel || tags.tunnel === 'no');
}
