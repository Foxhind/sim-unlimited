import { AREA_KINDS, LIVE_AREA_BELT_FLAG, LIVE_AREA_COLOUR_FLAG, LIVE_AREA_KIND_MASK, LIVE_AREA_KIND_SHIFT } from '../world/area-styles';
import { BLEND_MODES, SNOW_FLAG, type BlendMode } from './palette';

const mode = (name: BlendMode): number => BLEND_MODES.indexOf(name);

// Mirrors palette.ts blend on normalized RGB, including its final rounding before lighting.
export const LIVE_AREA_COLOUR_GLSL = `
#ifdef LIVE_AREA_COLOURS
uniform vec4 uAreaFilters[${AREA_KINDS.length}]; // RGB and strength
uniform int uAreaModes[${AREA_KINDS.length}];

float areaLum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
float areaMin(vec3 c) { return min(min(c.r, c.g), c.b); }
float areaMax(vec3 c) { return max(max(c.r, c.g), c.b); }
float areaSat(vec3 c) { return areaMax(c) - areaMin(c); }
vec3 areaSetSat(vec3 c, float s) {
  float range = areaSat(c);
  return range > 0.0 ? (c - areaMin(c)) * s / range : vec3(0.0);
}
vec3 areaSetLum(vec3 c, float l) {
  c += l - areaLum(c);
  float lo = areaMin(c), hi = areaMax(c);
  if (lo < 0.0) c = l + (c - l) * l / (l - lo);
  if (hi > 1.0) c = l + (c - l) * (1.0 - l) / (hi - l);
  return c;
}
vec3 areaScreen(vec3 b, vec3 s) { return b + s - b * s; }
vec3 areaHardLight(vec3 b, vec3 s) { return mix(2.0 * b * s, areaScreen(b, 2.0 * s - 1.0), step(0.5, s)); }
float areaDodge(float b, float s) { return b == 0.0 ? 0.0 : s == 1.0 ? 1.0 : min(1.0, b / (1.0 - s)); }
float areaBurn(float b, float s) { return b == 1.0 ? 1.0 : s == 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s); }

vec3 areaBlend(vec3 b, vec3 s, int mode) {
  switch (mode) {
    case ${mode('multiply')}: return b * s;
    case ${mode('screen')}: return areaScreen(b, s);
    case ${mode('overlay')}: return areaHardLight(s, b);
    case ${mode('soft-light')}: {
      vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(0.25, b));
      return b + (2.0 * s - 1.0) * mix(b * (1.0 - b), d - b, step(0.5, s));
    }
    case ${mode('hard-light')}: return areaHardLight(b, s);
    case ${mode('darken')}: return min(b, s);
    case ${mode('lighten')}: return max(b, s);
    case ${mode('color-dodge')}: return vec3(areaDodge(b.r, s.r), areaDodge(b.g, s.g), areaDodge(b.b, s.b));
    case ${mode('color-burn')}: return vec3(areaBurn(b.r, s.r), areaBurn(b.g, s.g), areaBurn(b.b, s.b));
    case ${mode('difference')}: return abs(b - s);
    case ${mode('exclusion')}: return b + s - 2.0 * b * s;
    case ${mode('hue')}: return areaSetLum(areaSetSat(s, areaSat(b)), areaLum(b));
    case ${mode('saturation')}: return areaSetLum(areaSetSat(b, areaSat(s)), areaLum(b));
    case ${mode('color')}: return areaSetLum(s, areaLum(b));
    case ${mode('luminosity')}: return areaSetLum(b, areaLum(s));
    default: return s;
  }
}

uint liveAreaRamp(uint ramp) {
  if ((ramp & ${LIVE_AREA_COLOUR_FLAG}u) == 0u) return ramp;
  uint kind = (ramp >> ${LIVE_AREA_KIND_SHIFT}u) & ${LIVE_AREA_KIND_MASK}u;
  vec4 settings = uAreaFilters[kind];
  float strength = (ramp & ${LIVE_AREA_BELT_FLAG}u) != 0u ? 0.5 * settings.a : settings.a;
  vec3 base = rgbOf(ramp);
  vec3 blended = areaBlend(base, settings.rgb, uAreaModes[kind]);
  uvec3 rgb = uvec3(floor(255.0 * clamp(base + (blended - base) * strength, 0.0, 1.0) + 0.5));
  return ${SNOW_FLAG}u | (rgb.r << 16u) | (rgb.g << 8u) | rgb.b;
}
#endif
`;
