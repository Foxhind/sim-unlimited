export const MAN_MADE_STRUCTURES = ['storage_tank', 'silo', 'tower', 'water_tower', 'chimney', 'obelisk'] as const;
export const MAN_MADE_POINTS = [...MAN_MADE_STRUCTURES, 'utility_pole', 'flagpole'] as const;
export const MAN_MADE_AREAS = [...MAN_MADE_STRUCTURES, 'clearcut', 'bridge', 'spoil_heap', 'tailings_pond'] as const;
export type ManMadeStructure = typeof MAN_MADE_POINTS[number];

const pointKinds: ReadonlySet<string> = new Set(MAN_MADE_POINTS);
export const manMadeAreaKinds: ReadonlySet<string> = new Set(MAN_MADE_AREAS);
export const manMadeKind = (value: string): ManMadeStructure | undefined => pointKinds.has(value) ? value as ManMadeStructure : undefined;

export function isSurfacePipeline(tags: Record<string, string>): boolean {
  return tags.man_made === 'pipeline' && (tags.location === 'overground' || tags.location === 'overhead' || tags.location === 'surface') &&
    !(Number(tags.layer) < 0) && (!tags.tunnel || tags.tunnel === 'no');
}

export const DISH_SELECTORS = [
  '["tower:construction"="dish"]',
  '["man_made"="telescope"]["telescope:type"="radio"]',
  '["man_made"="telescope"]["telescope:construction"="dish"]',
] as const;

export function isDishAntenna(tags: Record<string, string>): boolean {
  if (tags['tower:construction'] === 'dish') return true;
  if (tags.man_made !== 'telescope') return false;
  const construction = tags['telescope:construction'];
  return construction === 'dish' || (tags['telescope:type'] === 'radio' && !construction);
}
