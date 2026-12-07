import { parseLength } from './osm-length';

const DEFAULT_HUB_M = 80;
const DEFAULT_RADIUS_M = 45;
const DEFAULT_TIP_HEIGHT_M = DEFAULT_HUB_M + DEFAULT_RADIUS_M;
export const TURBINE_PART = { TOWER: 2, NACELLE: 3, ROTOR: 4 } as const;
/** Tower proportions in hub heights. Bury the foot to keep the tower planted on slopes. */
export const TURBINE_TOWER = { FOOT_DEPTH: 0.06, FOOT_RADIUS: 0.032, TOP_RADIUS: 0.018, SIDES: 8 } as const;
/** The nacelle, spinner and blade sections are measured in rotor radii from the hub. */
export const TURBINE_NACELLE = { X_MIN: -0.13, X_MAX: 0.1, Y_MIN: -0.037, Y_MAX: 0.045, HALF_WIDTH: 0.04 } as const;
export const TURBINE_HUB = { BACK: 0.09, FRONT: 0.17, BACK_HALF: 0.035, FRONT_HALF: 0.018 } as const;
export const TURBINE_BLADE_X = 0.125;
export const TURBINE_BLADE_STEP = 2 * Math.PI / 3;
export const TURBINE_BLADE_SECTIONS = [
  { span: 0.026, sweep: 0, chord: 0.045, depth: 0.026 },
  { span: 0.24, sweep: 0.002, chord: 0.085, depth: 0.021 },
  { span: 0.72, sweep: 0.017, chord: 0.05, depth: 0.009 },
  { span: 0.999, sweep: 0.029, chord: 0.012, depth: 0.003 },
] as const;

export function isWindTurbine(tags: Record<string, string>): boolean {
  return tags.power === 'generator' && tags['generator:source'] === 'wind' &&
    tags['generator:type'] !== 'vertical_axis';
}

export function turbineDimensions(tags: Record<string, string>): { hub: number; radius: number } {
  const actual = (key: string): number | undefined => {
    const value = parseLength(tags[key]);
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const hub = actual('height:hub');
  const tip = actual('height');
  const diameter = actual('rotor:diameter');
  const radius = diameter !== undefined ? diameter / 2
    : tip !== undefined && hub !== undefined && tip > hub ? tip - hub
    : (tip !== undefined && hub === undefined ? tip / DEFAULT_TIP_HEIGHT_M : (hub ?? DEFAULT_HUB_M) / DEFAULT_HUB_M) * DEFAULT_RADIUS_M;
  const height = hub ?? (tip !== undefined && tip > radius ? tip - radius : DEFAULT_HUB_M);
  return { hub: height, radius: Math.min(radius, height * 0.98) };
}

/** Rotor speed in radians per physics second. */
export function turbineSpin(windMs: number): number {
  if (windMs < 3 || windMs >= 25) return 0;
  return (6 + 10 * Math.min(1, (windMs - 3) / 9)) * Math.PI / 30;
}
