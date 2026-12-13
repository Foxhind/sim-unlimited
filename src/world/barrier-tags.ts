export const POINT_BARRIERS = [
  'bollard', 'lift_gate', 'swing_gate', 'block', 'cycle_barrier', 'cattle_grid', 'stile', 'kissing_gate', 'wicket_gate', 'chain', 'log', 'jersey_barrier',
] as const;
export type PointBarrier = typeof POINT_BARRIERS[number];
const POINT_VALUES: ReadonlySet<string> = new Set(POINT_BARRIERS);

export function isPointBarrier(value: string): value is PointBarrier {
  return POINT_VALUES.has(value);
}

export const WAY_BARRIERS = [...POINT_BARRIERS, 'guard_rail'] as const;
export const WAY_BARRIER_VALUES: ReadonlySet<string> = new Set(WAY_BARRIERS);

const WALL_BARRIERS = ['wall', 'retaining_wall', 'city_wall', 'fence', 'gate', 'hedge'] as const;
export type WallBarrier = typeof WALL_BARRIERS[number];
const WALL_VALUES: ReadonlySet<string> = new Set(WALL_BARRIERS);

export function isWallBarrier(value: string): value is WallBarrier {
  return WALL_VALUES.has(value);
}

export function isBarrierEntrance(tags: Record<string, string>): boolean {
  return tags.barrier === 'entrance' && isSurfaceBarrier(tags);
}

export function isEnclosurePoint(tags: Record<string, string>): boolean {
  return (isPointBarrier(tags.barrier) || tags.barrier === 'gate' || tags.barrier === 'entrance') && isSurfaceBarrier(tags);
}

export function isTollBooth(tags: Record<string, string>): boolean {
  return tags.barrier === 'toll_booth' || tags.highway === 'toll_booth';
}

export function isSurfaceBarrier(tags: Record<string, string>): boolean {
  return tags.location !== 'underground' && (!tags.tunnel || tags.tunnel === 'no');
}
