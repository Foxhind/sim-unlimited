import { GROUND_SURFACE_NAMES, GROUND_SURFACE_START, material, snowy } from '../engine/palette';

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
