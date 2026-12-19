import { LIGHT, RAMP, rampIndex } from '../engine/palette';

export const AIRFIELD_LIGHT_DETAIL_M = 50;
export const AIRFIELD_LIGHT_EDGE = rampIndex(RAMP.EMISSIVE, 13);
export const AIRFIELD_LIGHT_CENTER = rampIndex(RAMP.EMISSIVE, 10);
export const AIRFIELD_LIGHT_THRESHOLD = rampIndex(RAMP.HUD_GREEN, 13);
export const AIRFIELD_LIGHT_TAXI = LIGHT.TAXI_BLUE;
/** The fractional bit selects the inset fitting. The shader uses the integer part for the blue colour. */
export const AIRFIELD_LIGHT_TAXI_INSET = AIRFIELD_LIGHT_TAXI + 0.5;
export const AIRFIELD_LIGHT_HEIGHT_M = 0.5;
export const AIRFIELD_LIGHT_INSET_SCALE = 0.12;
export const AIRFIELD_LIGHT_RADIUS_M = 0.15;
export const AIRFIELD_LIGHT_TOP_M = 0.08;
/** Offset from the mapped pavement edge to the centre of a raised fixture, metres. */
export const AIRFIELD_EDGE_SETBACK_M = 0.65;

/** Foot, stem and lens, relative to the lens centre. Inset lights use the flattened profile. */
export const AIRFIELD_LIGHT_GEOMETRY = (() => {
  const profile = [
    [AIRFIELD_LIGHT_RADIUS_M, -AIRFIELD_LIGHT_HEIGHT_M],
    [AIRFIELD_LIGHT_RADIUS_M, -0.44],
    [0.055, -0.41],
    [0.055, -0.09],
    [0.13, -0.07],
    [0.11, AIRFIELD_LIGHT_TOP_M],
  ];
  const sides = 6, vertices: number[] = [];
  const vertex = ([radius, height]: number[], side: number, shade: number): number[] => {
    const angle = ((side % sides) / sides) * 2 * Math.PI;
    return [radius * Math.cos(angle), height, radius * Math.sin(angle), shade];
  };
  for (let side = 0; side < sides; side++) {
    const light = Math.cos(((side + 0.5) / sides) * 2 * Math.PI);
    for (let i = 0; i < profile.length - 1; i++) {
      // Negative shades indicate the housing. Positive shades modulate the coloured lens.
      const shade = i === profile.length - 2 ? 0.8 + light * 0.15 : -(0.65 + light * 0.25);
      const a = vertex(profile[i], side, shade), b = vertex(profile[i + 1], side, shade);
      const c = vertex(profile[i], side + 1, shade), d = vertex(profile[i + 1], side + 1, shade);
      vertices.push(...a, ...b, ...c, ...c, ...b, ...d);
    }
    const top = profile[profile.length - 1];
    vertices.push(0, AIRFIELD_LIGHT_TOP_M, 0, 1, ...vertex(top, side + 1, 1), ...vertex(top, side, 1));
  }
  return new Float32Array(vertices);
})();
