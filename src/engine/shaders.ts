import { BANK_MATERIAL, BANK_SAND, BANK_WIDTH_SHIFT, LAND_DISTANCE_EXTRA, WATER_DISTANCE_ATTR } from '../world/water-vertices';
/**
 * Logarithmic depth for every world pass (terrain, OSM drape, aircraft, trees, lights).
 * A standard 24-bit depth buffer with near 0.5 m resolves only ~0.5 m at 2 km and ~3 m at 5 km,
 * so overlays draped 0.3-1.4 m above the terrain z-fought with it beyond a couple of km.
 * log2(1 + w) / log2(1 + far) keeps the relative resolution ~1e-6 (centimetres at 10 km).
 * Must match the far plane of the projection (main.ts / camera.ts).
 */
import { DIFFUSE_KNEE, DIFFUSE_ROLLOFF, APRON_ROAD_PAINT, CROSSWALK, ROAD_PAINT, ZEBRA_WHITE, ZEBRA_YELLOW, GROUND_SURFACE_NAMES, GROUND_SURFACE_START, HARD_SURFACE_FLAGS, ICE_ROAD_LINE_INDEX, ICE_ROAD_RAMP, LAID_SURFACES, PAVED_GROUND_SURFACES, PAVED_PARKING_FLAG, PAVING_DIRECTION_MASK, PAVING_DIRECTION_SHIFT, PAVING_DIRECTION_STEPS, PAVING_JOINT, PAVING_STONES_ID } from './palette';
import { LANE_ARROW, TURN } from '../world/road-signs';
import { BUILDING_LOD } from '../world/building-silhouettes';
import { SUPER_DETAIL_RADIUS_M } from '../world/detail';
import { CHRISTMAS_TREE, LAMP_SHAPE, TREE_THIN } from '../world/props-mesher';
import { AIRFIELD_LIGHT_CENTER, AIRFIELD_LIGHT_DETAIL_M, AIRFIELD_LIGHT_INSET_SCALE, AIRFIELD_LIGHT_TAXI_INSET, AIRFIELD_LIGHT_THRESHOLD } from '../world/aeroway-lights';
import { STREET_LIGHT } from '../world/street-light';
import { LANDSCAPE_MASK_SCALE, PUDDLE_PERIOD_M } from '../world/precipitation';
import { POOL_DETAIL_M, WATER_REFLECTION_M, WATER_TRACE_M } from '../world/geometry-bounds';
import { CROP_BLADE_HEIGHT_SCALE, GRASS_BLADE_REACH_M, GRASS_CAPTURE, GRASS_DRAWS, GRASS_GROUND, GRASS_MAP_SIZE, GRASS_PATCH_SIDE, GRASS_RANGE_M, VEGETATION, VEGETATION_ATTR, WOODLAND_BLADE_HEIGHT_SCALE } from './grass';
import { VEGETATION_TEXTURE_PERIOD_M } from './vegetation-texture';
import { SPRAY, TREE_BRANCH_RANGE, TREE_DETAIL, TREE_LOD } from './tree-detail';
import { FOLIAGE_TEXTURE_PERIOD_M } from './foliage-texture';
import { EDGE_NOISE_CELLS, EDGE_NOISE_SIZE, EDGE_NOISE_UV_SPAN } from './ground-edge-texture';
import { ASPHALT_SIZE, ASPHALT_SPAN_M } from './asphalt';
import { WATER_PATTERN } from './water-pattern';
import { CANOPY, FOLIAGE_AUTUMN } from './palette';
import { GROUND_ATTR, POOL_WALL, POSITIVE_SIDE, ONE_SIDED, PLANT_SHIFT, COLOUR_PENALTY } from '../world/ground-vertices';
import { BANK_SCALE, COAST_WIDTH_M, DUNE_EDGE, DUNE_WIDTH_M, GROUND_BLEND_REACH, PAVING_EDGE_REF_CM, POOL_DEPTH_M, TAGGED_ASPHALT_ID } from '../world/ground-transitions';
import { HARD_SURFACE_MATERIAL_IDS, NATURAL_SURFACE_MATERIAL_IDS } from '../world/surface-materials';
import { CROP_PLOT_PATH_M, CROP_ROWS_ATTR, CROP_ROWS_KIND, CROP_ROW_STYLE } from '../world/crop-rows';
import { CROP_EDGE_AA_M, CROP_EDGE_GRID, CROP_SETBACK_M, CROP_SHARED_EDGE } from '../world/crop-edges';
import { ARCH_GLSL } from '../world/arch-styles';
import { CLOUD_PROXY } from '../world/clouds';
import { CLOUD_NOISE_SIZE } from './cloud-noise';
import { CLOUD_GLOW_SOURCES } from '../world/cloud-glow';
import { BARRIER_TEXTURE, CLIMATE, CLOUD_SUN, FLAME_STEP, SUN_TAU, GLOW_LEVEL_MASK, GLOW_LEVELS, GLOW_SHIFT, GLOW_STEP_BASE, LIGHT, LUT_SIZE, MAT, MATERIAL_FLAG, OVERLAY_LUT_BASE, PAYLOAD_MASK, POINT_STEP, SELF_LIT_FLAG, SKY_BANDS, SLOPE_ASPECT_ATTR, SNOW_FLAG, TRAIL_SUMMER_RGB, TREE_TRUNK_RAMP, WINDOWS, FACADE_ALL_NIGHT, FACADE_BLIND, FACADE_PANORAMIC, FACADE_PROFILE_M, FACADE_RESIDENTIAL, FACADE_SEED_BITS, FACADE_SHOPS, FACADE_UNIFORM, ROAD_EDGE, ROAD_FORK_MARK, ROAD_FORK_WIDTH, ROAD_SHARED_CUT, ROAD_FORK_FROM_RIGHT, ROAD_EDGE_OFF, ROAD_MARK, ROAD_U_BASE, RAIL_GROUND_MULTIPLIER, TRACK_EDGE, WINDOW_LIGHT, FAR_WINDOWS, STREET_LAMP, FAR_WINDOW_LIT_FACTOR, WOOD_FLAG, BOARDS, DECKS, ELEVATED_SURFACE_FLAG, FACADE, type RGB } from './palette';
import { ROAD_SURFACE_UV, BUILDING_TEXTURE, CHAIN_LINK_FENCE, FACADE_GLASS, FACADE_ROOMS, FENCE_GRID, GATE_GRID, TIMBER_DECK_UV, TIMBER_RAILING, WOOD_FENCE } from './palette';
import { LIVE_AREA_COLOUR_GLSL } from './area-colour-shader';
import { VINE } from '../world/landuse-mesher';
import { TURBINE_PART } from '../world/wind-turbine';
import { CAR_GLASS, CAR_PAINTS, CAR_PART, CAR_SHAPES, CARGO_PAINTS, HEAD_LIGHT, TAIL_LIGHT } from '../world/traffic';

export const DEPTH_FAR = 200000;
/**
 * XDR: the brightest a light source's strongest channel gets, × SDR white in linear light (EMIT_GLSL).
 * Browsers don't tell the display's headroom; a MacBook Pro XDR panel has ~3× at its default
 * brightness, more when dimmer. Above the headroom the display clips each channel: white just stays
 * at the panel's peak, a saturated colour loses a little hue as its weak channels catch up. 12× keeps
 * lights bright up to the panel's full headroom (~16× when dimmed), at the cost of that wash on a
 * bright panel.
 */
export const HDR_PEAK = 12;
/** XDR gain of the city lights (renderer.ts HDR_EMISSION.cityLights). */
export const CITY_LIGHTS_EMIT = 48;
/** the projections' near plane, m (main.ts, camera.ts): reversed-Z depth is REVERSED_NEAR / w (LOG_DEPTH_FS) */
export const REVERSED_NEAR = 0.5;
/**
 * Depth levels (WORLD_VS aDepthLevel, osm-mesher depthLevels): a ribbon lying on the ground's own
 * faces (a way the TIN's budget dropped) is moved toward the eye along its own ray, so it stays where
 * it is on screen and only its depth comes nearer: by depthPull a level, over the ground (level 0)
 * and over the ribbons of the levels under it. The pull must beat what makes two coplanar faces'
 * depths differ: the depth buffer's own step (reversed Z: a float of REVERSED_NEAR / w, 1.2e-7 of it;
 * the 24-bit log depth: 7.3e-7 of w a unit), the rasteriser's rounding (1e-6 of w) and the vertex
 * positions' float32 rounding (heights to 4 km: 0.25 mm; w within the rebase distance plus the roads'
 * radius: 1 mm), the last one stretched along a slanting ray by 1 / sin of its angle to the face. So
 * a level is M + PER_M × distance, divided by that sine (no less than SIN_MIN): a fixed height of
 * pull as much as a fixed depth, 10× the errors down to a 3° slant (tests/shaders.test.ts). An
 * orthographic view's depth is linear over its far plane (ORTHO_VS), a step of far / 2^24 in either
 * depth (the relief inspector: 180 km, 1.1 cm): there a level is ORTHO × far (16 steps), M at least.
 */
export const DEPTH_PULL = { M: 0.01, PER_M: 1e-5, SIN_MIN: 0.05, ORTHO: 2 ** -20 } as const;
/**
 * the pull of depth level `level`, metres toward the eye, `dist` metres from it, its ray at `sin` to
 * the face; `orthoFar` > 0: in an orthographic view with that far plane (WORLD_VS depthPullM)
 */
export function depthPull(level: number, dist: number, sin: number, orthoFar = 0): number {
  const unit = orthoFar > 0 ? Math.max(DEPTH_PULL.M, orthoFar * DEPTH_PULL.ORTHO) : DEPTH_PULL.M + DEPTH_PULL.PER_M * dist;
  return (level * unit) / Math.max(Math.abs(sin), DEPTH_PULL.SIN_MIN);
}
/** sunset glow round the sun (SKY_FS): its radius in radians (~29°) */
const GLOW_RADIUS = 0.5;
/**
 * the sky on the side away from the sun (SKY_FS): how far it goes toward ANTISUN_TINT (a darker,
 * bluer copy of the band, the Earth's shadow) by day and at dusk
 */
const ANTISUN_DAY = 0.12;
const ANTISUN_DUSK = 1.0;
/** the far side stays dark through the dusk: in full down to the sun this far under the horizon (the sine), gone by the night (-8°) */
const ANTISUN_FULL = 0.08;
const ANTISUN_END = 0.14;
const ANTISUN_TINT = 'vec3(0.42, 0.48, 0.72)';
/** Additional diffuse light on a face fully exposed to the bright side of a clear sky. */
const SKY_FILL = 0.16;
/** Earth radius of the curvature drop in the world shaders and the base ground. */
const EARTH_R = 6371000;

/**
 * The air's haze (aerial perspective): the farther a point, the more of the sky-coloured air
 * between it and the eye, so far hills turn blue-grey long before the fog's end. Its density per
 * metre is `uHazeK` at sea level (renderer.hazeDensity, from the weather's aerosol optical depth:
 * haze.ts; 0: none, as in an orthographic view) and falls off with height over AIR_HAZE.SCALE_H,
 * so the haze lies in the low air: over it, from high up, the ground stays clear. A ray's optical
 * depth is the density integrated along it from the eye's height to the point's.
 */
export const AIR_HAZE = {
  /** height over which the density falls to 1/e, m: the column's optical depth is density × SCALE_H */
  SCALE_H: 1200,
  /** density at sea level without weather (haze.ts DEFAULT_AOD / SCALE_H: a ray along the sea 6 km long is 63 % haze), per metre */
  DEFAULT_DENSITY: 0.2 / 1200,
  /**
   * the optical depth in red, green and blue for 1 in green (550 nm, where the aerosol optical
   * depth is given): the air scatters blue most, so a dark forest turns blue in the distance before
   * it turns pale. Fitted to the forested hills of the aerial panorama (haze.ts) at 5 and 8 km:
   * about 0.65 : 1 : 1.8
   */
  SPECTRUM: [0.65, 1.0, 1.9],
} as const;
/**
 * fogAt(rel, camY): how far into the haze a point `rel` from the eye (at height camY) is, 0..1 (smooth,
 * no steps): the fog (uFogStart → uFogEnd, linear) over the air's haze (AIR_HAZE).
 */
const FOG_GLSL = `uniform float uHazeK;
// the haze over a colour: fog f (fogAt) is green's share; red takes less, blue more (AIR_HAZE.SPECTRUM)
vec3 hazeMix(vec3 c, vec3 haze, float f) {
  return mix(c, haze, 1.0 - pow(vec3(1.0 - clamp(f, 0.0, 1.0)), vec3(${AIR_HAZE.SPECTRUM.map((v) => v.toFixed(2)).join(', ')})));
}
float fogAt(vec3 rel, float camY) {
  float d = length(rel);
  float f = clamp((d - uFogStart) / (uFogEnd - uFogStart), 0.0, 1.0);
  if (uHazeK <= 0.0) return f;
  float y0 = max(camY, 0.0), y1 = max(camY + rel.y, 0.0);
  float dy = y1 - y0;
  float e0 = exp(-y0 / ${AIR_HAZE.SCALE_H.toFixed(1)});
  float m = abs(dy) < 1.0 ? e0 : ${AIR_HAZE.SCALE_H.toFixed(1)} * (e0 - exp(-y1 / ${AIR_HAZE.SCALE_H.toFixed(1)})) / dy;
  float haze = 1.0 - exp(-uHazeK * d * m);
  return 1.0 - (1.0 - f) * (1.0 - haze);
}
float surfaceHorizonY(float height) {
  float slopeSq = 2.0 * max(height, 1.0) / ${EARTH_R.toFixed(1)};
  return -sqrt(slopeSq / (1.0 + slopeSq));
}
// Use an angular fade so the join stays soft when the camera is metres above the water.
float surfaceHorizonFog(float rayY, float height) {
  float width = mix(0.055, 0.022, smoothstep(1.0, 100.0, height));
  return 1.0 - smoothstep(0.002, width, surfaceHorizonY(height) - rayY);
}
`;
/**
 * The day's aureole (aureoleAt): the haze scatters sunlight mostly forward, so in clear weather the
 * sky pales to a cyan white toward the sun, broadly and most near the horizon — as an aerial
 * panorama of a clear afternoon shows it (palette.ts SUNNY_DAY).
 */
const AUREOLE = {
  RGB: 'vec3(0.886, 0.973, 1.0)',
  POW: 4,
  GAIN: 1.3,
  /** the glow's factor straight up and at the horizon */
  HIGH: 0.45,
  LOW: 1.12,
  /** how much of the aureole the haze in front of the ground takes (hazeAt) */
  HAZE: 0.5,
} as const;
/** how much of the sky near the horizon water mirrors at a grazing look (waterSurface) */
const WATER_SKY_MIRROR = 0.58;
/** how far the dusk haze is lifted from the sky's colour toward white (hazeAt) */
const HAZE_LIFT = 0.3;
/**
 * World colour (palette.ts): the world passes write RGB, not palette indices. A face colour is a
 * packed uint: an RGB colour, or (MATERIAL_FLAG) a material ramp looked up in the LUT; bits 24..26
 * the night glow level, SNOW_FLAG: snow can lie on the face.
 * Face lighting is continuous. Materials sample their LUT ramp with linear filtering, while RGB
 * faces use their own colour scaled by the lighting and their glow level (uLight).
 * With uGlow on, a glowing face is shaded at least at step GLOW_STEP_BASE + level, in that level's
 * street-lit light. The climate at the face (climateTemp, palette.ts CLIMATE) decides snow and ice:
 * a face flagged SNOW_FLAG is drawn in the snow ramp at CLIMATE.SNOW_C and below, inland water and
 * seas freeze to the ICE / SEA_ICE ramps at CLIMATE.ICE_C and below. A face flagged
 * SELF_LIT_FLAG (an aircraft light) is its own colour, unlit and unshaded.
 */
/**
 * XDR emission (renderer.ts HDR_EMISSION): a light source's colour scaled in linear light, so its
 * hue holds. Colours here are sRGB-encoded, and so is the half-float canvas (extended sRGB): scaling
 * the encoded value would raise the weak channels too (0x22ff55 × 4 is ~21× green but ~2× blue in
 * linear light), and once the display clips the strong one at its headroom a green light goes white.
 * The display clips channel by channel too, so the gain stops where the strongest channel reaches
 * HDR_PEAK: the whole colour scales together and keeps its hue.
 */
const EMIT_GLSL = `
vec3 srgbToLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 linearToSrgb(vec3 l) { return mix(l * 12.92, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l)); }
vec3 emissionLinear(vec3 c, float g) {
  vec3 lin = srgbToLinear(c);
  float top = max(max(lin.r, lin.g), max(lin.b, 1e-4));
  return lin * clamp(${HDR_PEAK.toFixed(2)} / top, 1.0, g);
}
vec3 emitLight(vec3 c, float g) {
  if (g == 1.0) return c;
  return linearToSrgb(emissionLinear(c, g));
}
`;
const RAMP_GLSL = `
uniform sampler2D uLut;
uniform float uClearDusk;
// The 16 entries of each material ramp lie in one texture row. The lit range ends at entry 11.
vec3 litRamp(uint base, float light) {
  vec2 texel = vec2(float(base & 255u) + light, float(base >> 8u)) + 0.5;
  return textureLod(uLut, texel / vec2(textureSize(uLut, 0)), 0.0).rgb;
}
vec3 skyGradient(float up) {
  float level = pow(1.0 - clamp(up, 0.0, 1.0), 1.6) * ${SKY_BANDS - 1}.0;
  return litRamp(${MAT.SKY * 16}u, level);
}
`;
const COLOUR_GLSL = `${EMIT_GLSL}${RAMP_GLSL}
uniform vec3 uLight[${GLOW_LEVELS + 1}];
uniform vec3 uHaze;
uniform float uSat;
vec3 lutColor(uint i) { return texelFetch(uLut, ivec2(int(i & 255u), int(i >> 8u)), 0).rgb; }
vec3 rgbOf(uint p) { return vec3(float((p >> 16u) & 255u), float((p >> 8u) & 255u), float(p & 255u)) / 255.0; }
vec3 vivid(vec3 c) {
  float y = dot(c, vec3(0.299, 0.587, 0.114));
  return clamp(vec3(y) + (c - vec3(y)) * uSat, 0.0, 1.0);
}
// the season on the ground's own colours (palette.ts seasonShift; 0: as they are, and for all that is
// not the ground or what grows on it): what is green by uGreenShift, the rest by uEarthShift
uniform vec3 uGreenShift;
uniform vec3 uEarthShift;
// and on the material ramps of what is drawn (the roads of a winter: palette.ts WINTER_ROAD; 0: as they are)
uniform vec3 uRampShift;
vec3 seasonal(vec3 c) {
  float green = clamp(6.0 * (c.g - max(c.r, c.b)) / max(c.g, 1e-3), 0.0, 1.0);
  return c * (1.0 + mix(uEarthShift, uGreenShift, green));
}
vec3 imageryShade(vec3 c, float s, uint lvl) {
  // Compress bright diffuse paint before clipping, leaving headroom for reflections.
  vec3 lit = seasonal(c) * (0.4 + 0.8 * s / 11.0);
  vec3 excess = max(lit - ${DIFFUSE_KNEE}, 0.0);
  return vivid(lit - excess + excess / (1.0 + ${DIFFUSE_ROLLOFF} * excess)) * uLight[lvl];
}
uniform float uVegetationDryness;
vec3 dryGrassTint(vec3 c, float amount) {
  vec3 straw = vec3(max(c.r, c.g * 1.15), c.g * 0.98, c.b * 0.58);
  // Cured grass loses chlorophyll and darkens towards the soil between blades.
  vec3 dry = vec3(max(c.r, c.g * 1.12), c.g * 0.83, c.b * 0.71);
  return mix(c, mix(straw, dry, uVegetationDryness), amount * mix(0.74, 0.95, uVegetationDryness));
}
`;
/**
 * The light on a face (palette.ts sunlight, lightUniforms): skylight from every side in the sky's
 * hue, plus direct light from the sun and the moon by Lambert. The sunlight's colour comes from
 * the air it crosses (SUN_TAU, the Kasten & Young air mass) to the face's own height, over the
 * horizon as seen from there: a low sun lights the faces turned to it yellow to red while the
 * shade stays blue or violet, and peaks and clouds keep the red light after the ground lost it.
 * uSun / uMoon: the true directions; uSky rgb the skylight's hue, a its share; uDirect x the sun's
 * strength through the weather, y the moon's, z how strongly the colours tint the faces, w the gain
 * on the sun's direct light.
 * sceneLight → rgb the tint, a the continuous brightness from direct light and skylight (0..1).
 */
/**
 * The sun through an overcast deck seen from below (palette.ts CLOUD_SUN), per pixel: uCloudSun its
 * strength (0: none); cloudSunGlow: how far the cloud in direction dir (unit) brightens toward the
 * sun behind it, 0..1. For the deck's own faces (WORLD_FS) and the sky's deck beyond them (SKY_FS).
 */
const CLOUD_SUN_GLSL = `
uniform float uCloudSun;
float cloudSunGlow(vec3 dir, vec3 sun) {
  float c = max(dot(dir, sun), 0.0);
  return uCloudSun * (${CLOUD_SUN.CORE.toFixed(2)} * pow(c, ${CLOUD_SUN.CORE_POW.toFixed(1)}) + ${(1 - CLOUD_SUN.CORE).toFixed(2)} * pow(c, ${CLOUD_SUN.WIDE_POW.toFixed(1)}));
}
`;
const CLOUD_GLOW_GLSL = `
uniform int uCloudGlowCount;
uniform float uCloudGlowGround;
uniform vec4 uCloudGlowSources[${CLOUD_GLOW_SOURCES}];
vec3 cloudGlow(vec2 xz, float height) {
  float agl = max(0.0, height - uCloudGlowGround);
  float glow = 0.0;
  for (int i = 0; i < uCloudGlowCount; ++i) {
    vec4 source = uCloudGlowSources[i];
    vec2 d = (xz - source.xy) / source.z;
    float falloff = max(1.0 - dot(d, d), 0.0);
    float altitude = agl / min(4200.0, 900.0 + 0.24 * source.z);
    glow = max(glow, source.w * falloff * falloff / (1.0 + altitude * altitude));
  }
  return vec3(0.30, 0.18, 0.095) * glow;
}
`;
const SUNLIGHT_GLSL = `
uniform vec3 uSun;
uniform vec3 uMoon;
uniform vec4 uSky;
uniform vec4 uDirect;
uniform float uWinterSun;
uniform vec2 uSunDeck;
// Metres MSL, before curvature: a surface stays in shade even when viewed from above the deck.
float directSunAt(float height) {
  return uSunDeck.y > uSunDeck.x ? clamp((height - uSunDeck.x) / (uSunDeck.y - uSunDeck.x), 0.0, 1.0) : uDirect.x;
}
const vec3 LUMA = vec3(0.299, 0.587, 0.114);
vec4 sunlightAt(float height) {
  float h = max(height, 0.0);
  float e = asin(clamp(uSun.y, -1.0, 1.0)) + sqrt(2.0 * h / ${EARTH_R.toFixed(1)});
  float vis = smoothstep(-0.01, 0.02, e);
  if (vis <= 0.0) return vec4(1.0, 1.0, 1.0, 0.0);
  float ed = max(degrees(e), -0.5);
  float m = exp(-h / 8000.0) / (sin(radians(ed)) + 0.50572 * pow(ed + 6.07995, -1.6364));
  vec3 t = exp(-vec3(${SUN_TAU.map((v) => v.toFixed(3)).join(', ')}) * max(m - 1.0, 0.0));
  return vec4(t / t.r, vis * (0.8 + 0.2 * dot(t, LUMA)));
}
// The sky keeps its bright side below the horizon until the twilight bands fade.
float twilightContrast(vec3 sun) {
  return clamp((sun.y + ${ANTISUN_END.toFixed(2)}) / ${(ANTISUN_END - ANTISUN_FULL).toFixed(2)}, 0.0, 1.0);
}
// The bright sky covers a broad angle around the sun and stays above the horizon at dusk.
float skyFill(vec3 n, float clearSky) {
  vec3 brightSky = vec3(uSun.x, max(uSun.y, 0.0), uSun.z);
  float facing = sqrt(max(dot(n, brightSky), 0.0));
  return ${SKY_FILL.toFixed(2)} * facing * clearSky * twilightContrast(uSun);
}
vec4 sceneLight(vec3 n, float height) {
  vec4 sun = sunlightAt(height);
  float a = uSky.a;
  float clearSky = directSunAt(height);
  // Lift grazing sunlight on winter snow while retaining the direction of the light.
  float incidence = max(dot(n, uSun), 0.0);
  incidence = mix(incidence, sqrt(incidence), uWinterSun);
  float ds = (1.0 - a) * incidence * sun.a * clearSky * uDirect.w;
  // The near-horizontal beam is heavily attenuated low in the air.
  // High ridges can still catch it over the sea-level horizon.
  float lowSun = uClearDusk * (1.0 - smoothstep(0.0, 0.05, uSun.y));
  ds *= mix(1.0, smoothstep(0.0, 800.0, height), lowSun);
  float dm = (1.0 - a) * max(dot(n, uMoon), 0.0) * uDirect.y;
  // the hue goes from the sky's (shade) to the direct light's as a face turns to it
  vec3 dir = (ds * sun.rgb + vec3(dm)) / max(ds + dm, 1e-4);
  dir /= max(dot(dir, LUMA), 1e-3);
  dir = mix(dir, vec3(1.0), 0.60 * uWinterSun + 0.34 * lowSun);
  vec3 c = mix(uSky.rgb, dir, sqrt(clamp((ds + dm) / (1.0 - a), 0.0, 1.0)));
  float brightness = min(a + skyFill(n, clearSky) + ds + dm, 1.0);
  return vec4(mix(vec3(1.0), c, uDirect.z), brightness);
}
// Warm scattered sunlight offsets the blue cast of the haze over land.
// The effect is stronger between buildings reflecting the low sun.
vec3 landHaze(vec3 haze, float direct, float walls) {
  float warm = smoothstep(0.060, 0.19, uSun.y) * (1.0 - smoothstep(0.38, 0.75, uSun.y));
  return mix(haze, vec3(0.92, 0.84, 0.71), mix(0.10, 0.68, walls) * warm * direct * (1.0 - uWinterSun));
}
// Keep the full directional contrast of the low sun on walls and slopes.
// Boost the direct component before fog, never the shadow or the sky fill.
vec4 sunlitSurface(vec4 light, vec4 shade, float wall) {
  float beam = max(light.a - shade.a, 0.0);
  float low = smoothstep(0.018, 0.19, uSun.y) * (1.0 - smoothstep(0.38, 0.82, uSun.y));
  float gain = mix(0.46, 1.18, wall) * low * (1.0 - uWinterSun);
  light.rgb *= 1.0 + beam * gain;
  // The blue part of a half-lit wall comes from the sky, not the direct beam.
  light.rgb.b *= 1.0 - 0.11 * wall * low * smoothstep(0.0, 0.20, beam) * (1.0 - smoothstep(0.20, 0.52, beam));
  return light;
}
${CLOUD_SUN_GLSL}// the same face in a cast shadow (SHADOW_RECEIVE_VS): the sun blocked, the skylight (and the moon) left
vec4 sceneShade(vec3 n, float clearSky) {
  float a = uSky.a;
  float dm = (1.0 - a) * max(dot(n, uMoon), 0.0) * uDirect.y;
  vec3 c = mix(uSky.rgb, vec3(1.0), sqrt(clamp(dm / (1.0 - a), 0.0, 1.0)));
  float brightness = min(a + skyFill(n, clearSky) + dm, 1.0);
  return vec4(mix(vec3(1.0), c, uDirect.z), brightness);
}
`;
const SKY_GLOW_INDEX = MAT.SKY_GLOW * 16 + SKY_BANDS - 1;
const SUN_DISC_GLSL = `
// Whiten the disc and the scattered light together as the winter sun rises.
float winterWhite(float sunY) {
  return smoothstep(0.0, 0.075, sunY);
}
vec3 sunDiscColour(float sunY, float winterSun) {
  return mix(lutColor(${LIGHT.SUN}u), vec3(1.0, 0.998, 0.982), winterSun * winterWhite(sunY));
}
`;
/**
 * The drawn sky in direction dir (SKY_FS), the sun toward sun: the sky gradient, the sunset halo
 * round the sun, the far side darker and bluer. uSunGlow: the glow's strength (palette.ts glow).
 */
const SKY_COLOUR_GLSL = `
uniform float uSunGlow;
uniform float uAureole;
// Work in the display space of the palette. A saturated red can be dimmer
// than the background. Lift it toward warm white, leaving the unlit sky alone.
vec3 solarScatter(vec3 sky, vec3 tint, float amount) {
  const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
  float target = mix(dot(sky, luma), 1.0, 0.18 * tint.r);
  // Use the available red headroom before diluting a dim twilight tint.
  float y = dot(tint, luma);
  if (y < target) {
    float peak = max(max(tint.r, tint.g), tint.b);
    tint *= min(target / max(y, 0.001), 1.0 / max(peak, 0.001));
    vec3 warmWhite = vec3(1.0, 1.0, max(0.84, target * target));
    y = dot(tint, luma);
    tint = mix(tint, warmWhite, max(0.0, target - y) / max(dot(warmWhite, luma) - y, 0.001));
  }
  return mix(sky, tint, amount);
}
// Clear winter sunlight spreads along the horizon and into a soft halo around the disc.
float winterHorizonGlow(vec2 dir, vec3 sun) {
  float len = dot(dir, dir) * dot(sun.xz, sun.xz);
  float toward = clamp(dot(dir, sun.xz) * inversesqrt(max(len, 1e-8)), -1.0, 1.0);
  return exp(-4.0 * (1.0 - toward));
}
vec3 winterSkyAt(vec3 dir, vec3 sun) {
  float up = max(dir.y, 0.0);
  vec3 mid = lutColor(${MAT.SKY * 16 + 4}u);
  vec3 base = mix(mid, lutColor(${MAT.SKY * 16}u), smoothstep(0.17, 0.8, up));
  base = mix(base, lutColor(${MAT.SKY * 16 + SKY_BANDS - 1}u), exp(-8.0 * up));
  vec3 gold = lutColor(${SKY_GLOW_INDEX}u);
  base = solarScatter(base, gold, winterHorizonGlow(dir.xz, sun) * exp(-7.5 * up));
  float separation = max(0.0, 1.0 - dot(dir, sun));
  float halo = 0.87 * exp(-16.0 * separation) * mix(0.30, 1.0, smoothstep(0.0, 0.16, up));
  float white = winterWhite(sun.y);
  base = solarScatter(base, mix(gold, vec3(1.0, 0.92, 0.78), white), halo);
  vec3 core = mix(gold, vec3(1.0, 0.98, 0.92), white);
  return solarScatter(base, core, 0.68 * exp(-290.0 * separation));
}
// Forward scattering strengthens low in the sky and fades as the sun sets.
float aureoleAt(vec3 dir, vec3 sun) {
  if (uAureole <= 0.0) return 0.0;
  float phase = pow(max(0.0, 0.5 + 0.5 * dot(dir, sun)), ${AUREOLE.POW.toFixed(1)});
  float ring = min(${AUREOLE.GAIN.toFixed(2)} * phase, 1.0);
  float low = 1.0 - clamp(dir.y, 0.0, 1.0);
  float up = clamp((sun.y - 0.02) / 0.15, 0.0, 1.0);
  float strength = ${AUREOLE.HIGH.toFixed(2)} + ${(AUREOLE.LOW - AUREOLE.HIGH).toFixed(2)} * low * low;
  return min(uAureole * up * ring * strength, 1.0);
}
// Share the same colour and falloff with the horizon haze. Ring colour depends
// on angular distance alone, even when the winter palette dims the glow.
vec3 sunHalo(vec3 sky, float cosine) {
  if (uSunGlow <= 0.0 || cosine <= ${Math.cos(GLOW_RADIUS).toFixed(6)}) return sky;
  float ang = acos(min(cosine, 1.0));
  float f = clamp((${GLOW_RADIUS.toFixed(2)} - ang) / ${(GLOW_RADIUS - 0.03).toFixed(2)}, 0.0, 1.0);
  vec3 glow = litRamp(${MAT.SKY_GLOW * 16}u, mix(4.0, ${SKY_BANDS - 1}.0, f));
  return solarScatter(sky, glow, min(1.0, f * f * uSunGlow * 1.16));
}
// The solar band is wide in azimuth and narrow in elevation. Use the
// horizontal projection so its weight is independent of azimuth overhead.
float solarBand(float toward, float up) {
  return uClearDusk * exp(-5.0 * (1.0 - toward) - 9.0 * up);
}
vec3 skyAt(vec3 dir, vec3 sun) {
  if (uWinterSun >= 1.0) return winterSkyAt(dir, sun);
  float t = clamp(dir.y, 0.0, 1.0);
  vec3 col = sunHalo(skyGradient(t), dot(dir, sun));
  // The far side darkens most at the horizon around dusk.
  vec2 dh = dir.xz, sh = sun.xz;
  if (dot(dh, dh) > 1e-8 && dot(sh, sh) > 1e-8) {
    float away = smoothstep(0.1, 0.85, 0.5 - 0.5 * dot(normalize(dh), normalize(sh)));
    float most = mix(${ANTISUN_DAY.toFixed(2)}, ${ANTISUN_DUSK.toFixed(2)}, uSunGlow) * twilightContrast(sun);
    // At clear sunset the anti-solar sky is still bright. Keep the gold low.
    float d = away * pow(1.0 - t, 0.8) * most * (1.0 - uClearDusk);
    if (uClearDusk > 0.0) {
      float toward = max(dot(dh, sh), 0.0);
      col = solarScatter(col, lutColor(${SKY_GLOW_INDEX}u), solarBand(toward, t));
    }
    col = mix(col, col * ${ANTISUN_TINT}, d);
  }
  col = mix(col, ${AUREOLE.RGB}, aureoleAt(dir, sun));
  return uWinterSun > 0.0 ? mix(col, winterSkyAt(dir, sun), uWinterSun) : col;
}
`;
/**
 * The haze fog runs into, seen along dir: the palette's horizon haze (uHaze), turning with the
 * sunset glow (uSunGlow) into the sky's own colour at the horizon in that direction, so far
 * terrain at dusk fades into the orange toward the sun, not into one lilac all round; lifted
 * HAZE_LIFT of the way to white, so the haze stands out lighter than the sky behind it.
 */
const CLIMATE_GLSL = `
// latitude of the world origin (chunks.origin), degrees: the world's z runs south from it
uniform float uOriginLat;
// season factor of the sim date (palette.ts seasonOf): 1 in the northern midwinter, -1 in its summer
uniform float uSeason;
float climateLat(float z) { return radians(clamp(uOriginLat - z / 111320.0, -90.0, 90.0)); }
// mean daily temperature at a world point (x, altitude, z) on the sim date, °C: palette.ts CLIMATE
float climateTemp(vec3 p) {
  float lat = climateLat(p.z);
  float k = lat < 0.0 ? ${CLIMATE.SEASON_SOUTH} : 1.0;
  return ${CLIMATE.T_POLE.toFixed(1)} + ${CLIMATE.T_AMP.toFixed(1)} * cos(lat) - ${CLIMATE.LAPSE} * max(p.y, 0.0)
    - ${CLIMATE.SEASON_AMP.toFixed(1)} * k * sin(lat) * uSeason;
}
float slopeTempOffset(vec3 p, float aspect) {
  return ${CLIMATE.ASPECT_C.toFixed(1)} * sin(climateLat(p.z)) * aspect;
}
float climateTemp(vec3 p, float aspect) {
  return climateTemp(p) + slopeTempOffset(p, aspect);
}
float iceThaw(float tempC) { return tempC - (${CLIMATE.ICE_C.toFixed(1)}); }
`;
const AUTUMN_GLSL = `
uniform float uSeasonCooling;
float autumnWeight(float tempC, float z, float onset) {
  if (tempC >= ${FOLIAGE_AUTUMN.START_C}.0 || uSeasonCooling == 0.0) return 0.0;
  float lat = climateLat(z);
  float k = lat < 0.0 ? ${CLIMATE.SEASON_SOUTH} : 1.0;
  float cooling = ${CLIMATE.SEASON_AMP}.0 * k * sin(lat) * uSeasonCooling;
  float below = ${FOLIAGE_AUTUMN.START_C}.0 - tempC - ${FOLIAGE_AUTUMN.ONSET_SPREAD_C} * onset;
  return smoothstep(0.0, ${FOLIAGE_AUTUMN.TRANSITION_C}, below) * smoothstep(0.0, ${FOLIAGE_AUTUMN.COOLING_C}, cooling);
}
float grassAutumnWeight(uint ramp, float up, float tempC, float z) {
  float summer = uVegetationDryness * smoothstep(4.0, 18.0, tempC);
  float autumn = max(autumnWeight(tempC, z, 0.5), summer);
  if (autumn <= 0.0) return 0.0;
  // Fade the colour near the same rock and vegetation thresholds used in the mesh.
  float grass = smoothstep(${GRASS_GROUND.MIN_UP}, 0.91, up);
  if ((ramp & ${MATERIAL_FLAG}u) == 0u) {
    vec3 rgb = rgbOf(ramp) * 255.0;
    grass *= smoothstep(${GRASS_GROUND.GREEN_OVER_RED}.0, 9.0, rgb.g - rgb.r)
           * smoothstep(${GRASS_GROUND.GREEN_OVER_BLUE}.0, 18.0, rgb.g - rgb.b);
  }
  // The vegetation mask also identifies dry meadows that have already lost their green tint.
  return max(autumn * grass, summer * smoothstep(0.65, 0.93, up));
}
`;
const HAZE_VS = `
${CLIMATE_GLSL}${COLOUR_GLSL}${AUTUMN_GLSL}${SUNLIGHT_GLSL}${SUN_DISC_GLSL}${SKY_COLOUR_GLSL}
// skyAt for a level look (dir.y 0) toward the unit dh, its aureole there given: the lowest band, the
// powers of the look's height gone (they are 1); run for every vertex (hazeAt)
vec3 skyLevel(vec2 dh, vec3 sun, float aureole) {
  vec3 col = sunHalo(lutColor(${MAT.SKY * 16 + SKY_BANDS - 1}u), dot(dh, sun.xz));
  vec2 sh = sun.xz;
  if (dot(sh, sh) > 1e-8) {
    float away = smoothstep(0.1, 0.85, 0.5 - 0.5 * dot(dh, normalize(sh)));
    float most = mix(${ANTISUN_DAY.toFixed(2)}, ${ANTISUN_DUSK.toFixed(2)}, uSunGlow) * twilightContrast(sun);
    float d = away * most * (1.0 - uClearDusk);
    col = mix(col, col * ${ANTISUN_TINT}, d);
  }
  return mix(col, ${AUREOLE.RGB}, aureole);
}
vec3 hazeAt(vec3 dir) {
  vec2 dh = dir.xz;
  if (dot(dh, dh) < 1e-10) return uHaze;
  vec3 winterHaze = uHaze;
  if (uWinterSun > 0.0) {
    vec3 gold = lutColor(${SKY_GLOW_INDEX}u);
    winterHaze = solarScatter(uHaze, gold, 0.70 * winterHorizonGlow(dh, uSun));
    if (uWinterSun >= 1.0) return winterHaze;
  }
  dh = normalize(dh);
  float aureole = aureoleAt(vec3(dh.x, 0.0, dh.y), uSun);
  vec3 haze = uHaze;
  if (uSunGlow > 0.0) {
    vec3 sky = skyLevel(dh, uSun, aureole);
    // lighter than the sky behind it: the air in front glows
    sky += (1.0 - sky) * ${HAZE_LIFT.toFixed(2)};
    // Preserve the solar colour at the horizon, where the sky also fades into haze.
    float band = 0.0;
    if (uClearDusk > 0.0) {
      band = solarBand(max(0.0, dot(dh, uSun.xz)), 0.0);
      sky = solarScatter(sky, lutColor(${SKY_GLOW_INDEX}u), band);
    }
    haze = mix(uHaze, sky, uSunGlow * (1.0 - 0.44 * (uClearDusk - band)));
  }
  // by day the haze toward the sun pales with the aureole there, HAZE share of it: hills against the
  // sun stay dark through a few kilometres of air, only the far ones melt into the glare
  haze = mix(haze, ${AUREOLE.RGB}, ${AUREOLE.HAZE.toFixed(2)} * aureole);
  return uWinterSun > 0.0 ? mix(haze, winterHaze, uWinterSun) : haze;
}
`;
const WATER_ID_GLSL = `(id == ${MAT.WATER}u || id == ${MAT.SEA}u || id == ${MAT.POOL}u)`;
const FACE_COLOUR_GLSL = `
uniform int uGlow;
// tint: the colour of the light on the face (sceneLight), faded out with the fog; street-lit faces
// keep their own light; haze: the haze along the ray (hazeAt)
// water frozen at this temperature
bool frozenWater(uint packedRamp, float tempC) {
  uint id = packedRamp & ${PAYLOAD_MASK}u;
  return (packedRamp & ${MATERIAL_FLAG}u) != 0u && ${WATER_ID_GLSL} && iceThaw(tempC) <= 0.0;
}
// tempC: the climate at the face (climateTemp); a high value for what never holds snow or ice
vec3 shadeColour(uint packedRamp, float litStep, float fog, vec3 tint, vec3 haze, float tempC) {
  // a light source: its own colour at full strength, seen through half the haze
  if ((packedRamp & ${SELF_LIT_FLAG}u) != 0u) return mix(rgbOf(packedRamp), haze, 0.5 * fog);
  // the exhaust flame's ramps (applyFlameColors): their flame step whatever the light, the weather or
  // the hour, untinted, seen through half the haze like any light source
  uint fid = packedRamp & ${PAYLOAD_MASK}u;
  if ((packedRamp & ${MATERIAL_FLAG}u) != 0u && (fid == ${MAT.EMISSIVE}u || fid == ${MAT.HUD_AMBER}u))
    return mix(lutColor(fid * 16u + ${FLAME_STEP}u), haze, 0.5 * fog);
  uint lvl = uGlow == 1 ? (packedRamp >> ${GLOW_SHIFT}u) & ${GLOW_LEVEL_MASK}u : 0u;
  if (lvl > 0u) litStep = max(litStep, ${GLOW_STEP_BASE}.0 + float(lvl));
  // the face as lit, then the air in front of it: the haze over it by the fog's share (smooth: in steps
  // a face's haze would jump as the eye moves), so a sunlit slope fades into the haze as much as a shaded one does
  float sl = clamp(litStep, 0.0, 11.0);
  float f = clamp(fog, 0.0, 1.0);
  vec3 k = lvl > 0u ? vec3(1.0) : mix(tint, vec3(1.0), f);
  uint id = packedRamp & ${PAYLOAD_MASK}u;
  bool material = (packedRamp & ${MATERIAL_FLAG}u) != 0u;
  bool water = material && ${WATER_ID_GLSL};
  bool frozen = frozenWater(packedRamp, tempC);
  bool seasonalPiste = material && id == ${MAT.PISTE}u && (packedRamp & ${SNOW_FLAG}u) != 0u;
  bool trail = material && id == ${MAT.TRAIL}u;
  // open water never holds snow; ice does
  bool snow = (packedRamp & ${SNOW_FLAG}u) != 0u && tempC <= ${CLIMATE.SNOW_C.toFixed(1)} && (!water || frozen);
  vec3 lit;
  if (snow || (material && !trail)) {
    uint ramp = snow ? (seasonalPiste ? ${MAT.PISTE}u : trail ? ${MAT.TRAIL}u : ${MAT.SNOW}u) : seasonalPiste ? ${MAT.FIELD}u : frozen ? (id == ${MAT.SEA}u ? ${MAT.SEA_ICE}u : ${MAT.ICE}u) : id;
    lit = litRamp(lvl * ${LUT_SIZE}u + ramp * 16u, sl);
  } else {
    lit = imageryShade(trail ? vec3(${TRAIL_SUMMER_RGB.map((v) => (v / 255).toFixed(4)).join(', ')}) : rgbOf(packedRamp), sl, lvl);
  }
  return min(hazeMix(lit, haze, f) * k, 1.0);
}
// The same face in two lights at once (in the sun and in a cast shadow: WORLD_VS, TREE_VS): what
// shadeColour gives for each (a: litA, tintA; b: litB, tintB), the face's own part — its ramp, the
// snow and ice on it, the haze over it — worked out once. both false: b is not wanted (left as a).
void shadeColours(uint packedRamp, float litA, vec3 tintA, float litB, vec3 tintB, bool both, float fog, vec3 haze, float tempC,
                  float grassAutumn, out vec3 a, out vec3 b) {
  if ((packedRamp & ${SELF_LIT_FLAG}u) != 0u) { a = b = mix(rgbOf(packedRamp), haze, 0.5 * fog); return; }
  uint id = packedRamp & ${PAYLOAD_MASK}u;
  bool material = (packedRamp & ${MATERIAL_FLAG}u) != 0u;
  if (material && (id == ${MAT.EMISSIVE}u || id == ${MAT.HUD_AMBER}u)) { a = b = mix(lutColor(id * 16u + ${FLAME_STEP}u), haze, 0.5 * fog); return; }
  uint lvl = uGlow == 1 ? (packedRamp >> ${GLOW_SHIFT}u) & ${GLOW_LEVEL_MASK}u : 0u;
  float f = clamp(fog, 0.0, 1.0);
  // hazeMix's share of the haze, and the tint's of the light
  vec3 w = 1.0 - pow(vec3(1.0 - f), vec3(${AIR_HAZE.SPECTRUM.map((v) => v.toFixed(2)).join(', ')}));
  bool water = material && ${WATER_ID_GLSL};
  bool frozen = water && iceThaw(tempC) <= 0.0;
  bool seasonalPiste = material && id == ${MAT.PISTE}u && (packedRamp & ${SNOW_FLAG}u) != 0u;
  bool trail = material && id == ${MAT.TRAIL}u;
  bool snow = (packedRamp & ${SNOW_FLAG}u) != 0u && tempC <= ${CLIMATE.SNOW_C.toFixed(1)} && (!water || frozen);
  bool ramped = snow || (material && !trail);
  uint ramp = lvl * ${LUT_SIZE}u + (snow ? (seasonalPiste ? ${MAT.PISTE}u : trail ? ${MAT.TRAIL}u : ${MAT.SNOW}u) : seasonalPiste ? ${MAT.FIELD}u : frozen ? (id == ${MAT.SEA}u ? ${MAT.SEA_ICE}u : ${MAT.ICE}u) : id) * 16u;
  vec3 rgb = trail ? vec3(${TRAIL_SUMMER_RGB.map((v) => (v / 255).toFixed(4)).join(', ')}) : rgbOf(packedRamp);
  if (lvl > 0u) litA = max(litA, ${GLOW_STEP_BASE}.0 + float(lvl));
  float sa = clamp(litA, 0.0, 11.0);
  vec3 la = ramped ? litRamp(ramp, sa) * (1.0 + uRampShift) : imageryShade(rgb, sa, lvl);
  if (grassAutumn > 0.0 && !snow) la = dryGrassTint(la, grassAutumn);
  a = min(mix(la, haze, w) * (lvl > 0u ? vec3(1.0) : mix(tintA, vec3(1.0), f)), 1.0);
  if (!both) { b = a; return; }
  if (lvl > 0u) litB = max(litB, ${GLOW_STEP_BASE}.0 + float(lvl));
  float sb = clamp(litB, 0.0, 11.0);
  vec3 lb = ramped ? litRamp(ramp, sb) * (1.0 + uRampShift) : imageryShade(rgb, sb, lvl);
  if (grassAutumn > 0.0 && !snow) lb = dryGrassTint(lb, grassAutumn);
  b = min(mix(lb, haze, w) * (lvl > 0u ? vec3(1.0) : mix(tintB, vec3(1.0), f)), 1.0);
}
void shadeColours(uint packedRamp, float litA, vec3 tintA, float litB, vec3 tintB, bool both, float fog, vec3 haze, float tempC,
                  out vec3 a, out vec3 b) {
  shadeColours(packedRamp, litA, tintA, litB, tintB, both, fog, haze, tempC, 0.0, a, b);
}`;
const GLOW_VS = HAZE_VS + FACE_COLOUR_GLSL;

/**
 * Rim light (rim.ts): the edges of faces seen edge-on, turned toward a sun the eye looks into,
 * light up in the rim colour. uRim: x strength (0: off), y edge power, z backlight power, w sun-side
 * bias; uRimSteps: quantization levels (0: smooth). Faded with the fog.
 */
/**
 * The eye of a view (after uView, uOrthoFar and uCamPos). An orthographic view (the relief
 * inspector) looks along one direction from everywhere, and its uCamPos is the simulator camera
 * the tiles are chosen by, not the eye: nothing seen may depend on where that camera is, or a patch
 * of other light follows it over the ground. toEye: from a point toward the eye (the view's own
 * direction, its vertical exaggeration taken out); eyeDist: how far the eye is for what dims with
 * distance (rel: the point from uCamPos), none in an orthographic view.
 */
const EYE_GLSL = `
vec3 toEye(vec3 wp) {
  return uOrthoFar > 0.0 ? vec3(uView[0][2], uView[1][2] / length(uView[1].xyz), uView[2][2]) : uCamPos - wp;
}
float eyeDist(vec3 rel) { return uOrthoFar > 0.0 ? 0.0 : length(rel); }
`;
const RIM_GLSL = `
uniform vec4 uRim;
uniform float uRimSteps;
uniform vec3 uRimColor;
vec3 rimLight(vec3 n, vec3 wp, float fog) {
  if (uRim.x <= 0.0) return vec3(0.0);
  vec3 v = normalize(toEye(wp));
  float edge = pow(1.0 - min(abs(dot(n, v)), 1.0), uRim.y);
  float back = pow(max(dot(-v, uSunDir), 0.0), uRim.z);
  float side = clamp((dot(n, uSunDir) + uRim.w) / (1.0 + uRim.w), 0.0, 1.0);
  float r = clamp(vDirectSun * uRim.x * edge * back * side, 0.0, 1.0);
  if (uRimSteps > 0.0) r = floor(r * uRimSteps + 0.5) / uRimSteps;
  return uRimColor * r * (1.0 - fog);
}
`;

/**
 * At low sun the reflection stretches across the water along the sun's azimuth.
 * uGlitter strength 0..1 (0: off), uGlitterSun the true sun direction (the world passes' uSunDir is
 * the terrain's light, which leans toward the moon at dusk), uGlitterCore / uGlitterEdge rgb (palette.ts LightUniforms.glitter), uTime s.
 */
const GLITTER_GLSL = `
uniform float uTime;
// x: the dusk glow 0..1 (glitter path), y: 1 open water, 0 frozen (no effects)
uniform vec2 uGlitter;
uniform vec3 uGlitterSun;
uniform vec3 uGlitterCore;
uniform vec3 uGlitterEdge;
float glitterHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
`;


const GLINT_MID = 0.3;
const GLINT_SHEEN = 0.1;
/**
 * Glass (WORLD_FS uGloss, greenhouses): sky sheen up to GLASS_SHEEN_MAX at grazing
 * angles, and the sun's glint in three rings by the cosine
 * between the mirrored view ray and the sun (core, mid, rim): a flat pane mirrors the sun as a spot.
 */
const GLASS_SHEEN_MAX = 0.7;
const GLASS_GLINT = ['0.9995', '0.998', '0.992'] as const;
const GLASS_SUN_GLSL = `
uniform float uSunEmit;
uniform float uWinterSun;
float sunAboveHorizon() {
  return clamp((uGlitterSun.y + 0.01) / 0.05, 0.0, 1.0);
}
vec3 glassSunCore(vec3 glass, float strength) {
  vec3 sun = sunDiscColour(uGlitterSun.y, uWinterSun);
  // A clear reflection core approaches the disc's luminance in both SDR and XDR.
  return linearToSrgb(mix(srgbToLinear(glass), emissionLinear(sun, uSunEmit), 0.90 * strength));
}
`;
const WATER_HASH_GLSL = `
uint waterHash(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v.x ^ v.y ^ v.z;
}
float waterRand(vec2 cell, float salt) {
  return float(waterHash(uvec3(ivec3(ivec2(cell), int(salt)))) & 0xffffu) / 65535.0;
}
`;

const SURFACE_NOISE_GLSL = `
uniform highp sampler2D uEdgeNoise;
// Explicit LOD keeps sampling valid inside material-dependent branches.
vec4 surfaceLayers(vec2 uv, float span, float footprint) {
  float mip = log2(max(1.0, footprint * (${EDGE_NOISE_SIZE}.0 / span)));
  return textureLod(uEdgeNoise, uv, mip) - 0.5;
}
vec2 surfaceNoise(vec2 uv, float span, float footprint) {
  return surfaceLayers(uv, span, footprint).rg;
}
`;

// Reflection masks share the world alpha byte with outlines. Dry outlines use
// 0..120, wet surfaces use 128..159 or 160..191 with rain ripples. Reserve
// the contiguous range below standing water for world-space flow headings.
const LAMP_LENS_ALPHA = 121;
const CLOUD_ALPHA = 122;
const SUN_ALPHA = 123;
const SEA_ALPHA = 127;
// Blended wisps use the low end of the dry outline range. The blend
// constant scales opacity into tags 1..7 without touching the RGB weights.
export const CLOUD_MASK_MAX = 7;
const WATER_ALPHA = 253;

const RAIN_ALPHA = 160;
// At an outlet the current shares the reflection with wind waves.
const FLOW_HEADINGS = 40;
const OUTLET_HEADINGS = 20;
const FLOW_ALPHA = WATER_ALPHA - FLOW_HEADINGS;
const OUTLET_ALPHA = FLOW_ALPHA - OUTLET_HEADINGS;

const DRY_OUTLINE_GLSL = `
uniform vec2 uWetness;
float outlineAlpha(float weight) {
  if (uWetness.y <= 0.0 || weight <= 0.0) return weight;
  return max(${CLOUD_MASK_MAX + 1}.0, 120.0 * weight) / 255.0;
}
`;

/**
 * The water surface (WORLD_FS water faces and SKY_FS base sea). The wave normals
 * steer both skylight and direct reflections. Filter out unresolved wavelengths
 * before computing the reflection to avoid moire at grazing angles.
 */
const WATER_SLOPE_GLSL = `
${SURFACE_NOISE_GLSL}
// XY is downwind in world XZ. The unresolved normal distribution widens
// with wind speed, even when the waves themselves are smaller than a pixel.
uniform vec3 uWaterWind;
float waterChop() { return smoothstep(0.0, 10.0, uWaterWind.z); }
mat2 waveAxes() {
  vec2 w = uWaterWind.xy;
  return mat2(w, -w.y, w.x);
}
// Crossing wave trains with spatially varying phase. A long straight sine
// wave reads as a row of identical bright bars in an aerial reflection.
vec2 waterSlope(vec2 p, float fp) {
  mat2 axes = waveAxes();
  vec2 q = p * axes;
  float t = uTime * (0.8 + 0.06 * min(uWaterWind.z, 12.0));
  float a = surfaceNoise((q - vec2(4.0, 0.3) * t) * vec2(1.0, 0.56) / 1024.0, 1024.0, fp).r;
  float b = surfaceNoise((q.yx - vec2(1.3, 2.6) * t) / 512.0, 512.0, fp).r;
  vec2 g = vec2(a, b) * 0.12;
  if (fp < 6.0) {
    vec2 front = vec2(q.x + a * 3.0 - 1.6 * t, q.y + b * 2.0);
    float crest = surfaceNoise(front * vec2(1.0, 0.32) / 128.0, 128.0, fp).r;
    float crossSea = surfaceNoise((q.yx - vec2(0.5, 1.1) * t) / 80.0, 80.0, fp).r;
    g += vec2(crest, crossSea) * 0.22 * (1.0 - smoothstep(1.0, 6.0, fp));
    if (fp < 0.8) {
      vec2 cap = (front + vec2(1.04, -0.11) * t) * vec2(1.0, 0.30);
      g += vec2(surfaceNoise(cap / 18.0, 18.0, fp).r, surfaceNoise(cap.yx / 12.0, 12.0, fp).r)
        * 0.24 * (1.0 - smoothstep(0.15, 0.8, fp));
    }
  }
  return axes * g * (0.78 + 0.90 * waterChop());
}
// Two overlapping phases keep advection local. At a bend, a small heading
// difference can only shift the pattern by a fraction of a metre, even hours in.
vec2 channelWaves(vec2 p, float fp, vec2 flow, float clock) {
  // Start each new phase on a different patch of the noise texture.
  p += mod(floor(clock), 128.0) * vec2(7.37, -5.13);
  vec2 travel = flow * (4.0 * 1.04 * (fract(clock) - 0.5));
  vec2 slope = vec2(surfaceNoise((p - travel) / 96.0, 96.0, fp).r,
                    surfaceNoise((p.yx - 0.90 * travel.yx) / 64.0, 64.0, fp).r) * 0.21;
  if (fp < 0.8) {
    vec2 fine = p - 1.09 * travel;
    slope += vec2(surfaceNoise(fine / 18.0, 18.0, fp).r, surfaceNoise(fine.yx / 12.0, 12.0, fp).r)
           * 0.24 * (1.0 - smoothstep(0.15, 0.8, fp));
  }
  return slope;
}
vec2 surfaceSlope(vec2 p, float fp, vec3 flow) {
  if (flow.z <= 0.0) return waterSlope(p, fp);
  // Drift just behind the 1.15 m/s river surface. Each phase resets at zero weight.
  float phase = uTime * 0.25;
  float w = smoothstep(0.0, 0.5, abs(fract(phase) - 0.5));
  vec2 a = channelWaves(p, fp, flow.xy, phase);
  vec2 b = channelWaves(p, fp, flow.xy, phase + 0.5);
  vec2 slope = mix(a, b, w) * (0.86 + 0.65 * waterChop());
  if (flow.z < 1.0) slope = mix(waterSlope(p, fp), slope, flow.z);
  return slope;
}
vec2 mirrorSlope(vec2 p, float fp, float mask) {
  vec3 flow = vec3(0.0);
  if (mask >= ${OUTLET_ALPHA}.0 && mask < ${WATER_ALPHA}.0) {
    bool outlet = mask < ${FLOW_ALPHA}.0;
    float angle = outlet ? (mask - ${OUTLET_ALPHA}.0) * ${2 * Math.PI / OUTLET_HEADINGS}
                         : (mask - ${FLOW_ALPHA}.0) * ${2 * Math.PI / FLOW_HEADINGS};
    flow = vec3(cos(angle), sin(angle), outlet ? 0.5 : 1.0);
  }
  return 0.11 * surfaceSlope(p, fp, flow);
}
`;
const WATER_GLSL = `
${WATER_HASH_GLSL}${WATER_SLOPE_GLSL}
uniform vec2 uWaterPatternAxes;
uniform vec2 uWaterPatternPhase[4];
// Sample a succession of world-space scales. Blend between adjacent
// octaves as the projected pixel grows, keeping glints attached to the water.
float glintFacets(vec2 q, float fp) {
  float level = clamp(log2(max(fp, 0.04) * 16.0), 0.0, 10.0);
  float span = 4.0 * exp2(floor(level));
  vec2 uv = q * vec2(1.15, 0.68) - vec2(0.72, 0.11) * uTime;
  float a = surfaceNoise(uv / span, span, 0.65 * fp).r;
  float b = surfaceNoise(uv / (2.0 * span), 2.0 * span, 0.65 * fp).r;
  return mix(a, b, smoothstep(0.0, 1.0, fract(level)));
}
#if defined(GROUND_TRANSITIONS) && !defined(NO_WATER)
vec3 poolInterior(vec3 c, vec3 d, vec3 n, float fp, float sun);
#endif
vec3 waterSurface(vec3 d, vec2 p, vec4 jac, vec3 c, vec3 sky, bool pool, float shore, float visibility, vec3 flow) {
  if (uGlitter.y <= 0.0 || d.y >= 0.0) return c;
  float fp = max(length(abs(jac.xy) + abs(jac.zw)), 1e-3);
  float footprint = max(sqrt(abs(jac.x * jac.w - jac.y * jac.z)), 1e-3);
  vec2 g = surfaceSlope(p, fp, flow) * (pool ? 0.60 : 1.0);
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 r = reflect(d, n);
  r.y = abs(r.y);
  vec3 sun = uGlitterSun;
  float day = smoothstep(-0.04, 0.30, sun.y);
  float dusk = uGlitter.x * smoothstep(-0.12, -0.02, sun.y);
  float wind = waterChop();
  vec2 q = p * waveAxes();
  float band = 0.0, streak = 0.0;
  if (pool) {
#if defined(GROUND_TRANSITIONS) && !defined(NO_WATER)
    c = poolInterior(c, d, n, fp, day * visibility * uDirect.x);
#endif
  } else {
    // Keep sediment and shoals in the same frame in the sea backdrop and in mesh tiles.
    vec2 axis = uWaterPatternAxes;
    vec2 fixedPos = mat2(axis, -axis.y, axis.x) * p;
    vec2 fixedWindPos = fixedPos * waveAxes();
    const float driftM = ${WATER_PATTERN.driftM}.0;
    const float bandM = ${WATER_PATTERN.bandM}.0;
    const float streakM = ${WATER_PATTERN.streakM}.0;
    float drift = surfaceNoise(fixedPos / driftM + uWaterPatternPhase[0], driftM, fp).r;
    band = surfaceNoise((fixedWindPos * vec2(${WATER_PATTERN.bandStretch}, 1.0) + 240.0 * drift) / bandM
                        + uWaterPatternPhase[1], bandM, fp).r;
    streak = surfaceNoise(fixedWindPos * vec2(${WATER_PATTERN.streakStretch}, 1.0) / streakM
                          + uWaterPatternPhase[2], streakM, fp).r;
    float current = clamp(0.68 * drift + 0.24 * band + 0.08 * streak, -0.5, 0.5);
    float shelf = 0.0;
    if (shore < 1.0) {
      const float shoalM = ${WATER_PATTERN.shoalM}.0;
      float shoal = surfaceNoise(fixedPos / shoalM + uWaterPatternPhase[3], shoalM, fp).r;
      float width = 0.40 + 0.70 * band + 0.28 * streak + 0.32 * shoal;
      shelf = 1.0 - smoothstep(0.0, clamp(width, 0.12, 0.98), shore);
    }
    float silt = smoothstep(0.015, 0.21, current + 0.08 * shelf);
    vec3 deep = mix(vec3(0.66, 0.88, 1.04), vec3(0.94, 0.96, 1.11), smoothstep(0.5, 0.95, -d.y));
    vec3 body = c * deep * (1.0 + 0.30 * current);
    body = mix(body, c.b * vec3(0.52, 0.98, 0.94), 0.84 * silt);
    // A sandy bed contributes most near the waterline and disappears
    // quickly at grazing angles as the underwater optical path grows.
    vec3 shallows = c.b * vec3(0.30, 1.29, 1.23);
    shallows += c.b * vec3(0.54, 0.23, 0.07) * (shelf * shelf);
    shallows = mix(shallows, c.b * vec3(0.62, 0.93, 0.90), wind * 0.85);
    body = mix(body, shallows, shelf * smoothstep(0.04, 0.74, -d.y));
    c = mix(c, body, day);
  }
  float facet = dot(g, vec2(1.3, -1.1));
  if (flow.z < 1.0) facet = mix(glintFacets(q, footprint), facet, flow.z);
  c *= 1.0 + 0.36 * dot(g, vec2(0.6, 0.8)) + (0.11 + 0.13 * wind) * facet;
  // Short wind waves tilt the sky reflection most in the foreground.
  float resolved = wind * (1.0 - smoothstep(0.08, 0.85, fp));
  float facing = clamp(mix(-d.y, dot(-d, n), 0.48 + 0.5 * resolved) + 0.26 * resolved * facet, 0.0, 1.0);
  float fres = pow(1.0 - facing, 4.0);
  vec3 dome = skyGradient(r.y);
  vec3 reflected = mix(sky, dome, smoothstep(0.0, 0.55, r.y));
  c = mix(c, reflected, 0.034 + ${WATER_SKY_MIRROR.toFixed(2)} * fres * (0.86 + 0.26 * band));
  if (dusk > 0.0) {
    // At grazing angles reflect the directional horizon, including the gold
    // band around the sun, instead of painting the whole sea the same hue.
    float toward = max(0.0, dot(r.xz, sun.xz));
    float gold = exp(-6.0 * (1.0 - toward) - 4.0 * r.y);
    vec3 horizon = mix(sky, uGlitterCore * vec3(1.0, 0.82, 0.54), gold);
    c = mix(c, mix(dome * 0.8, horizon, uClearDusk * fres), 0.65 * dusk);
  }

  // The half-vector gives the slope a facet needs to reflect the light.
  // Its probability replaces isolated white dots and a circular sun spot.
  float sunUp = smoothstep(-0.02, 0.04, sun.y);
  vec3 src = sunUp > 0.0 ? sun : uMoon;
  float power = sunUp > 0.0 ? sunUp * uDirect.x * visibility : uDirect.y * 0.44;
  if (power > 0.0 && src.y > -0.02) {
    vec3 h = src - d;
    vec2 required = -h.xz / max(h.y, 0.04);
    vec2 delta = required - g * (0.70 + 0.25 * wind);
    float rough = (0.068 + 0.042 * wind) * (1.0 + band * 0.38 + streak * 0.16);
    vec2 axis = src.xz / max(length(src.xz), 0.001);
    float across = dot(delta, vec2(-axis.y, axis.x));
    float error = (dot(delta, delta) + 0.48 * across * across) / (rough * rough);
    if (error < 28.0) {
      float streaks = clamp(1.0 + 4.2 * facet, 0.04, 3.0);
      float core = exp(-0.50 * error);
      float halo = exp(-0.14 * error);
      float peak = sunUp > 0.0 ? 6.0 - 2.0 * wind : 2.0;
      float radiance = power * (peak * core * streaks + 0.25 * halo);
      vec3 hot = sunUp > 0.0 ? mix(vec3(1.0, 0.99, 0.98), uGlitterCore, dusk) : vec3(0.82, 0.88, 1.0);
      c = mix(c, hot, 1.0 - exp(-radiance));
    }
  }
  if (dusk > 0.0 && sun.y > -0.02) {
    float across = dot(r.xz, vec2(-sun.z, sun.x));
    float along = r.y - max(sun.y, 0.0);
    float path = exp(-480.0 * across * across - 12.0 * along * along);
    float gain = dusk * sunUp * max(0.0, dot(r.xz, sun.xz)) * visibility * uDirect.x;
    c = mix(c, mix(uGlitterEdge, uGlitterCore, path), gain * path * 0.8);
  }
  return c;
}
`;

/**
 * Depth. With REVERSED_Z (renderer: EXT_clip_control 0..1 clip depth, a float depth buffer cleared
 * to 0, GREATER) the vertex shader writes it (ORTHO_VS depthZ): REVERSED_NEAR / w in perspective,
 * as fine as the log depth from the near plane to the horizon, linear and reversed in orthographic
 * views; the fragment shader leaves it alone, so the GPU can skip hidden fragments (a shader that
 * writes gl_FragDepth turns that off: every covered pixel of every face was shaded). Without the
 * extension: a log depth written per fragment, as before.
 */
const LOG_DEPTH_FS = `
in float vLogW;
// orthographic views (see ORTHO_VS) are all far from the eye, where the logarithm is at its
// coarsest (decimetres): their depth is linear between the planes instead
uniform highp float uOrthoFar;
void writeLogDepth() {
#ifndef REVERSED_Z
  gl_FragDepth = uOrthoFar > 0.0 ? (vLogW - 1.0) / uOrthoFar : log2(vLogW) / log2(${DEPTH_FAR.toFixed(1)} + 1.0);
#endif
}
`;

/**
 * Tile placement: meshes are built in the ENU frame of their tile centre; uOffset.xyz is that
 * centre in the world (origin ENU) and uOffset.w the yaw of the tile frame in it (meridian
 * convergence, see frameYaw). Without the turn neighbouring tiles' edges drift apart.
 */
const PLACE_VS = `
vec3 toWorldDir(vec3 p) {
  float c = cos(uOffset.w), s = sin(uOffset.w);
  return vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
}
vec3 toWorld(vec3 p) { return toWorldDir(p) + uOffset.xyz; }
`;

/**
 * Orthographic views (terrain overview tool): w is 1 there, so the depth comes from clip z of a
 * projection whose near plane is 0 and far plane uOrthoFar. 0 = perspective.
 */
const ORTHO_VS = `
uniform highp float uOrthoFar;
float logW(vec4 clip) { return 1.0 + (uOrthoFar > 0.0 ? (clip.z * 0.5 + 0.5) * uOrthoFar : max(clip.w, 0.0)); }
// clip z for the depth test (see LOG_DEPTH_FS): the projection's own without REVERSED_Z
float depthZ(vec4 clip) {
#ifdef REVERSED_Z
  return uOrthoFar > 0.0 ? 0.5 - 0.5 * clip.z : ${REVERSED_NEAR.toFixed(2)};
#else
  return clip.z;
#endif
}
`;

const glslRgb = (c: RGB) => `vec3(${c.map((v) => (v / 255).toFixed(3)).join(', ')})`;
const WIN_HASH = `
uint winHash(uint x) {
  x ^= x >> 16u; x *= 0x7feb352du;
  x ^= x >> 15u; x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}
`;
const GLASS_TINT = `
// an edge's glass tint: cool blue, neutral grey, green, bronze or dark
vec3 glassTint(uint seed) {
  uint t = winHash(seed * 17u + 9u) % 5u;
  return t == 0u ? vec3(0.38, 0.44, 0.56) : t == 1u ? vec3(0.42, 0.44, 0.47) : t == 2u ? vec3(0.37, 0.46, 0.45)
    : t == 3u ? vec3(0.46, 0.41, 0.36) : vec3(0.3, 0.33, 0.38);
}
`;

/**
 * Lit window colours and their dimming with distance (palette.ts WINDOW_LIGHT, windowLightColour,
 * windowFade), for the near facades (WORLD_FS) and the far building dots (POINTS_VS).
 */
const WINDOW_LIGHT_GLSL = `
const vec3 FIXED_WINDOW_LIGHT = ${glslRgb(WINDOW_LIGHT.FIXED)};
const float FIXED_WINDOW_INTENSITIES[${WINDOW_LIGHT.FIXED_INTENSITIES.length}] = float[${WINDOW_LIGHT.FIXED_INTENSITIES.length}](${WINDOW_LIGHT.FIXED_INTENSITIES.map((gain) => gain.toFixed(2)).join(', ')});
${WIN_HASH}
float winRand(uint x) { return float(winHash(x)) / 4294967296.0; }
float fixedWindowIntensity(uint seed) {
  return FIXED_WINDOW_INTENSITIES[winHash(seed ^ 0xa511e9b3u) % ${WINDOW_LIGHT.FIXED_INTENSITIES.length}u];
}
vec3 kelvinRgb(float k) {
  float t = k / 100.0;
  return vec3(1.0, clamp((99.4708025861 * log(t) - 161.1195681661) / 255.0, 0.0, 1.0),
    t <= 19.0 ? 0.0 : clamp((138.5177312231 * log(t - 10.0) - 305.0447927307) / 255.0, 0.0, 1.0));
}
vec3 windowLightColour(float t, float kMin) {
  float rare = ${WINDOW_LIGHT.RARE_SHARE.toFixed(4)};
  if (t < rare) return ${glslRgb(WINDOW_LIGHT.YELLOW)};
  if (t < 2.0 * rare) return ${glslRgb(WINDOW_LIGHT.ORANGE)};
  if (t < 3.0 * rare) return ${glslRgb(WINDOW_LIGHT.BLUE)};
  if (t < 4.0 * rare) return ${glslRgb(WINDOW_LIGHT.GREEN)};
  float u = (t - 4.0 * rare) / (1.0 - 4.0 * rare);
  return kelvinRgb(mix(kMin, ${WINDOW_LIGHT.KELVIN_MAX.toFixed(1)}, u));
}
float windowFade(float d) {
  return ${WINDOW_LIGHT.FADE_MIN.toFixed(3)} + ${(1 - WINDOW_LIGHT.FADE_MIN).toFixed(3)} / (1.0 + max(d, 0.0) / ${WINDOW_LIGHT.FADE_HALF_M.toFixed(1)});
}
// Apply distance and fog to the visible light, including on SDR where the emission gain is 1.
vec3 windowGlow(vec3 c, float g, float d, float fog) {
  return mix(uHaze, emitLight(c, g), windowFade(d) * (1.0 - 0.5 * fog));
}
vec3 fixedWindowGlow(float intensity, float g, float d, float fog) {
  vec3 light = srgbToLinear(FIXED_WINDOW_LIGHT) * (min(g, ${WINDOW_LIGHT.FIXED_HDR_GAIN.toFixed(1)}) * intensity);
  return windowGlow(linearToSrgb(light), 1.0, d, fog);
}
`;

/**
 * Windows on the near building facades (WORLD_FS; building-mesher BuildingMeshData.windows). Each
 * wall edge is cut into slots every WINDOWS.SPACING_M and floors every WINDOWS.FLOOR_M (both
 * stretched to fit); a pane sits in each, a little above the middle of the floor. A pane never gets
 * smaller than about a pixel (fw: the metres one pixel spans along u and v), so far windows do not
 * flicker away. By day panes are dark glass in the wall's light; at night (uWindows 2) the slot's
 * hash lights uLitShare of them (palette.ts litShare by the hour; ALL_NIGHT_SHARE on hospitals and
 * supermarkets) in the WINDOW_LIGHT colours (mostly 2700-5000 K, rarely yellow, orange, pale blue or
 * green; 1 in 2000 a red-violet grow lamp lit all night), like the far building dots, dimmer the farther from the eye.
 *
 * The edge code (edge.z) carries a building-mesher FACADE style above its seed: on a balconied edge
 * some slot columns (by the slot's hash, the same on every floor) carry balconies from the first
 * floor up — glazed (a parapet panel under a lighter glazing with mullions) or open (a railing in
 * front of a dark recess with the balcony door, which lights like a window). A building of two floors
 * (FACADE_UNIFORM) has every window alike: no floor refitted, no window changed by its owner, and the
 * ground floor's windows as the upper floor's unless it keeps its shop windows (FACADE_SHOPS, which
 * also puts them on a building of one floor: supermarkets, malls, newer retail and commercial). On
 * FACADE_PANORAMIC the plain windows are panoramic: nearly the floor's height and the slot's width.
 *
 * Above its wall height (edge.y) a facade carries its architectural style (palette.ts FACADE_PROFILE_M,
 * arch-styles ARCH_PROFILES): archWall paints the wall (rusticated courses from the ground, quoins at the
 * edge's ends, pilaster strips between the window columns) and archWindow the windows (the head: flat,
 * segmental, round, pointed, horseshoe or a ribbon along the floor; a surround, a cornice bar over it or a
 * keystone, a dark reveal; T, 6/6, transom or strip glazing). A styled facade keeps its ground floor's
 * windows unless it has shop windows (FACADE_SHOPS). Balcony finishes use the wall's base colour
 * before material textures and architectural detailing. Fine lines show only where they are about
 * a pixel wide or more.
 * Returns true on a lit pane.
 */
const WINDOW_GLSL = `${WINDOW_LIGHT_GLSL}
// the facade at this fragment (WORLD_FS main): unit view ray from the eye, the face's normal toward the eye
vec3 gWinD;
vec3 gWinN;
vec3 gWinRef;
float gWinSun;
${GLASS_TINT}
vec3 glassEnvironment(float up) {
  return mix(uHaze * 0.38, skyGradient(up), smoothstep(-0.18, 0.14, up));
}
// Each pane reflects a different elevation of the sky. The pane leans a
// little its own way (by r), so a facade flashes window by window, not all at once
vec3 glassShine(vec3 g, float r, float fog) {
  vec3 up = vec3(0.0, 1.0, 0.0);
  vec3 t = cross(up, gWinN);
  t = dot(t, t) > 1e-6 ? normalize(t) : vec3(1.0, 0.0, 0.0);
  vec3 n = normalize(gWinN + t * (fract(r * 31.0) - 0.5) * 0.06 + up * (fract(r * 53.0) - 0.5) * 0.06);
  float fres = pow(1.0 - clamp(dot(-gWinD, n), 0.0, 1.0), 4.0);
  vec3 reflected = reflect(gWinD, n);
  vec3 sky = glassEnvironment(reflected.y);
  g = mix(g, sky, (0.09 + 0.56 * fres) * (1.0 - fog));
  float sunlight = sunAboveHorizon() * gWinSun;
  float power = sunlight * (1.0 - fog);
  if (power > 0.0) {
    float m = max(dot(reflected, uGlitterSun), 0.0);
    float spot = pow(m, 300.0) * power;
    float sheen = pow(m, 30.0) * power;
    if (spot > 0.35) g = glassSunCore(g, sunlight);
    else if (spot > 0.08) g = mix(g, uGlitterCore, ${GLINT_MID});
    else if (sheen > 0.25) g = mix(g, uGlitterCore, ${GLINT_SHEEN});
  }
  return g;
}
// a pane's glass: the lit white of the wall's light in the edge's tint, a little lighter or darker per
// pane, with its reflections; into the wall's colour with the fog
vec3 paneGlass(vec3 wall, uint seed, float r, float fog) {
  vec3 g = gWinRef * glassTint(seed) * (0.92 + 0.16 * fract(r * 97.0));
  return mix(glassShine(g, r, fog), wall, fog);
}
// an edge's window frames: colour (white, anthracite, brown, wood, silver), bar width, and the bars
// across the pane (none, a mullion, a mullion and a transom)
vec3 frameColour(uint fs) {
  uint t = (fs >> 2u) % 5u;
  return t == 0u ? vec3(0.92) : t == 1u ? vec3(0.25, 0.26, 0.28) : t == 2u ? vec3(0.36, 0.25, 0.17)
    : t == 3u ? vec3(0.56, 0.39, 0.23) : vec3(0.64, 0.65, 0.67);
}
// the ground floor of a building of two floors and more (windowAt)
bool groundFloorAt(inout vec3 c, float du, float dv, float k, float cw, float fh, vec2 uv, vec3 edge, uint seed, bool resid, bool allNight, bool fixedLight, uint slotSeed, vec2 fw, float fog) {
  // rare pastel signs over the shop windows of residential buildings
  if (resid && winRand(seed ^ winHash(uint(k) + 0x51u)) < 0.14) {
    float sw = max(min(0.36 * cw, 1.6), 0.6 * fw.x);
    if (abs(du) < sw && dv > 0.86 * fh && dv < 0.97 * fh) {
      vec3 pastel = 0.74 + 0.26 * cos(6.2832 * (winRand(seed + uint(k) * 13u) + vec3(0.0, 0.33, 0.67)));
      c = gWinRef * mix(pastel, vec3(1.0), fog);
      return false;
    }
  }
  // shops are lit more often than flats, mostly white; they close at night with the flats going dark
  float open = allNight ? 0.85 * uLitFade : 0.5 * uLitShare / ${WINDOWS.LIT_SHARE.toFixed(2)};
  float r = winRand(slotSeed);
  bool lit = uWindows == 2 && r < open;
  vec3 shop = vec3(0.0);
  if (lit) {
    shop = fixedLight ? fixedWindowGlow(fixedWindowIntensity(slotSeed), uWinEmit, eyeDist(vRay), fog)
      : windowGlow(windowLightColour(r / max(open, 1e-6), ${WINDOW_LIGHT.KELVIN_COOL_MIN.toFixed(1)}), uWinEmit, eyeDist(vRay), fog);
  }
  vec3 glass = paneGlass(c, seed, r, fog);
  if (winRand(seed * 5u + 11u) < (resid ? 0.15 : 0.4)) {
    // the whole floor glazed along the edge, mullions every half slot
    if (dv < 0.06 * fh || dv > 0.84 * fh || uv.x < 0.25 || uv.x > edge.x - 0.25) return false;
    float m = abs(fract(uv.x / (0.5 * cw) + 0.5) - 0.5) * 0.5 * cw;
    if (fw.x < 0.25 && m < 0.05) { c *= mix(vec3(0.6), vec3(1.0), fog); return false; }
    if (lit) { c = shop; return true; }
    c = glass;
    return false;
  }
  // shop windows: wider and taller than the windows above
  float hw = min(max(min(1.25, 0.4 * cw), 0.6 * fw.x), 0.46 * cw);
  if (abs(du) > hw || dv < 0.12 * fh || dv > 0.8 * fh) return false;
  if (lit) { c = shop; return true; }
  c = glass;
  return false;
}
${ARCH_GLSL}
// the style's detail colour on this wall, into the wall's with the fog
vec3 archTrim(uint prof, vec3 c, float fog) {
  vec3 t = ARCH_TRIM[prof];
  return t.x < 0.0 ? min(c * 1.18, vec3(1.0)) : mix(gWinRef * t, c, fog);
}
// inside an opening centred on x = 0, y = 0 (metres), hw × hh its half box, grown by e: a flat, segmental,
// round, pointed (equilateral) or horseshoe head (arch-styles HEAD)
bool paneIn(float x, float y, float hw, float hh, uint head, float e) {
  float w = hw + e, top = hh + e;
  if (y < -hh - e || w <= 0.0) return false;
  if (head == 4u) {
    float R = 1.15 * w, cy = top - R;
    if (y < cy - sqrt(R * R - w * w)) return abs(x) < w;
    return x * x + (y - cy) * (y - cy) < R * R;
  }
  if (abs(x) > w || y > top) return false;
  if (head == 1u) {
    float rise = 0.3 * w, R = (w * w + rise * rise) / (2.0 * rise), cy = top - R;
    return y < top - rise || x * x + (y - cy) * (y - cy) < R * R;
  }
  if (head == 2u) {
    float cy = top - w;
    return y < cy || x * x + (y - cy) * (y - cy) < w * w;
  }
  if (head == 3u) {
    float sy = top - 1.732 * w, d = y - sy;
    return y < sy || ((x + w) * (x + w) + d * d < 4.0 * w * w && (x - w) * (x - w) + d * d < 4.0 * w * w);
  }
  return true;
}
// a style's wall paint (archWall in windowAt's comment); len the edge's length, slots of cw metres
void archWall(inout vec3 c, uint prof, vec2 uv, float len, float fh, float cw, float slots, vec2 fw, float fog) {
  uint bits = ARCH_BITS[prof];
  float course = 0.5;
  float row = floor(uv.y / course);
  float gy = abs(fract(uv.y / course + 0.5) - 0.5) * course;
  bool lines = 0.05 > 0.7 * fw.y;
  if ((bits & 1u) != 0u) {
    // quoins: long and short blocks in turn at both ends of the edge
    float qw = mod(row, 2.0) < 0.5 ? 0.9 : 0.55;
    if (min(uv.x, len - uv.x) < qw && qw > 2.0 * fw.x) {
      c = lines && gy < 0.02 ? c * mix(vec3(0.75), vec3(1.0), fog) : archTrim(prof, c, fog);
      return;
    }
  }
  if (uv.y < ARCH_RUST[prof] * fh) {
    // rusticated courses, their blocks staggered, a little darker than the wall
    c *= mix(vec3(0.93), vec3(1.0), fog);
    float bl = 1.2;
    float gx = abs(fract(uv.x / bl + 0.5 * mod(row, 2.0) + 0.5) - 0.5) * bl;
    if (lines && (gy < 0.025 || (gx < 0.02 && 0.04 > 0.7 * fw.x))) c *= mix(vec3(0.72), vec3(1.0), fog);
    return;
  }
  if ((bits & 2u) != 0u && slots >= 2.0 && 0.3 > 1.5 * fw.x) {
    // pilaster strips on the slot boundaries (the edge's ends too), lit on one side, shadowed on the other
    float d = (fract(uv.x / cw + 0.5) - 0.5) * cw;
    if (abs(d) < 0.3) c = d > 0.25 && 0.04 > 0.7 * fw.x ? c * mix(vec3(0.8), vec3(1.0), fog) : mix(min(c * 1.08, vec3(1.0)), c, fog);
  }
}
// a style's window in its slot (archWindow in windowAt's comment); du, dv: from the slot's centre and the floor's base
bool archWindow(inout vec3 c, uint prof, float du, float dv, float fh, float cw, float k, float f, float ux, float len, uint seed, uint ws, bool lit, vec3 light, vec3 glass, vec2 fw, float fog) {
  uint head = ARCH_HEAD[prof];
  uint frame = ARCH_FRAME[prof];
  uint bits = ARCH_BITS[prof];
  float hw = min(max(min(ARCH_W[prof], 0.42 * cw), 0.6 * fw.x), 0.45 * cw);
  float hh = min(max(min(ARCH_H[prof], 0.38 * fh), 0.6 * fw.y), 0.45 * fh);
  if ((bits & 4u) != 0u) {
    // each window column its own head and width: flat, segmental or round
    float rv = winRand(seed * 3u + winHash(uint(k) + 0x77u));
    head = uint(rv * 3.0);
    hw = min(hw * (0.75 + 0.5 * fract(rv * 7.0)), 0.45 * cw);
  }
  // a surround changing floor by floor: plain, under a cornice bar, with a keystone
  if ((bits & 8u) != 0u) frame = 1u + uint(mod(f, 3.0));
  float dy = dv - 0.55 * fh;
  vec3 fc = mix(gWinRef * (ARCH_TRIM[prof].x < 0.0 ? vec3(0.27, 0.28, 0.3) : ARCH_TRIM[prof]), c, fog);
  if (head == 5u) {
    // a ribbon along the floor, mullions about every 1.3 m
    if (abs(dy) > hh || ux < 0.3 || ux > len - 0.3) return false;
    float m = cw / max(1.0, floor(cw / 1.3 + 0.5));
    float d = abs(fract(ux / m + 0.5) - 0.5) * m;
    if (0.05 > 0.7 * max(fw.x, fw.y) && (d < 0.025 || hh - abs(dy) < 0.05)) { c = fc; return false; }
    if (lit) { c = light; return true; }
    c = glass;
    return false;
  }
  float s = 0.14;
  bool trims = s > 0.7 * max(fw.x, fw.y);
  if (!paneIn(du, dy, hw, hh, head, 0.0)) {
    if (!trims || frame == 0u) return false;
    if (frame == 2u) {
      // the cornice bar over the surround, a shadow line under it
      float y = dy - (hh + s);
      if (abs(du) < hw + s + 0.12 && y > 0.0 && y < 0.2) { c = y < 0.04 ? c * mix(vec3(0.7), vec3(1.0), fog) : archTrim(prof, c, fog); return false; }
    }
    if (frame == 3u) {
      // a keystone wedge over the head
      float y = dy - (hh + s - 0.06);
      if (y > 0.0 && y < 0.28 && abs(du) < 0.1 + 0.07 * y / 0.28) { c = archTrim(prof, c, fog); return false; }
    }
    if (paneIn(du, dy, hw, hh, head, frame == 4u ? 0.12 : s)) c = frame == 4u ? c * mix(vec3(0.5), vec3(1.0), fog) : archTrim(prof, c, fog);
    return false;
  }
  // the frame round the pane and the bars across it, where they are about a pixel wide or more
  float bar = 0.05;
  float px = max(fw.x, fw.y);
  if (bar > 0.7 * px) {
    uint g = ARCH_GLAZE[prof];
    float y0 = dy + hh, H = 2.0 * hh;
    bool fine = 0.6 * bar > 0.7 * px;
    bool on = !paneIn(du, dy, hw, hh, head, -bar);
    if (g == 1u) on = on || (hw > 0.3 && abs(du) < 0.5 * bar) || abs(y0 - 0.66 * H) < 0.5 * bar;
    else if (g == 2u) on = on || abs(y0 - 0.5 * H) < 0.5 * bar
      || (fine && (abs(abs(du) - hw / 3.0) < 0.3 * bar || abs(fract(y0 / (H / 6.0) + 0.5) - 0.5) * (H / 6.0) < 0.3 * bar));
    else if (g == 3u) {
      float t = 0.68 * H;
      on = on || abs(y0 - t) < 0.5 * bar || (y0 < t && abs(du) < 0.5 * bar)
        || (fine && y0 > t && (abs(fract(du / (0.5 * hw) + 0.5) - 0.5) * 0.5 * hw < 0.3 * bar || abs(fract((y0 - t) / (0.5 * (H - t)) + 0.5) - 0.5) * 0.5 * (H - t) < 0.3 * bar));
    }
    else if (g == 4u) on = on || abs(du) < 0.5 * bar || (fine && abs(fract(y0 / 0.26 + 0.5) - 0.5) * 0.26 < 0.3 * bar);
    else {
      uint fs = winHash(ws * 13u + 5u);
      uint bars = (fs >> 5u) % 3u;
      on = on || (bars >= 1u && hw > 0.45 && abs(du) < 0.5 * bar) || (bars == 2u && abs(dy - 0.33 * hh) < 0.5 * bar);
      if (ARCH_TRIM[prof].x < 0.0) fc = mix(gWinRef * frameColour(fs), c, fog);
    }
    if (on) { c = fc; return false; }
  }
  if (lit) { c = light; return true; }
  c = glass;
  return false;
}
/** an open deck of a car park (palette DECKS); true where its lamps light it */
bool deckAt(inout vec3 c, float x, float dv, float fh, float len, vec2 fw, float fog) {
  float sill = ${DECKS.SILL.toFixed(2)} * fh, head = fh - ${DECKS.SLAB_M.toFixed(2)};
  if (dv < sill || dv > head) return false;
  float bay = len / max(1.0, ceil(len / ${DECKS.SPACING_M.toFixed(1)}));
  if (abs(fract(x / bay + 0.5) - 0.5) * bay < max(0.5 * ${DECKS.POST_M.toFixed(2)}, 0.5 * fw.x)) return false;
  if (uWindows == 2 && uLitFade > 0.0) {
    // the lamps under the ceiling: brightest there, dimmer down to the parapet
    float k = ${DECKS.LAMP.toFixed(2)} * mix(${DECKS.LAMP_LOW.toFixed(2)}, 1.0, smoothstep(sill, head, dv)) * uLitFade;
    // (windowGlow brings a window's colour to full brightness: the lamps' dimmer light scales its result)
    c = windowGlow(FIXED_WINDOW_LIGHT, uWinEmit, eyeDist(vRay), fog) * k;
    return true;
  }
  c *= mix(vec3(${DECKS.SHADE.toFixed(2)}), vec3(1.0), fog);
  return false;
}
bool windowAt(inout vec3 c, vec3 wallBase, vec2 uv, vec3 edge, vec2 fw, float fog) {
  // the style above the wall height (FACADE_PROFILE_M)
  uint prof = uint(edge.y / ${FACADE_PROFILE_M.toFixed(1)});
  float wallH = edge.y - float(prof) * ${FACADE_PROFILE_M.toFixed(1)};
  float floors = max(1.0, floor(wallH / ${WINDOWS.FLOOR_M.toFixed(1)}));
  float fh = wallH / floors;
  float f = floor(uv.y / fh);
  float slots = max(1.0, floor(edge.x / ${WINDOWS.SPACING_M.toFixed(1)}));
  float cw = edge.x / slots;
  if (prof > 0u) archWall(c, prof, uv, edge.x, fh, cw, slots, fw, fog);
  if (uv.y < 0.0 || f >= floors) return false;
  float k = clamp(floor(uv.x / cw), 0.0, slots - 1.0);
  // Convert through a signed integer to preserve the low bits when the colour flag sets the sign.
  uint code = uint(int(edge.z));
  bool fixedLight = edge.z < 0.0;
  uint seed = code & ${(1 << FACADE_SEED_BITS) - 1}u;
  uint style = (code >> ${FACADE_SEED_BITS}u) & 3u;
  bool resid = (code & ${FACADE_RESIDENTIAL}u) != 0u;
  bool blind = (code & ${FACADE_BLIND}u) != 0u;
  bool allNight = (code & ${FACADE_ALL_NIGHT}u) != 0u;
  bool alike = (code & ${FACADE_UNIFORM}u) != 0u;
  bool pano = (code & ${FACADE_PANORAMIC}u) != 0u;
  float du = uv.x - (k + 0.5) * cw;
  float dv = uv.y - f * fh;
  // a car park: open decks all along, every floor alike
  if (style == ${FACADE.OPEN_DECKS}u) return blind ? false : deckAt(c, uv.x, dv, fh, edge.x, fw, fog);
  // the edges of a uniform building share its seed: which windows are lit differs by the edge's length
  uint litSeed = alike ? seed ^ winHash(uint(edge.x * 16.0) + 0x3c6eu) : seed;
  uint slotSeed = litSeed ^ winHash(uint(k) + winHash(uint(f) * 7919u));
  // a shop floor (FACADE_SHOPS): shop windows on the ground floor whatever the floors
  bool shops = (code & ${FACADE_SHOPS}u) != 0u;
  // a styled facade: its own windows on the ground floor too, unless it has shop windows
  bool ground = f == 0.0 && (floors >= 2.0 || shops) && (!alike || shops) && (prof == 0u || shops);
  if (ground && floors >= 2.0 && prof == 0u) {
    // the ground floor in its own shade, per edge: darker, warm stone, lighter or cool grey
    uint gt = winHash(seed * 7u + 3u) & 3u;
    vec3 tint = gt == 0u ? vec3(0.74) : gt == 1u ? vec3(0.86, 0.8, 0.72) : gt == 2u ? vec3(1.14) : vec3(0.7, 0.73, 0.8);
    c = min(c * mix(tint, vec3(1.0), fog), 1.0);
  }
  // the wall round a door: no openings
  if (blind) return false;
  if (ground) return groundFloorAt(c, du, dv, k, cw, fh, uv, edge, seed, resid, allNight, fixedLight, slotSeed, fw, fog);
  float share = allNight ? ${WINDOWS.ALL_NIGHT_SHARE.toFixed(2)} * uLitFade : uLitShare;
  // grow lamps: a window in 2000, on all night whatever the hour
  bool grow = !fixedLight && winRand(seed * 0x2c1b3c6du ^ winHash(uint(k) * 0x297a2d39u + uint(f) * 0x6c8e9cf5u + 101u)) < ${WINDOW_LIGHT.GROW_SHARE} * uLitFade;
  float r = winRand(slotSeed);
  bool lit = uWindows == 2 && (r < share || grow);
  vec3 light = vec3(0.0);
  if (lit) {
    vec3 lc = grow ? ${glslRgb(WINDOW_LIGHT.GROW)} : windowLightColour(r / max(share, 1e-6), ${WINDOW_LIGHT.KELVIN_MIN.toFixed(1)});
    light = fixedLight ? fixedWindowGlow(fixedWindowIntensity(slotSeed), uWinEmit, eyeDist(vRay), fog)
      : windowGlow(lc, uWinEmit, eyeDist(vRay), fog);
  }
  // the window's own style: the wall's, a whole floor refitted alike (any building), or one window
  // changed by its owner (residential only), so frames and glass vary up a wall and along it
  uint ws = seed;
  if (!alike && winRand(seed ^ winHash(uint(f) * 0x2545u + 77u)) < 0.25) ws = winHash(seed + uint(f) * 0x632be5abu);
  if (!alike && resid && winRand(seed ^ winHash(uint(k) * 0x27d4eb2du + uint(f) * 0x165667b1u + 3u)) < 0.75)
    ws = winHash(ws ^ (uint(k) * 0x9e3779b9u + uint(f) * 0x85ebca6bu));
  if (style > 0u && f >= 1.0 && winRand(seed * 31u + uint(k) * 0x9e3779b9u) < 0.6) {
    float bw = min(max(min(1.5, 0.42 * cw), 0.6 * fw.x), 0.47 * cw);
    if (abs(du) > bw || dv < 0.04 * fh || dv > 0.92 * fh) return false;
    // The parapet, glazing and recess cover the textured and decorated wall.
    c = wallBase;
    float rail = 0.04 * fh + 0.36 * fh;
    if (dv < rail) {
      // the parapet: a lighter panel under glazing, a darker railing on an open balcony
      c *= mix(style == 1u ? vec3(1.12) : vec3(0.72), vec3(1.0), fog);
      return false;
    }
    if (style == 1u) {
      if (lit) { c = light; return true; }
      // glazing lighter than a window, with mullions where they are wider than a pixel
      c = mix(glassShine(c * mix(vec3(0.58, 0.64, 0.74), vec3(1.0), fog), r, fog), c, fog);
      float m = abs(fract((du + bw) / 0.75 + 0.5) - 0.5) * 0.75;
      if (fw.x < 0.25 && (m < 0.04 || dv < rail + 0.05)) c *= 0.8;
      return false;
    }
    // open: the balcony door in the dark recess
    if (abs(du) < min(0.45, 0.35 * bw) + 0.3 * fw.x && dv > rail + 0.02 * fh) {
      if (lit) { c = light; return true; }
      c = paneGlass(wallBase, ws, r, fog);
      return false;
    }
    c *= mix(vec3(0.32), vec3(1.0), fog);
    return false;
  }
  vec3 glass = paneGlass(c, ws, r, fog);
  if (prof > 0u && !pano) return archWindow(c, prof, du, dv, fh, cw, k, f, uv.x, edge.x, seed, ws, lit, light, glass, fw, fog);
  // plain windows a little above the middle of the floor; panoramic ones from near the floor to near the ceiling
  float hw = pano ? min(max(min(1.3, 0.44 * cw), 0.6 * fw.x), 0.46 * cw) : min(max(min(0.7, 0.3 * cw), 0.6 * fw.x), 0.45 * cw);
  float hh = pano ? max(0.43 * fh, 0.6 * fw.y) : min(max(min(0.75, 0.27 * fh), 0.6 * fw.y), 0.4 * fh);
  float dy = dv - (pano ? 0.51 : 0.55) * fh;
  vec2 inset = vec2(hw, hh) - abs(vec2(du, dy));
  float pixel = max(fw.x, fw.y);
  float detail = (1.0 - smoothstep(0.18, 0.58, pixel)) * (1.0 - fog);
  if (min(inset.x, inset.y) < 0.0) {
    // The projecting sill catches light along its top and has a darker lower lip.
    if (!pano && dy < -hh && inset.x > -0.09) {
      float sill = 1.0 - smoothstep(0.05, 0.12 + fw.y, -inset.y);
      float lip = 1.0 - smoothstep(0.12, 0.21 + fw.y, -inset.y);
      c *= 1.0 + detail * (0.44 * sill - 0.26 * lip);
    }
    return false;
  }
  float jamb = 1.0 - smoothstep(0.03, 0.16 + fw.x, inset.x);
  float head = 1.0 - smoothstep(0.04, 0.26 + fw.y, hh - dy);
  float reveal = 1.0 - detail * (0.22 * jamb + 0.34 * head);
  // the frame: its true width where that is about a pixel or more, else a pixel wide round a pane of
  // 6 pixels or more; the bars across the pane only where they are wider than about a pixel
  uint fs = winHash(ws * 13u + 5u);
  float bar = 0.04 + 0.03 * float(fs & 3u);
  bool real = bar > 0.7 * max(fw.x, fw.y);
  bool outline = hw > 3.0 * fw.x && hh > 3.0 * fw.y;
  if (real || outline) {
    // a panoramic pane: a mullion at most
    uint bars = pano ? min((fs >> 5u) % 3u, 1u) : (fs >> 5u) % 3u;
    bool inFrame = hw - abs(du) < max(bar, fw.x) || hh - abs(dy) < max(bar, fw.y)
      || (real && bars >= 1u && hw > 0.45 && abs(du) < 0.5 * bar)
      || (real && bars == 2u && abs(dy - 0.33 * hh) < 0.5 * bar);
    if (inFrame) { c = mix(gWinRef * frameColour(fs) * reveal, c, fog); return false; }
  }
  if (lit) { c = light; return true; }
  c = glass * reveal;
  return false;
}
`;

/**
 * A railway track (osm-mesher rail ribbons in the road mesh, aWinEdge.x TRACK_EDGE): uv is metres
 * along and across the line. On its ballast (aWinEdge.y 0) concrete sleepers every 0.55 m, 2.7 m
 * long, faded to their mean share where they would be under about 2 pixels. On the ground
 * (aWinEdge.z 1), the gaps between sleepers expose the darkened surface below.
 * Its rails (aWinEdge.y 1: a band of their own over every ballast, so a
 * track's ballast never hides another's rails): two steel lines 1.52 m apart. Coverage
 * across a pixel is blended over the scene so the fringe of one rail cannot hide another.
 */
const TRACK_GLSL = `
vec3 trackAt(vec3 c, vec2 uv, vec2 fw, float fog, bool sleepersOnly, inout float alpha) {
  float v = abs(uv.y);
  float k = 1.0 - fog;
  float fade = clamp(2.0 - 4.0 * fw.x / 0.55, 0.0, 1.0);
  float sleeper = mix(0.4, step(fract(uv.x / 0.55), 0.4), fade);
#ifndef OPAQUE
  if (sleepersOnly) {
    if (v >= 1.35 || sleeper <= 0.0) discard;
    alpha = sleeper;
    return min(c * (1.0 + 0.4 * k), 1.0);
  }
#endif
  c *= mix(1.0, 0.8, smoothstep(1.7, 3.0, v) * k);
  if (v < 1.35) c = min(mix(c, c * 1.4, sleeper * k), 1.0);
  return c;
}
float railCover(vec2 uv, vec2 fw) {
  float halfWidth = 0.05;
  float pixelWidth = max(fw.y, 0.0001);
  float distanceToRail = abs(abs(uv.y) - 0.76);
  return clamp((halfWidth + 0.5 * pixelWidth - distanceToRail) / pixelWidth, 0.0, min(1.0, 2.0 * halfWidth / pixelWidth));
}
vec3 railsAt(vec3 c) {
  vec3 under = min(c * 1.16, 1.0);
  return min(vec3(dot(under, vec3(0.3, 0.4, 0.3))) * 2.0, 1.0);
}
`;

// Leave room for end caps and skew cuts while interpolating millimetre-scale paint detail.
const ROAD_U_INTERPOLATION_BIAS = 256;

/**
 * Road paint (osm-mesher paintedRibbon, aWinEdge.x ROAD_EDGE and below; the packing is there): lines
 * 15 cm wide, at least a pixel (thinner ones blended by their coverage); dashes 3 m in 12, faded to
 * their mean where the pattern would be under a few pixels. The width narrows towards an end with a
 * taper; lane lines are measured from the left edge, so a dropped lane closes on the right. No paint
 * within the end's gap (a junction where the road yields).
 */
const ROAD_MARK_GLSL = `
float paintCoverage(float distance, float footprint, float width) {
  float pixel = max(footprint, 0.0001);
  float lo = max(distance - 0.5 * pixel, -0.5 * width);
  float hi = min(distance + 0.5 * pixel, 0.5 * width);
  return max(0.0, hi - lo) / pixel;
}
float apronPaintAt(vec2 uv, vec2 fw, float halfWidth, bool twoWay) {
  float edges = paintCoverage(abs(uv.y) - halfWidth, fw.y, ${APRON_ROAD_PAINT.WIDTH_M});
  if (!twoWay) return edges;
  float stepM = ${APRON_ROAD_PAINT.DASH_STEP_M.toFixed(1)};
  float phase = (fract(uv.x / stepM) - 0.5) * stepM;
  float dash = paintCoverage(phase, fw.x, ${APRON_ROAD_PAINT.DASH_M});
  dash = mix(dash, ${APRON_ROAD_PAINT.DASH_M / APRON_ROAD_PAINT.DASH_STEP_M}, smoothstep(0.5, 1.0, fw.x / stepM));
  return max(edges, dash * paintCoverage(uv.y, fw.y, ${APRON_ROAD_PAINT.WIDTH_M}));
}
float paintLine(float d, float fw) {
  return paintCoverage(d, fw, 0.15);
}
float roadDash(float u, float fwu) {
  return mix(0.25, step(fract(u / 12.0), 0.25), clamp(2.0 - fwu / 1.5, 0.0, 1.0));
}
// Use the same cross section for wheel wear, paint and pooled rain.
struct RoadSection {
  float width;
  float lane;
  float across;
  float distance;
  float gap;
};
RoadSection markedSection(vec2 uv, vec3 edge, vec2 forkSize, uint code, uint wp) {
  bool atEnd = uv.x < 0.0;
  float d = abs(uv.x) - ${ROAD_U_INTERPOLATION_BIAS.toFixed(1)};
  float gap = float(atEnd ? (code >> 13u) & 63u : (code >> 7u) & 63u) * 0.5;
  if (edge.x < ${ROAD_FORK_WIDTH}.0) {
    // The shared mouth can extend past the endpoint on one side.
    if ((wp & ${ROAD_SHARED_CUT}u) != 0u) d = max(d, 0.0);
    float across = (wp & ${ROAD_FORK_FROM_RIGHT}u) != 0u ? forkSize.x - uv.y : uv.y;
    return RoadSection(forkSize.x, forkSize.y, across, d, gap);
  }
  uint tp = uint(${ROAD_EDGE}.0 - edge.x + 0.5);
  float full = float(wp & 1023u) * 0.25;
  float narrow = float(atEnd ? (wp >> 15u) & 31u : (wp >> 10u) & 31u) * 0.5;
  float taper = float(atEnd ? tp & 63u : tp >> 6u) * 2.0;
  float width = taper > 0.0 ? full - narrow * (1.0 - clamp(d / taper, 0.0, 1.0)) : full;
  return RoadSection(width, full / max(float(code & ${ROAD_MARK.LANES}u), 1.0), uv.y, d, gap);
}
float tyreDistance(float across, float lane) {
  return abs(abs(mod(across, lane) - 0.5 * lane) - 0.76);
}
vec3 roadPaint(vec3 c, bool yellow, float coverage) {
  vec3 paint = min(c * 3.0, vec3(0.92));
  if (yellow) paint *= vec3(1.0, 0.83, 0.19);
  return mix(c, paint, coverage);
}
vec3 roadMarkAt(vec3 c, vec2 uv, vec3 edge, vec2 fw, float fog, vec2 forkSize, vec3 wear) {
  bool metric = edge.x < ${ROAD_FORK_WIDTH}.0;
  uint code = uint(round(abs(edge.z))), wp = uint(edge.y);
  RoadSection section = markedSection(uv, edge, forkSize, code, wp);
  float d = section.distance, gap = section.gap;
  if (d < gap) return c;
  float w = section.width, lw = section.lane;
  float vl = uv.y, a = 0.0;
  float lanes = float(code & ${ROAD_MARK.LANES}u);
  // Wheel paths polish two strips per lane. Fade the wear at junctions and
  // before a pixel spans a tyre, leaving the marking coverage independent.
  if (lanes > 0.0 && lw > 2.1 && lw < 5.0 && fw.y < 0.85) {
    float rubber = 1.0 - smoothstep(0.10, 0.38 + fw.y, tyreDistance(section.across, lw));
    float verge = 1.0 - smoothstep(0.0, 0.48 + fw.y, min(vl, w - vl));
    float detail = smoothstep(gap, gap + 3.0, d) * (1.0 - smoothstep(0.22, 0.85, fw.y));
    c *= 1.0 + (0.10 * verge - 0.105 * rubber) * detail * (1.0 - fog);
  }
  vl += wear.y;
  float dash = roadDash(d + wear.x, fw.x);
  if ((code & ${ROAD_MARK.EDGES}u) != 0u) {
    float inner = mix((code & ${ROAD_FORK_MARK.DOUBLE}u) != 0u ? 0.15 : 0.0, 0.35, clamp(d / 6.0, 0.0, 1.0));
    float left = (code & ${ROAD_FORK_MARK.LEFT}u) != 0u ? inner : 0.35;
    float right = (code & ${ROAD_FORK_MARK.RIGHT}u) != 0u ? inner : 0.35;
    if ((code & ${ROAD_EDGE_OFF.LEFT}u) == 0u) a = paintLine(vl - left, fw.y);
    if ((code & ${ROAD_EDGE_OFF.RIGHT}u) == 0u) a = max(a, paintLine(w - right - vl, fw.y));
  }
  if ((code & ${ROAD_MARK.ONEWAY}u) != 0u) {
    float across = metric && (wp & ${ROAD_FORK_FROM_RIGHT}u) != 0u ? w - vl : vl;
    for (float k = 1.0; k < 15.0; k++) {
      if ((!metric && k >= lanes) || k * lw > w - 0.5) break;
      a = max(a, paintLine(across - k * lw, fw.y) * dash);
    }
  } else if (lanes >= 2.0) {
    float forward = float(wp >> 20u);
    float backward = lanes - forward;
    float mid = 0.5 * w;
    if (forward > 0.0) mid = forward > backward ? min(mid, backward * lw) : w - min(mid, forward * lw);
    if ((code & ${ROAD_MARK.DOUBLE}u) != 0u) a = max(a, max(paintLine(vl - mid - 0.15, fw.y), paintLine(vl - mid + 0.15, fw.y)));
    else a = max(a, paintLine(vl - mid, fw.y) * dash);
    if (forward == 0.0) forward = backward = floor(lanes * 0.5);
    for (float k = 1.0; k < 15.0; k++) {
      if (k >= max(forward, backward)) break;
      if (k < forward && mid + k * lw < w - 0.35) a = max(a, paintLine(vl - mid - k * lw, fw.y) * dash);
      if (k < backward && mid - k * lw > 0.35) a = max(a, paintLine(vl - mid + k * lw, fw.y) * dash);
    }
  }
  return roadPaint(c, edge.z < 0.0, a * wear.z * (1.0 - fog));
}
`;

/** Road UVs carry metres along and across the ribbon. The fine material stays in
 * the persistent weather frame, including over junctions and unmarked roads. */
const ROAD_ASPHALT_GLSL = `
struct Asphalt {
  float tone;
  vec3 normal;
  float gloss;
  vec3 sheen;
  vec3 paint;
  float water;
};
Asphalt plainAsphalt() {
  return Asphalt(1.0, vStreetNormal, 0.0, vec3(0.0), vec3(0.0, 0.0, 1.0), 0.0);
}
#ifdef GROUND_TRANSITIONS
#define ROAD_ASPHALT
uniform highp sampler2D uAsphalt;
const float asphaltRadius2 = ${(SUPER_DETAIL_RADIUS_M ** 2).toFixed(1)};

// Only the narrow band around each fracture needs the two finer octaves.
float roadFracture(vec2 p, vec2 fw, float pixel, float mottle) {
  bool marked = vWinEdge.x < ${ROAD_EDGE + 0.5};
  // Parking and its aisles have no lane axis. Use a common world-space station.
  float along = vWinEdge.z == ${ROAD_SURFACE_UV}.0 ? vWinUV.x : mod(p.y, ${PUDDLE_PERIOD_M}.0);
  if (marked) along = abs(vWinUV.x) - ${ROAD_U_INTERPOLATION_BIAS.toFixed(1)};
  float cell = floor(along / 128.0);
  float seed = marked ? sign(vWinUV.x) * mod(vWinEdge.y, 1024.0) : 0.0;
  float offset = 12.0 + 104.0 * waterRand(vec2(cell, seed), 39.0);
  float d = along - cell * 128.0 - offset + 0.85 * mottle;
  if (abs(d) > 0.32) return 0.0;
  vec2 split = surfaceNoise(p / 16.0, 16.0, pixel);
  vec2 chips = surfaceNoise(p / 2.0, 2.0, pixel);
  d += 0.23 * split.x + 0.054 * chips.x;
  float width = max(0.004, 0.024 + 0.044 * split.y + 0.019 * chips.y);
  float aa = fw.x + 0.25 * fw.y;
  float core = paintCoverage(d, aa, width);
  float branch = paintCoverage(d + 0.31 * split.y, aa, width * 0.45);
  float extent = smoothstep(-0.27, -0.05, surfaceNoise(p / 1024.0, 1024.0, pixel).r);
  return extent * max(core, 0.65 * branch * smoothstep(0.02, 0.23, split.y));
}

// XY perturb the dash ends and sides. Z is the surviving fraction of paint.
vec3 asphaltWear(vec2 p, float u, vec2 fw, float grain, float mottle, float fade) {
  float pixel = max(fw.x, fw.y);
  if (pixel >= 0.14) return vec3(0.0, 0.0, 1.0);
  float detail = fade * (1.0 - smoothstep(0.025, 0.14, pixel));
  vec4 wear = surfaceLayers(p / 4.0, 4.0, pixel);
  float gap = (fract(u * 2.7 + 0.94 * mottle + 0.24 * wear.x + 0.05 * grain) - 0.5) / 2.7;
  float cut = paintCoverage(gap, fw.x + 0.55 * fw.y, max(0.0, 0.010 + 0.035 * wear.b));
  float chip = 1.0 - smoothstep(-0.23, -0.11, grain + 0.26 * wear.y);
  float loss = max(cut, max(0.86 * chip, 0.12 - 0.28 * grain - 0.12 * wear.a));
  return vec3(detail * (0.023 * wear.xy + 0.039 * grain), 1.0 - detail * loss);
}

// Union the shaft, branches and heads from arrowTris before eroding the outline.
// A small overlap at the head bases keeps the paint continuous across the joins.
float arrowMargin(float along, float across, uint turns) {
  const float s = ${LANE_ARROW.SHAFT_HALF}, h = ${LANE_ARROW.HEAD_HALF};
  const float branch = ${LANE_ARROW.BRANCH_Y}, reach = ${LANE_ARROW.BRANCH_OUT};
  const float rise = ${LANE_ARROW.BRANCH_RISE}, head = ${LANE_ARROW.SIDE_HEAD};
  const float top = ${LANE_ARROW.LENGTH - LANE_ARROW.HEAD_LEN};
  bool through = (turns & ${TURN.THROUGH}u) != 0u;
  float x = abs(across);
  float margin = min(s - x, min(along, (through ? top + s : branch) - along));
  if (through) margin = max(margin, min(along - top, h * (1.0 - (along - top) / ${LANE_ARROW.HEAD_LEN}) - x));
  if ((turns & (across < 0.0 ? ${TURN.LEFT}u : ${TURN.RIGHT}u)) != 0u) {
    float y = along - branch + (through ? ${LANE_ARROW.TURN_DROP} : 0.0);
    float lower = (x - s) * (rise + 2.0 * s) / (reach - s) - 2.0 * s;
    float upper = (x + s) * (rise + 2.0 * s) / (reach + s);
    margin = max(margin, min(reach + s - x, min(y - lower, upper - y)));
    margin = max(margin, min(x - reach, h * (1.0 - (x - reach) / head) - abs(y - rise - s)));
  }
  return margin;
}

// A broad highlight from a known light direction. No scene colour or depth lookup.
float asphaltLobe(vec3 normal, vec3 light) {
  float s = max(0.0, dot(reflect(gWinD, normal), light));
  s *= s;
  s *= s;
  s *= s;
  return s * s;
}

// Fill a fixed bed as rain increases. Broad low spots interrupt the wheel ruts
// independently. At the shoulder a deeper trough can spread into the outer lane.
float roadWater(vec2 p, vec2 fw, float pixel, vec4 bed) {
  float rain = vWet;
  vec4 low = surfaceLayers(p / 256.0, 256.0, pixel);
  float level = 0.68 * low.y + 0.30 * bed.r + 0.18 * bed.b;
  float pooled = 0.0;
  bool marked = vWinEdge.x < ${ROAD_EDGE + 0.5};
  if (uSpeckle == 0 && hasRoadFrame(vWinEdge)) {
    float width = vWinEdge.y;
    RoadSection section;
    if (marked) {
      section = markedSection(vWinUV, vWinEdge, vForkSize, uint(round(abs(vWinEdge.z))), uint(vWinEdge.y));
    } else {
      // Estimate one or two tracks from the width when the way has no paint.
      float lane = width / max(1.0, round(width / 3.5));
      section = RoadSection(width, lane, vWinUV.y + 0.5 * width, 3.0, 0.0);
    }
    float verge = min(section.across, section.width - section.across);
    float edge = 1.0 - smoothstep(0.04, 1.04 + 0.80 * low.b, verge);
    float lane = section.lane;
    float rut = lane > 2.1 && lane < 5.0
      ? 1.0 - smoothstep(0.015, 0.44 + 0.32 * low.a, tyreDistance(section.across + 0.22 * bed.g, lane)) : 0.0;
    float reach = smoothstep(section.gap, section.gap + 3.0, section.distance);
    pooled = max((0.41 + 0.44 * low.b) * edge, (0.30 + 0.46 * low.a) * rut)
      * reach * (1.0 - smoothstep(0.18, 0.85, fw.y));
  } else {
    // Shallower, irregular basins across the whole parking lot, including aisles.
    level = 0.38 * low.y + 0.63 * bed.r + 0.40 * bed.b;
    pooled = 0.12 + 0.10 * rain;
  }
  if (pixel < 0.20) level += 0.11 * (1.0 - smoothstep(0.07, 0.20, pixel)) * surfaceNoise(p / 8.0, 8.0, pixel).r;
  float slope = smoothstep(0.0005, 0.011, dot(vStreetNormal.xz, vStreetNormal.xz));
  float depth = level + pooled - 0.16 * slope - mix(0.63, 0.23, rain);
  float fringe = 0.022 + min(0.17, 0.44 * fw.y + 0.07 * pixel);
  return rain * smoothstep(-fringe, fringe, depth);
}

Asphalt roadSurface(vec2 p, vec2 fw, float pixel, float clear, float direct, bool asphalt, bool paintOverlay, vec2 paintFw) {
  Asphalt road = plainAsphalt();
  float range2 = dot(vRay, vRay);
  float detail = 1.0 - smoothstep(0.36 * asphaltRadius2, asphaltRadius2, range2);
  // The unresolved wet road retains a little of the average grazing sheen.
  if (vWet > 0.0) {
    float grazing = 1.0 - clamp(dot(vStreetNormal, -gWinD), 0.0, 1.0);
    road.sheen = uHaze * (0.085 * clear * (1.0 - detail) * vWet * vWet * grazing * grazing);
  }
  // Distant asphalt keeps one low-frequency sample. Other surfaces have their own textures.
  if (!asphalt && range2 >= asphaltRadius2) return road;
  vec4 bed = surfaceLayers(vEdgeNoiseUV * 4.0, ${(EDGE_NOISE_UV_SPAN / 20).toFixed(2)}, pixel);
  float mottle = bed.r;
  if (asphalt) road.tone += clear * 0.18 * mottle;
  if (range2 >= asphaltRadius2) return road;
  if (vWet > 0.0) road.water = detail * roadWater(p, fw, pixel, bed);
  if (!asphalt) return road;
  float fade = clear * detail;

  // Fade to the tile means before skipping the fetch at grazing angles.
  vec4 stone = vec4(0.0);
  if (pixel < 0.06) {
    float mip = log2(max(1.0, pixel * ${(ASPHALT_SIZE / ASPHALT_SPAN_M).toFixed(1)}));
    vec4 texel = textureLod(uAsphalt, p / ${ASPHALT_SPAN_M.toFixed(1)}, mip);
    stone = (texel - vec4(0.45, 0.5, 0.5, 0.45)) * (1.0 - smoothstep(0.025, 0.06, pixel));
  }
  float fracture = pixel < 0.32 ? roadFracture(p, fw, pixel, mottle)
    * (1.0 - smoothstep(0.10, 0.32, pixel)) : 0.0;
  if (paintOverlay || vWinEdge.x < ${ROAD_EDGE + 0.5}) {
    float turns = paintOverlay ? round(vForkSize.y / ${ROAD_PAINT.TURN_STEP}.0) : 0.0;
    bool crossing = paintOverlay && turns == 0.0;
    // Rotate only the paint wear across the carriageway. The pavement keeps its road frame.
    float u = vWinEdge.x == 0.0 ? vWinUV.x : abs(vWinUV.x) - ${ROAD_U_INTERPOLATION_BIAS.toFixed(1)};
    road.paint = asphaltWear(p, crossing ? vWinUV.y : u, crossing ? fw.yx : fw, stone.r, mottle, fade);
    if (paintOverlay && max(paintFw.x, paintFw.y) < 0.14) {
      vec2 margin;
      if (crossing) {
        margin = vec2(${CROSSWALK.LENGTH_M / 2}.0, ${CROSSWALK.WIDTH_M / 2}) - abs(vForkSize);
        road.paint.xy = road.paint.yx;
      } else {
        margin = vec2(arrowMargin(vForkSize.x, vForkSize.y - turns * ${ROAD_PAINT.TURN_STEP}.0, uint(turns)));
      }
      vec2 inset = abs(road.paint.xy) + 0.006 * fade;
      vec2 edge = smoothstep(inset, inset + max(paintFw, vec2(0.001)), margin);
      float resolved = 1.0 - smoothstep(0.025, 0.14, max(paintFw.x, paintFw.y));
      road.paint.z *= mix(1.0, edge.x * edge.y, fade * resolved);
    }
  }
  road.paint.z *= 1.0 - fade * fracture;

  vec2 slope = stone.gb * puddleAxes() * 0.32;
  road.normal = normalize(vStreetNormal + vec3(slope.x, 0.0, slope.y));
  float sun = direct * vDirectSun * smoothstep(0.0, 0.06, uSun.y);
  float bump = dot(road.normal - vStreetNormal, uSun) * sun;
  road.tone *= (1.0 + fade * (0.96 * stone.r + 0.65 * bump)) * (1.0 - 0.74 * fade * fracture);
  road.gloss = fade * (1.0 + 1.6 * stone.a) * (1.0 - fracture);
  float grazing = 1.0 - clamp(dot(road.normal, -gWinD), 0.0, 1.0);
  vec3 sky = uHaze * (0.012 + 0.074 * grazing * grazing) * smoothstep(-0.10, 0.08, uSun.y);
  road.sheen += road.gloss * (sky + 0.16 * sun * uGlitterCore * asphaltLobe(road.normal, uSun));
  return road;
}
#endif
`;

/** sunLit's share of the sun below which a fragment is in shade, above which in full sun; between: the penumbra */
const SHADOW_PENUMBRA_CUT = { SHADE: 0.3, LIT: 0.7 };
/** the shadows fade out from this share of the shadow map's half-width to its edge */
const SHADOW_FADE = 0.65;
/**
 * Sun shadows (renderer.ts beginShadows). The ground projection uses height for depth.
 * Near the horizon the map faces the sun and measures depth along the rays. In both
 * projections the nearest caster has the smallest clip z. REVERSED_Z stores 1 − depth
 * (cleared to 0, GREATER), as the world's own depth buffer does.
 */
const SHADOW_CLIP_GLSL = `
uniform mat4 uShadowMat;
vec4 shadowClip(vec3 wp) {
  vec4 c = uShadowMat * vec4(wp, 1.0);
#ifdef REVERSED_Z
  c.z = 0.5 - 0.5 * c.z;
#endif
  return c;
}
`;
/**
 * A face that takes shadows: its colour in shade (vShade: lit by the sky alone, sceneShade; the
 * same as vColor when the sun does not reach it anyway) and where it falls in the shadow map
 * (vShadow, nudged uShadowNormal metres off the face along its normal against shadow acne).
 * uShadowOn 0: no shadows for this draw.
 */
const SHADOW_RECEIVE_VS = `
uniform mat4 uShadowMat;
uniform float uShadowOn;
uniform float uShadowNormal;
// Bounded colours and unit normals can use half-width varying storage on tile GPUs.
// Geometry, UVs, material codes and all depth calculations stay at high precision.
flat out mediump vec3 vShade;
out vec3 vShadow;
void shadowCoord(vec3 wp, vec3 n) {
  // the more a face slants from the sun, the further its texels reach in depth: nudged further
  float slant = 1.0 - clamp(dot(n, uSun), 0.0, 1.0);
  vShadow = (uShadowMat * vec4(wp + n * uShadowNormal * (0.5 + slant), 1.0)).xyz * 0.5 + 0.5;
}
`;
/**
 * See SHADOW_RECEIVE_VS. sunLit: the share of the sun that reaches the fragment, 0 in a cast
 * shadow, 1 in full sun. One hardware 2×2 test at the horizon, otherwise four on a rotated grid
 * round it, so the shadow's outline follows a smooth field, not the map's texel grid.
 * sunShaded: the fragment's colour from it in three steps, like the palette's own: the shade
 * (vShade), the penumbra band (uPenumbra: rgb its tint, a its place between shade and sun;
 * uPenumbraSat its saturation) and the sun.
 */
const SHADOW_RECEIVE_FS = `
uniform highp sampler2DShadow uShadowMap;
uniform float uShadowOn;
uniform float uShadowBias;
uniform float uShadowSoft;
uniform float uShadowFadeScale;
uniform vec4 uPenumbra;
uniform float uPenumbraSat;
flat in mediump vec3 vShade;
#ifdef TERRAIN_LIGHT
in mediump vec4 vReliefLit;
in mediump vec4 vReliefShade;
in mediump float vReliefCrease;
#ifdef GROUND_TRANSITIONS
in mediump float vReliefSnow;
#endif
bool useReliefLight() {
#ifdef GROUND_TRANSITIONS
  // Keep the original material on mixed triangles until coverTransition resolves the snow line.
  if (abs(vReliefSnow - vGroundSnow.x) > 0.001) return false;
#endif
  return vReliefLit.w >= 0.0;
}
#endif
in vec3 vShadow;
float shadowStrength = 1.0;
float sunLit() {
  bool unlit = vShade == vColor;
#ifdef TERRAIN_LIGHT
  if (useReliefLight()) unlit = vReliefLit.rgb == vReliefShade.rgb;
#endif
  if (uShadowOn < 0.5 || (unlit && uOutlined == 0.0)) return 1.0;
  vec3 e = abs(vShadow * 2.0 - 1.0);
  // Round the corners of the projection and fade after palette quantisation.
  vec2 e2 = e.xy * e.xy;
  float edge = max(sqrt(sqrt(dot(e2, e2))) * uShadowFadeScale, e.z);
  if (edge >= 1.0) return 1.0;
#ifdef REVERSED_Z
  float ref = 1.0 - vShadow.z + uShadowBias;
#else
  float ref = vShadow.z - uShadowBias;
#endif
  shadowStrength = 1.0 - smoothstep(${SHADOW_FADE.toFixed(2)}, 1.0, edge);
  // The horizon projection already resolves individual floors. One hardware PCF
  // lookup keeps the edge sharp without paying for four more at grazing angles.
  if (uShadowSoft == 0.0) return texture(uShadowMap, vec3(vShadow.xy, ref));
  // a grid turned off the texels' axes (atan 1/3): no row of taps lines up with a row of texels
  vec2 a = vec2(0.949, 0.316) * uShadowSoft, b = vec2(-a.y, a.x);
  return 0.25 * (texture(uShadowMap, vec3(vShadow.xy + a, ref)) + texture(uShadowMap, vec3(vShadow.xy - a, ref))
    + texture(uShadowMap, vec3(vShadow.xy + b, ref)) + texture(uShadowMap, vec3(vShadow.xy - b, ref)));
}
float directVisibility(float f) { return mix(1.0, f, shadowStrength); }
vec3 shadowColour(vec3 lit, vec3 dim, float f) {
  if (f > ${SHADOW_PENUMBRA_CUT.LIT.toFixed(2)}) return lit;
  dim = mix(lit, dim, shadowStrength);
  if (f < ${SHADOW_PENUMBRA_CUT.SHADE.toFixed(2)}) return dim;
  vec3 p = mix(dim, lit, uPenumbra.a);
  // the tint as strong as the sun's own contrast here: none where the haze has taken both
  float sun = dot(lit, vec3(1.0)), shade = dot(dim, vec3(1.0));
  float k = clamp(2.0 * (sun - shade) / max(sun, 1e-3), 0.0, 1.0);
  // painted, not measured: the band more saturated than either side, its hue pushed by the tint
  vec3 sat = max(mix(vec3(dot(p, vec3(0.2126, 0.7152, 0.0722))), p, uPenumbraSat), 0.0);
  return min(mix(p, sat * uPenumbra.rgb, k * shadowStrength), 1.0);
}
vec3 sunShaded(float f) {
#ifdef TERRAIN_LIGHT
  if (useReliefLight()) return shadowColour(vReliefLit.rgb, vReliefShade.rgb, f);
#endif
  return shadowColour(vColor, vShade, f);
}
`;
/** a caster in the shadow map: the world's faces (terrain with its stitched edges, objects, clouds) */
/** Coordinates in metres along the original fence segment and above its base. */
const FENCE_GRID_GLSL = `
bool fencePanel(vec2 edge) {
  return edge.x != 0.0 && edge.y < 0.0;
}

float fencePitch(float span, float nominal) {
  return span / max(1.0, floor(span / nominal + 0.5));
}

bool fenceBars(vec2 uv, vec3 edge) {
  if (edge.z == ${TIMBER_RAILING.SURFACE}.0) {
    float post = mod(uv.x, ${TIMBER_RAILING.PITCH_M});
    float railLow = ${TIMBER_RAILING.RAIL_TOPS_M[0]} - uv.y;
    float railMid = ${TIMBER_RAILING.RAIL_TOPS_M[1]} - uv.y;
    return post <= ${TIMBER_RAILING.POST_M}
      || (railLow >= 0.0 && railLow <= ${TIMBER_RAILING.RAIL_HEIGHT_M})
      || (railMid >= 0.0 && railMid <= ${TIMBER_RAILING.RAIL_HEIGHT_M})
      || uv.y >= ${TIMBER_RAILING.RAIL_TOPS_M[2] - TIMBER_RAILING.HANDRAIL_HEIGHT_M};
  }
  float span = abs(edge.x), height = -edge.y;
  float rim = min(uv.x, span - uv.x);
  bool gate = edge.x < 0.0;
  if (rim <= (gate ? ${GATE_GRID.POST_HALF_M} : ${FENCE_GRID.POST_HALF_M})) return true;
  if (uv.y < 0.0) return false;
  if (gate) {
    float pitch = fencePitch(span, ${FENCE_GRID.PICKET_STEP_M});
    float picket = abs(fract(uv.x / pitch + 0.5) - 0.5) * pitch;
    float low = height * ${GATE_GRID.LOW}, high = height * ${GATE_GRID.HIGH};
    float rail = min(abs(uv.y - low), abs(uv.y - high));
    float slope = (high - low) * 2.0 / span;
    float brace = abs(uv.y - low - rim * slope) / sqrt(1.0 + slope * slope);
    return rail <= ${GATE_GRID.RAIL_HALF_M} || brace <= ${GATE_GRID.BRACE_HALF_M} ||
      (uv.y > low && uv.y < high && picket <= ${FENCE_GRID.PICKET_HALF_M});
  }
  if (edge.z == ${CHAIN_LINK_FENCE.SURFACE}.0) {
    float postPitch = fencePitch(span, ${CHAIN_LINK_FENCE.POST_STEP_M});
    float post = abs(fract(uv.x / postPitch + 0.5) - 0.5) * postPitch;
    if (post <= ${CHAIN_LINK_FENCE.POST_HALF_M}) return true;
    float low = height * ${CHAIN_LINK_FENCE.BOTTOM_WIRE}, high = height * ${CHAIN_LINK_FENCE.TOP_WIRE};
    if (min(abs(uv.y - low), abs(uv.y - high)) <= ${CHAIN_LINK_FENCE.WIRE_RAIL_HALF_M}) return true;
    if (uv.y < low || uv.y > high) return false;
    float cell = ${CHAIN_LINK_FENCE.CELL_M};
    vec2 diag = abs(fract(vec2(uv.x + uv.y, uv.x - uv.y) / cell + 0.5) - 0.5) * cell;
    return min(diag.x, diag.y) <= ${CHAIN_LINK_FENCE.WIRE_HALF_M};
  }
  bool wood = edge.z == ${WOOD_FENCE.SURFACE}.0;
  float pitch = fencePitch(span, wood ? ${WOOD_FENCE.PITCH_M} : ${FENCE_GRID.PICKET_STEP_M});
  float picket = abs(fract(uv.x / pitch + 0.5) - 0.5) * pitch;
  if (wood) {
    vec2 rails = abs(uv.y - height * vec2(${WOOD_FENCE.RAIL_HEIGHTS.join(', ')}));
    float rail = min(rails.x, rails.y);
    return picket <= pitch * ${WOOD_FENCE.BOARD_SHARE} * 0.5 || rail <= min(${FENCE_GRID.RAIL_HALF_M}, 0.035 * height);
  }
  vec3 rails = abs(uv.y - height * vec3(${FENCE_GRID.RAIL_HEIGHTS.join(', ')}));
  float rail = min(rails.x, min(rails.y, rails.z));
  return picket <= ${FENCE_GRID.PICKET_HALF_M} || rail <= min(${FENCE_GRID.RAIL_HALF_M}, 0.035 * height);
}
`;

export const SHADOW_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=3) in vec2 aWinUV;
layout(location=4) in vec3 aWinEdge;
layout(location=5) in vec2 aMorph;
uniform int uCoarse;
uniform vec4 uOffset;
uniform vec3 uCamPos;
out vec2 vFenceUV;
flat out vec3 vFenceEdge;
${PLACE_VS}${SHADOW_CLIP_GLSL}
void main() {
  vFenceUV = aWinUV;
  vFenceEdge = aWinEdge;
  vec3 wp = toWorld(aPos);
  if ((int(aMorph.y) & uCoarse) != 0) wp.y += aMorph.x;
  vec2 r = wp.xz - uCamPos.xz;
  wp.y -= dot(r, r) / (2.0 * 6371000.0);
  gl_Position = shadowClip(wp);
}
`;
const TREE_LOD_GLSL = `
uniform int uTreeLod;
bool texturedTree() { return uTreeLod >= ${TREE_LOD.middle}; }
`;

/**
 * Thinning of the far trees (props-mesher TREE_THIN): the scale of this instance, x across and y
 * up; x 0: not drawn. uThinCount is the size of the whole run, or 0 for unthinned props.
 */
const TREE_THIN_GLSL = `
${TREE_LOD_GLSL}
layout(location=8) in vec3 aSpray;
layout(location=9) in float aOriginalIndex;
flat out vec2 vTreeCoverage;
uniform float uThinCount;
uniform vec4 uTreeRanges; // textured and proxy LOD scales, squared fade radius (-1 for props), vine flag
bool vineBay() { return uTreeRanges.w > 0.5; }
vec2 treeThin(vec3 at, float widthLimit) {
  if (vineBay()) widthLimit = 1.0;
  float distanceM = length(at - uCamPos);
  vTreeCoverage = vec2(0.0, 1.0);
  if (uTreeLod != ${TREE_LOD.original}) {
    float nearWeight = 0.0, middleWeight = 0.0;
    if (uTreeRanges.x > 0.0) {
      float scale = uTreeRanges.x * clamp(aInstSR.x / ${TREE_BRANCH_RANGE.referenceHeight}.0, ${TREE_BRANCH_RANGE.minScale}, 1.0);
      nearWeight = 1.0 - smoothstep(${TREE_DETAIL.full}.0 * scale, ${TREE_DETAIL.end}.0 * scale, distanceM);
      middleWeight = 1.0 - smoothstep(${TREE_DETAIL.middleFull}.0 * uTreeRanges.x, ${TREE_DETAIL.middleEnd}.0 * uTreeRanges.x, distanceM);
    }
    float lowWeight = uTreeRanges.y > 0.0
      ? 1.0 - smoothstep(${TREE_DETAIL.proxyStart}.0 * uTreeRanges.y, ${TREE_DETAIL.proxyEnd}.0 * uTreeRanges.y, distanceM)
      : float(uTreeLod != ${TREE_LOD.proxy});
    if (uTreeLod == ${TREE_LOD.near}) vTreeCoverage.y = nearWeight;
    else if (uTreeLod == ${TREE_LOD.middle}) vTreeCoverage = vec2(nearWeight, middleWeight);
    else if (uTreeLod == ${TREE_LOD.low}) vTreeCoverage = vec2(middleWeight, lowWeight);
    else vTreeCoverage.x = lowWeight;
    if (vTreeCoverage.x >= vTreeCoverage.y) return vec2(0.0);
  }
  if (uTreeRanges.z < 0.0) return vec2(min(1.0, widthLimit), 1.0);
  vec2 delta = at.xz - uCamPos.xz;
  float ground2 = dot(delta, delta);
  if (ground2 >= uTreeRanges.z) return vec2(0.0);
  float fade = 1.0 - smoothstep(0.5 * uTreeRanges.z, uTreeRanges.z, ground2);
  if (uThinCount <= 0.0) {
    // Keep the decorated tree and its lights together, at their original scale.
    vTreeCoverage.y = min(vTreeCoverage.y, fade);
    return vec2(min(1.0, widthLimit), 1.0);
  }
  float keep = mix(1.0, ${TREE_THIN.KEEP.toFixed(3)}, clamp((distanceM - ${TREE_THIN.NEAR_M.toFixed(1)}) / ${(TREE_THIN.FAR_M - TREE_THIN.NEAR_M).toFixed(1)}, 0.0, 1.0));
  float index = texturedTree() ? aOriginalIndex : float(gl_InstanceID);
  float rank = (index + 0.5) / uThinCount;
  // Fade the shuffled population without widening crowns further at the outer edge.
  float grow = clamp((keep * fade - rank) / (${TREE_THIN.GROW.toFixed(3)} * keep), 0.0, 1.0);
  float wide = inversesqrt(keep);
  return vec2(min(wide, widthLimit), sqrt(wide)) * grow;
}
`;

const PROP_TRANSFORM_GLSL = `
uniform vec2 uTurbine; // rotor angle and nacelle yaw
vec3 propLocal(vec3 p, bool normal) {
  float yaw = aInstYaw;
  if (vineBay()) {
    // Stretch only along the row and shear it by the rise between the feet of the posts.
    // The caller applies the uniform instance scale after this transform.
    float slope = aInstWidthLimit / ${VINE.span};
    if (normal) p.x = (p.x - slope * p.y) / aInstSR.x;
    else {
      p.y += p.x * slope;
      p.yz /= aInstSR.x;
    }
  }
  if (aPart >= ${TURBINE_PART.TOWER}.0) {
    if (aPart == ${TURBINE_PART.TOWER}.0) return p;
    if (aPart == ${TURBINE_PART.ROTOR}.0) {
      float angle = uTurbine.x + aInstYaw;
      float c = cos(angle), s = sin(angle);
      p.yz = vec2(c * p.y - s * p.z, s * p.y + c * p.z);
    }
    if (!normal) {
      p *= aInstWidthLimit; // radius in hub heights
      p.y += 1.0;
    }
    yaw = uTurbine.y;
  }
  float c = cos(yaw), s = sin(yaw);
  return vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
}
`;

const TREE_CUTOUT_GLSL = `
${TREE_LOD_GLSL}
uniform highp sampler2DArray uTreeAtlas;
uniform int uTreeLayer;
flat in vec2 vTreeCoverage;
void treeTransition() {
  // Adjacent levels use complementary screen coverage, independent of draw order.
  if (vTreeCoverage == vec2(0.0, 1.0)) return;
  float threshold = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (threshold < vTreeCoverage.x || threshold >= vTreeCoverage.y) discard;
}
float spraySample(vec2 uv) {
  vec2 leaf = texture(uTreeAtlas, vec3(uv, float(uTreeLayer)), -0.55).rg;
  if (leaf.g < 0.41) discard;
  return leaf.r / leaf.g;
}
`;

export const SHADOW_TREE_FS = `#version 300 es
precision highp float;
precision highp int;
in vec2 vSprayUV;
flat in float vPart;
${TREE_CUTOUT_GLSL}
void main() {
  if (texturedTree() && vPart == 0.0) spraySample(vSprayUV);
  treeTransition();
}
`;

/** a caster in the shadow map: instanced trees (TREE_VS) */
export const SHADOW_TREE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=2) in float aPart;
layout(location=3) in vec3 aInstPos;
layout(location=4) in vec2 aInstSR;
layout(location=6) in float aInstYaw;
layout(location=7) in float aInstWidthLimit;
layout(location=${SLOPE_ASPECT_ATTR}) in float aSlopeAspect;
uniform vec4 uOffset;
uniform vec3 uCamPos;
${PLACE_VS}${SHADOW_CLIP_GLSL}${TREE_THIN_GLSL}${PROP_TRANSFORM_GLSL}
out vec2 vSprayUV;
flat out float vPart;
void main() {
  vTreeCoverage = vec2(0.0, 1.0);
  vSprayUV = aSpray.xy;
  vPart = aPart;
  vec2 thin = aPart >= ${TURBINE_PART.TOWER}.0 ? vec2(1.0) : treeThin(toWorld(aInstPos), aInstWidthLimit);
  if (aPart < 0.0 || thin.x <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec3 lp = propLocal(aPos, false) * thin.xyx;
  vec3 wp = toWorld(lp * aInstSR.x + aInstPos);
  vec2 r = wp.xz - uCamPos.xz;
  wp.y -= dot(r, r) / (2.0 * 6371000.0);
  gl_Position = shadowClip(wp);
}
`;

/** Shadow caster for static-baked AI aircraft rotated and placed via uRot and uPos. */
export const SHADOW_AIRCRAFT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform vec3 uPos;
uniform mat3 uRot;
uniform vec3 uCamPos;
${SHADOW_CLIP_GLSL}
void main() {
  vec3 wp = uRot * aPos + uPos;
  vec2 r = wp.xz - uCamPos.xz;
  wp.y -= dot(r, r) / (2.0 * 6371000.0);
  gl_Position = shadowClip(wp);
}
`;
/** the shadow map keeps depth only */
export const SHADOW_FS = `#version 300 es
precision mediump float;
void main() {}
`;

export const SHADOW_WORLD_FS = `#version 300 es
precision highp float;
in vec2 vFenceUV;
flat in vec3 vFenceEdge;
${FENCE_GRID_GLSL}
void main() {
  if (fencePanel(vFenceEdge.xy) && !fenceBars(vFenceUV, vFenceEdge)) discard;
}
`;

/**
 * Wooden boards (palette.ts BOARDS) at height y over the wall's base (the facade's v), fwy its change
 * per pixel: each board a tone of its own, the seam at its bottom darker; fading out where a board
 * gets too few pixels high, and into the fog.
 */
const BOARDS_GLSL = `
vec3 boardsAt(vec3 c, float y, float fwy, float fog) {
  float px = ${BOARDS.M.toFixed(3)} / max(fwy, 1e-6);
  float show = smoothstep(${BOARDS.FADE_PX[0].toFixed(1)}, ${BOARDS.FADE_PX[1].toFixed(1)}, px) * (1.0 - fog);
  if (show <= 0.0) return c;
  float k = y / ${BOARDS.M.toFixed(3)};
  float board = floor(k);
  float tone = 1.0 + (fract(sin(board * 12.9898) * 43758.5453) - 0.5) * ${(2 * BOARDS.TONE).toFixed(3)};
  // the seam: the board's bottom share, a pixel at least
  float seam = fract(k) < max(${BOARDS.SEAM.toFixed(3)}, 1.0 / px) ? ${BOARDS.SEAM_SHADE.toFixed(3)} : 1.0;
  return mix(c, min(c * tone * seam, vec3(1.0)), show);
}
`;

const meanFixedWindowIntensity = WINDOW_LIGHT.FIXED_INTENSITIES.reduce((sum, gain) => sum + gain, 0) / WINDOW_LIGHT.FIXED_INTENSITIES.length;
/** Material relief changes the brightness of the face colour, including painted surfaces. */
const SURFACE_TEXTURE_GLSL = `
float textureVisibility(vec2 fw) {
  return 1.0 - smoothstep(0.16, 0.40, max(fw.x, fw.y));
}

vec2 facadeRoomLight(uvec2 panel, float wallV, uint buildingSeed, uint edgeSeed, float share) {
  // Undo the vertex curvature drop and place the floor in world height, so staggered parts of a
  // tower use the same occupancy where they meet.
  float wallBase = uCamPos.y + vRay.y + dot(vRay.xz, vRay.xz) / (2.0 * 6371000.0) - wallV;
  uint floorIndex = uint(int(round(wallBase / ${(FACADE_GLASS.HEIGHT_M * FACADE_ROOMS.ROWS_PER_FLOOR).toFixed(2)})))
    + panel.y / ${FACADE_ROOMS.ROWS_PER_FLOOR}u;
  uint floorSeed = winHash(buildingSeed ^ winHash(floorIndex));
  float rank = winRand(floorSeed);
  float dark = mix(${FACADE_ROOMS.DARK_FLOOR_SHARE[1].toFixed(2)}, ${FACADE_ROOMS.DARK_FLOOR_SHARE[0].toFixed(2)}, smoothstep(0.0, ${WINDOWS.LIT_SHARE.toFixed(2)}, share));
  if (rank < dark) return vec2(0.0);
  float activity = mix(${FACADE_ROOMS.FLOOR_ACTIVITY[0].toFixed(2)}, ${FACADE_ROOMS.FLOOR_ACTIVITY[1].toFixed(2)}, (rank - dark) / (1.0 - dark));
  float floorShare = min(1.0, share * activity / (1.0 - dark));

  // Divide each block into two rooms of varying widths, and stagger the blocks on each floor.
  uint blockWidth = ${FACADE_ROOMS.MIN_PANES + FACADE_ROOMS.MAX_PANES}u;
  uint layoutSeed = winHash(floorSeed ^ winHash(edgeSeed));
  uint col = panel.x + layoutSeed % blockWidth;
  uint block = col / blockWidth;
  uint divider = ${FACADE_ROOMS.MIN_PANES}u + winHash(layoutSeed + block) % ${FACADE_ROOMS.MAX_PANES - FACADE_ROOMS.MIN_PANES + 1}u;
  uint room = 2u * block + (col % blockWidth < divider ? 0u : 1u);
  uint roomSeed = layoutSeed ^ winHash(room + 0x3c6eu);
  return vec2(winRand(roomSeed) < floorShare ? fixedWindowIntensity(roomSeed) : 0.0, floorShare);
}

// Curtain walls reflect the sky across the full face. Mullions and pane variation fade out as the
// grid becomes too small to resolve, while the continuous reflection remains visible.
bool facadeGlassAt(inout vec3 c, vec2 uv, vec3 edge, vec2 fw, float fog) {
  float columns = max(1.0, round(edge.x / ${FACADE_GLASS.WIDTH_M.toFixed(2)}));
  vec2 size = vec2(edge.x / columns, ${FACADE_GLASS.HEIGHT_M.toFixed(2)});
  vec2 p = uv / size;
  vec2 width = max(fw / size, vec2(0.001));
  vec2 distanceToFrame = abs(fract(p + 0.5) - 0.5);
  vec2 bar = vec2(${FACADE_GLASS.MULLION_M.toFixed(3)}, ${FACADE_GLASS.RAIL_M.toFixed(3)}) / size;
  vec2 frame = (1.0 - smoothstep(bar, bar + width, distanceToFrame)) * (1.0 - smoothstep(vec2(0.16), vec2(0.40), width));
  float mullion = max(frame.x, frame.y);
  float show = textureVisibility(width);
  uint code = uint(int(edge.z));
  uvec2 panel = uvec2(max(floor(p), vec2(0.0)));
  uint edgeSeed = code & ${(1 << FACADE_SEED_BITS) - 1}u;
  uint seed = edgeSeed ^ winHash(panel.x + winHash(panel.y * 7919u));
  float r = winRand(seed);
  vec3 pane = c * vec3(0.57, 0.65, 0.74) * (1.0 + (r - 0.5) * 0.24 * show);
  pane = glassShine(pane, mix(0.5, r, show), fog);

  bool allNight = (code & ${FACADE_ALL_NIGHT}u) != 0u;
  float share = allNight ? ${WINDOWS.ALL_NIGHT_SHARE.toFixed(2)} * uLitFade : uLitShare;
  float buildingSeed = floor(edge.y / ${FACADE_PROFILE_M.toFixed(1)});
  float wallH = edge.y - buildingSeed * ${FACADE_PROFILE_M.toFixed(1)};
  bool fixedLight = edge.z < 0.0;
  float coverage = 0.0;
  if (uWindows == 2 && share > 0.0 && uv.y >= 0.0 && uv.y < wallH) {
    bool grouped = buildingSeed > 0.0;
    vec2 lamp = grouped ? facadeRoomLight(panel, uv.y, uint(buildingSeed) - 1u, edgeSeed, share)
      : vec2(r < share ? (fixedLight ? fixedWindowIntensity(seed) : 1.0) : 0.0, share);

    // Mullions lose detail before the light does. Average unresolved rooms along their floor,
    // then average the floors too when a pixel spans more than one floor.
    vec2 footprint = grouped ? width / vec2(${FACADE_ROOMS.MIN_PANES}.0, ${FACADE_ROOMS.ROWS_PER_FLOOR}.0) : width;
    vec2 blur = smoothstep(vec2(${FACADE_GLASS.LIGHT_FILTER[0].toFixed(2)}), vec2(${FACADE_GLASS.LIGHT_FILTER[1].toFixed(2)}), footprint);
    float filtered = max(blur.x, blur.y);
    float sampleWeight = lamp.x > 0.0 ? 1.0 - filtered : 0.0;
    float averageWeight = filtered * mix(lamp.y, share, blur.y) * ${FAR_WINDOWS.PANE_FILL.toFixed(2)};
    coverage = sampleWeight + averageWeight;
    if (coverage > 0.0) {
      float average = averageWeight / coverage;
      float dist = eyeDist(vRay);
      vec3 light = fixedLight
        ? fixedWindowGlow(mix(lamp.x, ${meanFixedWindowIntensity.toFixed(3)}, average), uWinEmit, dist, fog)
        : windowGlow(mix(windowLightColour(r / max(share, 1e-6), ${WINDOW_LIGHT.KELVIN_COOL_MIN.toFixed(1)}), kelvinRgb(4500.0), average), uWinEmit, dist, fog);
      pane = mix(pane, light, coverage);
    }
  }
  c = mix(c, mix(pane, c * 0.46, mullion), 1.0 - fog);
  return coverage * (1.0 - mullion) > 0.5;
}

float textureGrain(vec2 uv, vec2 fw, float scale) {
  float show = textureVisibility(fw / scale);
  if (show <= 0.0) return 0.0;
  vec2 cell = floor(uv / scale);
  vec2 f = smoothstep(vec2(0.0), vec2(1.0), fract(uv / scale));
  float a = mix(glitterHash(cell), glitterHash(cell + vec2(1.0, 0.0)), f.x);
  float b = mix(glitterHash(cell + vec2(0.0, 1.0)), glitterHash(cell + vec2(1.0, 1.0)), f.x);
  return (mix(a, b, f.y) - 0.5) * show;
}

vec3 surfaceTextureAt(vec3 c, vec2 uv, vec2 fw, int textureKind, float fog) {
  float clear = 1.0 - fog;
  if (textureKind == ${BUILDING_TEXTURE.PLASTER}) {
    float grain = 0.14 * textureGrain(uv, fw, 0.08) + 0.08 * textureGrain(uv, fw, 0.34);
    return c * (1.0 + clear * grain);
  }
  if (textureKind == ${BUILDING_TEXTURE.ROOF_TILE}) {
    vec2 p = uv / vec2(0.27, 0.34);
    vec2 w = fw / vec2(0.27, 0.34);
    float ribs = 0.13 * cos(6.283185 * p.x) * textureVisibility(vec2(w.x, 0.0));
    float lap = (1.0 - smoothstep(0.02, 0.13 + w.y, fract(p.y))) * textureVisibility(vec2(0.0, w.y));
    float tileTone = (glitterHash(floor(p)) - 0.5) * 0.18 * textureVisibility(w);
    return c * (1.0 + clear * (ribs - 0.23 * lap + tileTone));
  }
  if (textureKind == ${BUILDING_TEXTURE.ROOF_CAP}) {
    float along = fract(uv.x);
    float lip = 1.0 - smoothstep(0.01, 0.08 + fw.x, along);
    float overlap = 1.0 - smoothstep(0.04, 0.16 + fw.x, 1.0 - along);
    float tone = (glitterHash(vec2(floor(uv.x), 0.0)) - 0.5) * 0.18;
    return c * (0.94 + clear * textureVisibility(vec2(fw.x, 0.0)) * (tone - 0.28 * lip + 0.16 * overlap));
  }
  if (textureKind == ${BARRIER_TEXTURE.METAL} || textureKind == ${BUILDING_TEXTURE.ROOF_METAL} || textureKind == ${BUILDING_TEXTURE.SHUTTER}) {
    bool shutter = textureKind == ${BUILDING_TEXTURE.SHUTTER};
    float pitch = textureKind == ${BARRIER_TEXTURE.METAL} ? 0.25 : shutter ? 0.16 : 0.61;
    float p = (shutter ? uv.y : uv.x) / pitch;
    float w = (shutter ? fw.y : fw.x) / pitch;
    float edge = fract(p);
    float shadow = 1.0 - smoothstep(0.018, 0.06 + w, edge);
    float lip = 1.0 - smoothstep(0.015, 0.06 + w, 1.0 - edge);
    float sheetTone = 0.07 * (glitterHash(vec2(floor(p), 0.0)) - 0.5);
    return c * (1.0 + clear * textureVisibility(vec2(w, 0.0)) * (sheetTone + 0.22 * lip - 0.28 * shadow));
  }
  if (textureKind == ${BUILDING_TEXTURE.ROOF_FELT}) {
    float roll = uv.x / 0.95;
    float lap = 1.0 - smoothstep(0.025, 0.10 + fw.x / 0.95, fract(roll));
    float seams = ((glitterHash(vec2(floor(roll), 0.0)) - 0.5) * 0.12 - 0.18 * lap) * textureVisibility(vec2(fw.x / 0.95, 0.0));
    return c * (1.0 + clear * seams);
  }
  bool block = textureKind == ${BUILDING_TEXTURE.CEMENT_BLOCK};
  bool masonry = block || textureKind == ${BARRIER_TEXTURE.BRICK} || textureKind == ${BARRIER_TEXTURE.STONE};
  vec2 size = vec2(1.2, 0.75);
  if (block) size = vec2(0.40, 0.20);
  if (textureKind == ${BARRIER_TEXTURE.BRICK}) size = vec2(0.24, 0.08);
  if (textureKind == ${BARRIER_TEXTURE.STONE}) size = vec2(0.62, 0.28);
  vec2 p = uv / size, w = max(fw / size, vec2(0.001));
  float show = textureVisibility(w) * clear;
  if (show <= 0.0) return c;
  if (masonry) p.x += 0.5 * mod(floor(p.y), 2.0);
  vec2 edge = min(fract(p), 1.0 - fract(p));
  vec2 seam = 1.0 - smoothstep(vec2(0.008), vec2(0.02) + w, edge);
  float joint = max(seam.x, seam.y);
  float grain = fract(sin(dot(floor(p), vec2(127.1, 311.7))) * 43758.5453) - 0.5;
  float shade = 1.0 + grain * (masonry ? 0.18 : 0.08) - joint * (masonry ? 0.24 : 0.10);
  if (block) shade += 0.12 * textureGrain(uv, fw, 0.06);
  return mix(c, c * shade, show);
}
`;

const WORLD_DEPTH_PULL_GLSL = `
float depthPullM(vec3 wp, vec3 n) {
  if (aDepthLevel <= 0.0) return 0.0;
  vec3 e = toEye(wp);
  float unit = uOrthoFar > 0.0 ? max(${DEPTH_PULL.M.toFixed(4)}, uOrthoFar * ${DEPTH_PULL.ORTHO.toExponential(6)}) : ${DEPTH_PULL.M.toFixed(4)} + ${DEPTH_PULL.PER_M.toExponential(1)} * length(e);
  return aDepthLevel * unit / max(abs(dot(n, e / max(length(e), 1e-6))), ${DEPTH_PULL.SIN_MIN.toFixed(3)});
}
`;
const GROUND_MATERIAL_GLSL = `
bool hasRoadFrame(vec3 edge) {
  return edge.x < ${ROAD_EDGE + 0.5} || (edge.x == 0.0 && edge.y > 0.0 && edge.z == ${ROAD_SURFACE_UV}.0);
}
bool groundIsNatural(uint ramp) {
  // Raw terrain and filtered ground covers carry the snow flag, unlike paint.
  if ((ramp & ${MATERIAL_FLAG}u) == 0u) return (ramp & ${SNOW_FLAG}u) != 0u;
  uint id = ramp & ${PAYLOAD_MASK}u;
  return ${NATURAL_SURFACE_MATERIAL_IDS.map(id => `id == ${id}u`).join(' || ')}
    || (id >= ${MAT.TULIP_RED}u && id <= ${MAT.TULIP_VIOLET}u);
}
bool groundIsPaved(uint ramp) {
  uint id = ramp & ${PAYLOAD_MASK & ~PAVED_PARKING_FLAG}u;
  return (ramp & ${MATERIAL_FLAG}u) != 0u && (id == ${MAT.ASPHALT}u || id == ${MAT.CONCRETE}u
    || id == ${MAT.AIRFIELD_ASPHALT}u || id == ${MAT.AIRFIELD_CONCRETE}u
    || ${PAVED_GROUND_SURFACES.map((name) => `id == ${GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf(name)}u`).join(' || ')});
}
bool groundIsAsphalt(uint ramp) {
  uint id = ramp & ${PAYLOAD_MASK}u & ~${PAVED_PARKING_FLAG}u;
  return (ramp & ${MATERIAL_FLAG}u) != 0u && (id == ${MAT.ASPHALT}u || id == ${MAT.AIRFIELD_ASPHALT}u || id == ${TAGGED_ASPHALT_ID}u);
}
bool groundHasHardSurfaceFlags(uint ramp) {
  return (ramp & ${HARD_SURFACE_FLAGS}u) == ${HARD_SURFACE_FLAGS}u;
}
bool groundIsHardSurface(uint ramp) {
  uint id = ramp & ${PAYLOAD_MASK & ~(PAVED_PARKING_FLAG | PAVING_DIRECTION_MASK)}u;
  return groundHasHardSurfaceFlags(ramp) ||
    ((ramp & ${MATERIAL_FLAG}u) != 0u && (${HARD_SURFACE_MATERIAL_IDS.map(id => `id == ${id}u`).join(' || ')}));
}
uint groundLightingRamp(uint ramp) {
  // Keep the parking bit for surface selection, but never use it in a palette address.
  if ((ramp & ${MATERIAL_FLAG}u) != 0u) ramp &= ~${PAVED_PARKING_FLAG}u;
  return groundHasHardSurfaceFlags(ramp) ? ramp & ~${HARD_SURFACE_FLAGS}u : ramp;
}
bool groundCanSnow(uint ramp) {
  uint id = ramp & ${PAYLOAD_MASK}u;
  bool water = (ramp & ${MATERIAL_FLAG}u) != 0u && ${WATER_ID_GLSL};
  return (ramp & ${SNOW_FLAG}u) != 0u && !water && !groundIsAsphalt(ramp);
}
`;

const WORLD_PROJECT_GLSL = `
  // Move along the view ray in perspective, or adjust the clip depth in orthographic views.
  float pull = depthPullM(wp, n);
  vec3 drawn = pull > 0.0 && uOrthoFar <= 0.0 ? wp + normalize(uCamPos - wp) * min(pull, 0.5 * length(uCamPos - wp)) : wp;
  gl_Position = uProj * uView * vec4(drawn, 1.0);
  if (uOrthoFar > 0.0) gl_Position.z -= 2.0 * pull / uOrthoFar;
  vLogW = logW(gl_Position);
  gl_Position.z = depthZ(gl_Position);
`;

const PUDDLE_AXES_GLSL = `
uniform vec4 uPuddleFrame;
mat2 puddleAxes() {
  return mat2(uPuddleFrame.zw, -uPuddleFrame.w, uPuddleFrame.z);
}
`;

const EDGE_NOISE_UV_GLSL = `
uniform bool uEdgeNoiseTextured;
out vec2 vEdgeNoiseUV;
${PUDDLE_AXES_GLSL}
const mat2 edgeNoiseAxes = mat2(4, 3, -3, 4);
vec2 edgeNoiseUV(vec2 wxz) {
  // Use the generated vertex positions for both terrain and drapes. The frame's wrap
  // shifts both scales by whole repeats, so interpolation and origin rebases preserve the mask.
  return edgeNoiseAxes * (puddleAxes() * wxz + uPuddleFrame.xy) / ${EDGE_NOISE_UV_SPAN}.0;
}
`;

const [GRASS_FAR, GRASS_NEAR] = GRASS_DRAWS;

// The billboard turns with the eye, but its light must stay fixed in world space.
// Both passes shade the same material, including seasonal shifts and cast shadows.
const GRASS_LIGHT_VS = `
vec3 litGrass(vec3 leaf, vec4 light, float fog, vec3 haze) {
  vec3 colour = imageryShade(leaf, light.a * 11.0, 0u);
  return min(hazeMix(colour, haze, fog) * mix(light.rgb, vec3(1.0), fog), 1.0);
}
void grassColours(uint surfaceRamp, bool crop, bool wood, float variation, float height, float grassAutumn,
                  float fog, vec3 haze, out vec3 colour, out vec3 shadow) {
  vec3 ground = (surfaceRamp & ${MATERIAL_FLAG}u) != 0u ? vec3(0.31, 0.43, 0.18) : rgbOf(surfaceRamp);
  vec3 base = crop ? vec3(0.48, 0.45, 0.20) : wood ? vec3(0.18, 0.29, 0.12) : vec3(0.28, 0.41, 0.14);
  vec3 tip = crop ? vec3(0.76, 0.67, 0.34) : wood ? vec3(0.36, 0.49, 0.22) : vec3(0.52, 0.60, 0.26);
  vec3 leaf = mix(ground, mix(base, tip, variation), crop || wood ? 0.74 : 0.54);
  if (grassAutumn > 0.0) leaf = dryGrassTint(leaf, grassAutumn);
  const vec3 n = vec3(0.0, 1.0, 0.0);
  colour = litGrass(leaf, sceneLight(n, height), fog, haze);
  shadow = uShadowOn > 0.5 ? litGrass(leaf, sceneShade(n, directSunAt(height)), fog, haze) : colour;
}
`;

// x is the fraction of curved blades replaced by the ground, y the fraction of triangles.
const GRASS_FADE_GLSL = `
vec2 grassFade(float dist) {
  return mix(vec2(uVegetationBlend), vec2(1.0), smoothstep(
    vec2(${GRASS_NEAR.fadeFrom}.0, ${GRASS_FAR.fadeFrom}.0),
    vec2(${GRASS_NEAR.range}.0, ${GRASS_FAR.range}.0), vec2(dist)));
}
`;

const GROUND_BANDS_VS = `
layout(location=${GROUND_ATTR}) in vec4 aBand0;
layout(location=${GROUND_ATTR + 1}) in vec4 aBand1;
out highp vec4 vBandCoords;
flat out highp uvec4 vBands;
void groundBands() {
  uvec4 a = uvec4(aBand0), b = uvec4(aBand1);
  // The pool's second coordinate runs along the wall. Other bands use
  // those bits for the neighbouring ramp or paving direction.
  vBands = uvec4(a.y, a.z | (a.w << 16u), b.y, b.z | (b.w << 16u));
  vBandCoords = vec4(unpackHalf2x16(a.x | (a.y >= ${POOL_WALL}u ? a.w << 16u : 0u)),
                     unpackHalf2x16(b.x | (b.y >= ${POOL_WALL}u ? b.w << 16u : 0u)));
}
`;

export const WORLD_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in uint aRamp;
// buildings only (zero elsewhere): where the vertex is on a windowed facade (building-mesher
// BuildingMeshData.windows): u along the wall edge, v above the wall base; the edge's length, the
// wall height (0: no windows) and the edge's seed
layout(location=3) in vec2 aWinUV;
layout(location=4) in vec3 aWinEdge;
// terrain tiles only (zero elsewhere): x metres up to the border line of a coarser neighbour,
// y the tile edges (bits) it applies to; uCoarse: the edges whose neighbour is coarser now
layout(location=5) in vec2 aMorph;
// OSM ribbons on the ground's own faces only (zero elsewhere): their depth level (DEPTH_PULL)
layout(location=6) in float aDepthLevel;
// The material texture of a building surface (zero on untextured faces).
layout(location=7) in float aSurfaceTexture;
// Position in the fade below a roof eave (zero for other surfaces).
layout(location=8) in float aEaveShade;
layout(location=${SLOPE_ASPECT_ATTR}) in vec4 aTerrainSlope;
#ifdef TERRAIN_LIGHT
// Separate interpolants keep roads, water and objects flat in the same draw.
out mediump vec4 vReliefLit;
out mediump vec4 vReliefShade;
out mediump float vReliefCrease;
#ifdef GROUND_TRANSITIONS
out mediump float vReliefSnow;
#endif
#endif
layout(location=${VEGETATION_ATTR}) in float aVegetation;
#ifdef VEGETATION_TEXTURE
flat out float vVegetation;
flat out mediump vec3 vGrassLit;
flat out mediump vec3 vGrassShade;
uniform bool uVegetationEnabled;
#endif
#ifdef CROP_ROWS
layout(location=${CROP_ROWS_ATTR}) in vec4 aCropRows;
out vec2 vCropUV;
out vec2 vCropXZ;
flat out vec2 vCrop;
#endif
#ifdef GROUND_TRANSITIONS
${GROUND_BANDS_VS}
layout(location=${WATER_DISTANCE_ATTR}) in vec4 aWaterDistances;
out mediump vec4 vWaterDistances;
flat out highp uint vWaterBank;
out vec2 vGroundXZ;
flat out highp uint vGroundRamp;
uniform vec3 uParkingShift;
out float vGroundTemperature;
flat out vec2 vGroundSnow; // face coverage, woodland threshold offset
flat out float vGrassAutumn;
flat out mediump vec4 vGroundLight;
flat out mediump vec4 vGroundShade;
uniform bool uSnowEdge;
#endif
${GROUND_MATERIAL_GLSL}
#if defined(GROUND_TRANSITIONS) || defined(CITY_SURFACE)
${EDGE_NOISE_UV_GLSL}
out float vGroundHeight;
out mediump float vSideWeight;
float sideProjection(vec3 n) {
  // The sign selects the less stretched side projection in the noise frame.
  vec2 side = abs(edgeNoiseAxes * (puddleAxes() * n.xz));
  float weight = 1.0 - smoothstep(0.42, 0.82, abs(n.y));
  return side.x > side.y ? weight : -weight;
}
#endif
#ifdef BUILDING_SPILL
// Baked diffuse bounce from ordinary windows and windows that stay on all night.
layout(location=9) in vec2 aBuildingLight;
out vec3 vBuildingLight;
uniform float uLitShare;
uniform float uLitFade;
#endif
uniform int uCoarse;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec4 uOffset;
${PLACE_VS}${ORTHO_VS}
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uFogStart;
uniform float uFogEnd;
${FOG_GLSL}uniform int uTwoSided;
#ifdef CITY_SURFACE
flat out float vCityFog;
flat out vec3 vCitySurface;
#endif
flat out mediump vec3 vColor;
out float vLogW;
// Open surfaces: 1 for still water, sea and pools, 2 for a channel. Frozen faces use 0.
flat out float vWater;
out float vIceThaw;
// the haze along the ray (hazeAt), for open water's per-pixel haze (WORLD_FS)
out vec3 vHaze;
out vec3 vRay;
out vec2 vWinUV;
out vec2 vForkSize;
flat out vec3 vWinEdge;
out vec2 vSurfaceUV;
flat out highp int vSurfaceTexture;
// Receiver wetness and frame-wide screen reflection strength.
uniform vec2 uWetness;
uniform highp int uSpeckle;
flat out float vWet;
flat out highp uint vGroundMaterial;
out float vEaveShade;
// 1: a face of wooden boards (WOOD_FLAG), drawn by WORLD_FS boardsAt
flat out float vWood;
flat out float vSelfLit;
flat out float vElevated;
flat out mediump vec3 vStreetNormal;
// buildings with windows: a near-white RGB face shaded in this face's light (glow level kept), for
// what the facade paints in its own colours (WORLD_FS windowAt: the signs)
flat out vec3 vRef;
flat out float vCloudSun;
#ifdef CLOUD_GLOW
flat out float vCloudUnderside;
#endif
out float vDirectSun;
uniform highp int uWindows;
// the vertex's corner of its triangle (meshes are triangle lists): WORLD_FS draws the edges from it (renderer.wire)
out vec3 vBary;
${GLOW_VS}${EYE_GLSL}${RIM_GLSL}${SHADOW_RECEIVE_VS}${WORLD_DEPTH_PULL_GLSL}
${LIVE_AREA_COLOUR_GLSL}
#ifdef VEGETATION_TEXTURE
${GRASS_LIGHT_VS}
#endif
void main() {
  uint ramp = aRamp;
  uint pavingDirection = (ramp & ${MATERIAL_FLAG}u) != 0u ? ramp & ${PAVING_DIRECTION_MASK}u : 0u;
  ramp &= ~pavingDirection;
#ifdef LIVE_AREA_COLOURS
  ramp = liveAreaRamp(ramp);
#endif
  // RGB ramps use all 24 bits. Only materials carry the parking marker.
  bool parking = (ramp & ${MATERIAL_FLAG}u) != 0u && (ramp & ${PAVED_PARKING_FLAG}u) != 0u;
#ifdef GROUND_TRANSITIONS
  groundBands();
  uvec4 packedWater = uvec4(aWaterDistances);
  vWaterBank = packedWater.z | (packedWater.w << 16u);
  vWaterDistances = 1.0 - vec4(packedWater.x & 255u, packedWater.x >> 8u, packedWater.y & 255u, packedWater.y >> 8u) / 255.0;
  vGroundXZ = aPos.xz;
  vGroundRamp = ramp;
#endif
  ramp = groundLightingRamp(ramp);
  bool asphaltParking = parking && groundIsAsphalt(ramp);
  int corner = gl_VertexID % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
  vWinUV = aWinUV;
  vEaveShade = aEaveShade;
  vForkSize = aWinEdge.x < ${ROAD_FORK_WIDTH}.0
    ? vec2(${ROAD_FORK_WIDTH}.0 - aWinEdge.x, mod(aWinEdge.y, ${ROAD_SHARED_CUT}.0))
    : vec2(0.0);
  vWinEdge = aWinEdge;
  if (aWinEdge.x >= ${ROAD_PAINT.EDGE}.0) {
#ifdef GROUND_TRANSITIONS
    // Keep the paint colour in vGroundRamp. Shade the pavement beneath it like the road.
    ramp = ${MATERIAL_FLAG | MAT.ASPHALT}u | (ramp & ${GLOW_LEVEL_MASK << GLOW_SHIFT}u);
    float frame = aWinEdge.x - ${ROAD_PAINT.EDGE}.0;
    float lanes = floor(frame / ${ROAD_PAINT.LANE_STEP}.0);
    float width = mod(frame, ${ROAD_PAINT.LANE_STEP}.0);
    vWinEdge = lanes > 0.0 ? vec3(${ROAD_EDGE}.0, width, lanes) : vec3(0.0, width * 0.25, ${ROAD_SURFACE_UV}.0);
    // Paint overlays have no fork taper. Reuse the interpolator for local metres.
    vForkSize = aWinEdge.yz;
#else
    vWinEdge = vec3(0.0);
#endif
  }
  // A 50 km bias loses several millimetres during perspective interpolation.
  // Keep the end sign but remove most of the bias before rasterization.
  if (vWinEdge.x < ${ROAD_EDGE + 0.5} && vWinEdge.y >= 0.0) {
    vWinUV.x -= sign(aWinUV.x) * ${(ROAD_U_BASE - ROAD_U_INTERPOLATION_BIAS).toFixed(1)};
  }
  vWood = (ramp & ${WOOD_FLAG}u) != 0u ? 1.0 : 0.0;
  vSelfLit = (ramp & ${SELF_LIT_FLAG}u) != 0u ? 1.0 : 0.0;
  vElevated = (ramp & ${ELEVATED_SURFACE_FLAG}u) != 0u ? 1.0 : 0.0;
  vec3 wp = toWorld(aPos);
  if ((int(aMorph.y) & uCoarse) != 0) wp.y += aMorph.x;
  vec3 rel = wp - uCamPos;
  float d = length(rel.xz);
  float height = wp.y;
  vDirectSun = directSunAt(height);
  wp.y -= (d * d) / (2.0 * 6371000.0);
  vec3 n = normalize(toWorldDir(aNormal));
  vStreetNormal = n;
#if defined(GROUND_TRANSITIONS) || defined(CITY_SURFACE)
  vEdgeNoiseUV = edgeNoiseUV(wp.xz);
  vGroundHeight = height;
  vSideWeight = sideProjection(n);
#endif
  // two-sided lighting: a face seen from its back (thin plates such as fins, open meshes) is lit
  // by the normal of the side the eye sees, not the other side's
  if (uTwoSided == 1 && dot(n, toEye(wp)) < 0.0) n = -n;
  float aSlopeAspect = aTerrainSlope.x;
  vec3 lightNormal = n;
#ifdef TERRAIN_LIGHT
  // Only terrain supplies the normal. Scalar OSM attributes read back as (aspect, 0, 0, 1).
  float roughness = -1.0;
  float clearance = 0.0;
  vReliefCrease = 0.0;
  if (uSpeckle == 1 && aTerrainSlope.z > 0.0 && vSelfLit < 0.5 && vElevated < 0.5
      && !parking && !groundHasHardSurfaceFlags(aRamp) && groundIsNatural(ramp)) {
    vec3 broad = normalize(toWorldDir(aTerrainSlope.yzw));
    // Keep the grain continuous across the thin triangles cut by switchbacks.
    vSideWeight = sideProjection(broad);
    // Climate colours can encode rock as RGB. Use the shared DEM slope for those faces.
    bool rock = (ramp & ${MATERIAL_FLAG}u) != 0u && (ramp & ${PAYLOAD_MASK}u) == ${MAT.ROCK}u;
    float slope = rock ? 1.0 : 1.0 - smoothstep(0.64, 0.97, broad.y);
    float contrast = max(dot(broad, uSun), 0.0) - max(dot(n, uSun), 0.0);
    float delta = abs(contrast);
    float crease = smoothstep(0.08, 0.30, delta * vDirectSun);
    // Let a fold expose or hide local outcrops instead of lighting the entire triangle uniformly.
    vReliefCrease = sign(contrast) * crease;
    lightNormal = normalize(mix(broad, n, crease * mix(0.08, 0.17, slope)));
    roughness = mix(0.09, 0.94, slope);
    // Ray clearance measured along the slope normal per horizontal metre toward the sun.
    clearance = max(0.0, dot(lightNormal, uSun)) / max(0.08, length(uSun.xz));
  }
#endif
  vec4 light = sceneLight(lightNormal, height);
  float fog = fogAt(rel, uCamPos.y);
#ifdef CITY_SURFACE
  vCityFog = fog;
#endif
  uint id = ramp & ${PAYLOAD_MASK}u;
  bool water = (ramp & ${MATERIAL_FLAG}u) != 0u && ${WATER_ID_GLSL};
  // the climate at the foot of the face: a building's face without windows (aWinEdge 0) carries its
  // height over the building's ground in aWinUV.y, so its roof takes snow as that ground does
  float footY = aWinEdge == vec3(0.0) ? wp.y - aWinUV.y : wp.y;
  vec3 climatePos = vec3(wp.x, footY + (d * d) / (2.0 * 6371000.0), wp.z);
  // Keep the actual climate for neighbouring covers. Shift only the material's snow/ice test.
  float climateC = water ? climateTemp(climatePos) : climateTemp(climatePos, aSlopeAspect);
  float snowOffset = uSpeckle == 1 && aVegetation == ${VEGETATION.woodland}.0 ? ${CLIMATE.FOREST_SNOW_DELAY_C}.0 : 0.0;
  bool flowing = water && id == ${MAT.WATER}u && pavingDirection != 0u;
  float tempC = climateC + (flowing ? ${(CLIMATE.ICE_C - CLIMATE.FLOW_ICE_C).toFixed(1)} : snowOffset);
  float grassAutumn = uSpeckle == 1 && aVegetation == ${VEGETATION.grass}.0 && vElevated < 0.5
    ? grassAutumnWeight(ramp, n.y, tempC, climatePos.z) : 0.0;
  vIceThaw = ramp == ${ICE_ROAD_RAMP}u ? iceThaw(tempC) : 0.0;
  bool snowCover = (ramp & ${SNOW_FLAG}u) != 0u && tempC <= ${CLIMATE.SNOW_C.toFixed(1)};
  bool surfaceSnow = false;
#ifdef GROUND_TRANSITIONS
  vGroundTemperature = climateC;
  vGroundSnow = vec2(float(snowCover), snowOffset);
  vGrassAutumn = grassAutumn;
  surfaceSnow = uSnowEdge && vElevated <= 0.5 && groundCanSnow(ramp);
#endif
#ifdef VEGETATION_TEXTURE
  float crops = aCropRows.z > 0.0 ? ${VEGETATION.crop}.0 : 0.0;
  vVegetation = surfaceSnow || tempC > ${CLIMATE.SNOW_C.toFixed(1)} ? max(aVegetation, crops) : 0.0;
#endif
#ifdef CROP_ROWS
  vCropUV = aCropRows.xy;
  vCropXZ = aPos.xz;
  vCrop = vec2(snowCover && !surfaceSnow ? 0.0 : aCropRows.z, aCropRows.w);
#endif
  vSurfaceTexture = snowCover ? -1 : int(aSurfaceTexture);
  vSurfaceUV = aWinUV;
  if (vSurfaceTexture >= ${BUILDING_TEXTURE.ROOF_TILE} && vSurfaceTexture <= ${BUILDING_TEXTURE.SHUTTER}) {
    // Project onto the roof plane: u along the eave and v down the slope, in tile coordinates.
    vec3 eave = vec3(aNormal.z, 0.0, -aNormal.x);
    eave = dot(eave, eave) > 1e-8 ? normalize(eave) : vec3(1.0, 0.0, 0.0);
    vSurfaceUV = vec2(dot(aPos, eave), dot(aPos, cross(eave, aNormal)));
  }
  vGroundMaterial = (!snowCover || surfaceSnow) && (ramp & ${MATERIAL_FLAG}u) != 0u && id >= ${GROUND_SURFACE_START}u
    && id < ${GROUND_SURFACE_START + GROUND_SURFACE_NAMES.length}u ? id | pavingDirection : 0u;
  // Pools and flowing water reuse the heading bits without the dry surface pattern.
  if (water && id == ${MAT.POOL}u) vGroundMaterial = pavingDirection;
  bool airfield = (ramp & ${MATERIAL_FLAG}u) != 0u && (id == ${MAT.AIRFIELD_CONCRETE}u || id == ${MAT.AIRFIELD_ASPHALT}u);
  if (airfield) vGroundMaterial = id | pavingDirection;
  // A crossing is a separate paint mesh. The ground pass only wets marked parking.
  bool paved = groundIsPaved(ramp) || (hasRoadFrame(aWinEdge) && groundIsHardSurface(aRamp));
#ifdef CITY_SURFACE
  bool natural = uSpeckle == 1 && groundIsNatural(ramp) && vSelfLit < 0.5 && vElevated < 0.5 && n.y >= 0.0;
  vCitySurface = vec3(float(paved), snowCover ? 0.18 : 1.0, float(natural));
#endif
  bool paint = id == ${ZEBRA_WHITE}u || id == ${ZEBRA_YELLOW}u;
  // Untextured roofs carry the height above the building foot just as tiled roofs do.
  bool roof = aWinEdge == vec3(0.0) && aWinUV.y > 0.0 && n.y > 0.0;
  vWet = 0.0;
  if (!snowCover || surfaceSnow) {
    if (uWindows > 0) vWet = roof ? uWetness.x : 0.0;
    else if (uSpeckle == 1 ? parking || airfield : paved || paint) vWet = uWetness.x * smoothstep(0.25, 0.80, n.y);
  }
  bool open = water && !frozenWater(ramp, tempC);
  if (open && flowing) vGroundMaterial = pavingDirection;
  // open water takes its haze per pixel (WORLD_FS): its faces are far too large for one haze each
  float faceFog = open ? 0.0 : fog;
  if (!open && water && id == ${MAT.SEA}u && uOrthoFar <= 0.0) {
    vec3 ray = wp - uCamPos;
    faceFog = max(faceFog, surfaceHorizonFog(ray.y / max(length(ray), 1e-4), uCamPos.y));
  }
  vHaze = hazeAt(rel);
  if (!water) vHaze = landHaze(vHaze, vDirectSun, uWindows > 0 ? 1.0 : 0.0);
  // Warm the sunlit air above the shadowed valley. The effect follows
  // the sun-facing slope and fades as the beam sets below the ridge.
  if (uClearDusk > 0.0 && height > 0.0 && !water) {
    float ridge = smoothstep(0.0, 1600.0, height) * smoothstep(-0.026, 0.0, uSun.y)
                * (1.0 - smoothstep(0.02, 0.10, uSun.y));
    float exposure = smoothstep(0.0, 0.40, dot(n, uSun)) * vDirectSun;
    vHaze = mix(vHaze, vec3(1.0, 0.73, 0.57), uClearDusk * ridge * exposure);
  }
#ifdef VEGETATION_TEXTURE
  if (uVegetationEnabled && vVegetation > 0.0) {
    // Taller, lighter blades cover more of a pixel than short ones.
    grassColours(ramp, vVegetation == ${VEGETATION.crop}.0, vVegetation == ${VEGETATION.woodland}.0,
      0.59, height, vVegetation == ${VEGETATION.grass}.0 ? grassAutumn : 0.0, fog, vHaze, vGrassLit, vGrassShade);
  }
#endif
  // in the sun and, where a cast shadow would darken it, in the shade: both at once (shadeColours)
  vec4 shade = sceneShade(lightNormal, vDirectSun);
  if (!snowCover && !water && (uWindows > 0 || (uSpeckle == 1 && !asphaltParking))) {
    light = sunlitSurface(light, shade, uWindows > 0 ? 1.0 : 0.0);
  }
  bool shaded = uShadowOn > 0.5 && light.a > shade.a;
#ifdef GROUND_TRANSITIONS
  // The wet bank is lit as ground on both sides of the waterline.
  vGroundLight = water ? sunlitSurface(light, shade, 0.0) : light;
  vGroundShade = shaded ? shade : light;
#endif
  vec3 lit, dim;
  shadeColours(ramp, light.a * 11.0, light.rgb, shade.a * 11.0, shade.rgb, shaded, faceFog, vHaze, tempC, grassAutumn, lit, dim);
#ifdef GROUND_TRANSITIONS
  // The ground pass has no road tint. Match adjacent winter roads without darkening the fog.
  if (asphaltParking && uSpeckle == 1) {
    vec3 tint = 1.0 + uParkingShift * (1.0 - faceFog);
    lit *= tint;
    dim *= tint;
  }
#endif
#ifdef BUILDING_SPILL
  vBuildingLight = vec3(0.0);
  if (uWindows == 2 && any(greaterThan(aBuildingLight, vec2(0.0)))) {
    vec3 albedo = snowCover ? lutColor(${MAT.SNOW}u * 16u + 11u)
      : (ramp & ${MATERIAL_FLAG}u) != 0u ? lutColor(id * 16u + 11u) : rgbOf(ramp);
    vec3 ordinary = vec3(1.0, 0.76, 0.54) * (aBuildingLight.x * uLitShare);
    vec3 allNight = vec3(1.0, 0.89, 0.75) * (aBuildingLight.y * uLitFade * ${WINDOWS.ALL_NIGHT_SHARE.toFixed(2)});
    vec3 bounce = 0.60 * (1.0 - fog) * srgbToLinear(albedo) * (ordinary + allNight);
    // Interpolate the display-space increment so fragments only add it before texturing.
    vec3 base = shaded ? dim : lit;
    vBuildingLight = max(vec3(0.0), linearToSrgb(srgbToLinear(base) + bounce) - base);
  }
#endif
  vColor = vSelfLit > 0.5 ? lit : min(lit + rimLight(n, wp, fog), 1.0);
  vShade = shaded ? dim : vColor;
#ifdef TERRAIN_LIGHT
  vReliefLit = vec4(vColor, roughness);
  vReliefShade = vec4(vShade, clearance);
#ifdef GROUND_TRANSITIONS
  vReliefSnow = vGroundSnow.x;
#endif
#endif
  // a cloud deck's underside (uCloudSun: the clouds overhead only): the sun shows through it, per
  // pixel (WORLD_FS); less through the haze
  vCloudSun = uCloudSun > 0.0 && aNormal.y < -0.5 ? 1.0 - 0.5 * fog : 0.0;
#ifdef CLOUD_GLOW
  vCloudUnderside = smoothstep(0.0, 0.65, -aNormal.y);
#endif
  shadowCoord(wp, n);
  vRef = uWindows > 0 && aWinEdge.y > 0.0
    ? shadeColour((ramp & ${GLOW_LEVEL_MASK << GLOW_SHIFT}u) | 0xf0f0f0u, light.a * 11.0, fog, light.rgb, vHaze, 99.0)
    : vec3(0.0);
  vWater = open ? (flowing ? 2.0 : 1.0) : 0.0;
  vRay = wp - uCamPos;
${WORLD_PROJECT_GLSL}
}
`;

// Relative terrain height occupies 19 bits at 4096 steps per metre across the 100 m window.
const GRASS_HEIGHT_BITS = 19;
const GRASS_HEIGHT_MASK = (1 << GRASS_HEIGHT_BITS) - 1;
const GRASS_COVERAGE_SHIFT = GRASS_HEIGHT_BITS + 2;

const PUDDLE_NOISE_GLSL = `
// The base rotation has length 5, giving a 3.2 m noise cell.
const float puddleGrid = 16.0;
float puddleCell(vec2 cell, float period) {
  return waterRand(mod(cell + 0.5 * period, period) - 0.5 * period, 67.0);
}
float periodicPuddleNoise(vec2 p, float period) {
  vec2 cell = floor(p);
  vec2 f = smoothstep(vec2(0.0), vec2(1.0), fract(p));
  float a = mix(puddleCell(cell, period), puddleCell(cell + vec2(1, 0), period), f.x);
  float b = mix(puddleCell(cell + vec2(0, 1), period), puddleCell(cell + vec2(1, 1), period), f.x);
  return mix(a, b, f.y);
}
float puddleNoise(vec2 p) { return periodicPuddleNoise(p, ${PUDDLE_PERIOD_M}.0 / puddleGrid); }
`;

const EDGE_NOISE_SAMPLE_GLSL = `
uniform bool uEdgeNoiseTextured;
vec2 edgeNoiseAt(vec2 uv, float footprint) {
  return surfaceNoise(uv, ${(EDGE_NOISE_UV_SPAN / 5).toFixed(2)}, footprint);
}
`;

// Share the edge texture with the ground and buildings. Integer multiples of
// 1/8 repeat exactly when the 8192 m weather frame wraps. Mips average out
// smaller features independently at oblique angles and at altitude.
const GROUND_DETAIL_GLSL = `
in float vGroundHeight;
#ifdef TERRAIN_LIGHT
mat2 puddleAxes();
float reliefHeight(vec2 uv, float footprint) {
  // Reuse the repeating ground field at half frequency. One noise cell spans 6.4 m.
  vec4 h = surfaceLayers(uv, ${(2 * EDGE_NOISE_UV_SPAN / 5).toFixed(2)}, footprint);
  return dot(h.rba, vec3(0.55, 0.30, 0.15));
}
vec3 reliefColour(vec3 colour, vec2 uv, float footprint) {
  if (!useReliefLight()) return colour;
  float roughness = max(vReliefLit.w, 0.46 * abs(vReliefCrease));
  vec3 dim = vReliefShade.rgb;
  // Test three local horizons toward the sun. The existing shadow already removes the beam
  // under trees and ridges, so the micro-shadow can only remove what is still visible.
  float fade = 1.0 - smoothstep(1.5, 6.0, footprint);
  fade *= smoothstep(0.10, 0.18, roughness);
  if (fade > 0.0 && uSun.y > 0.0 && colour != dim) {
    vec2 sun = uSun.xz / max(length(uSun.xz), 0.001);
    vec2 stepUV = mat2(4, 3, -3, 4) * (puddleAxes() * sun) / ${(2 * EDGE_NOISE_UV_SPAN).toFixed(1)};
    vec2 p = uv * 0.5;
    float here = reliefHeight(p, footprint);
    float horizon = (reliefHeight(p + 2.0 * stepUV, footprint) - here) / 2.0;
    horizon = max(horizon, (reliefHeight(p + 5.0 * stepUV, footprint) - here) / 5.0);
    horizon = max(horizon, (reliefHeight(p + 11.0 * stepUV, footprint) - here) / 11.0);
    // Sample obliquely through the rock so steep cuts do not stretch every shadow into a stripe.
    const float span = ${(EDGE_NOISE_UV_SPAN / 5).toFixed(2)};
    vec2 chipsUV = uv + vec2(0.6, -0.8) * (vGroundHeight / span);
    float chips = surfaceLayers(chipsUV, span, footprint).a;
    float feather = 0.22 + 0.12 * footprint;
    float clearance = vReliefShade.w * (1.0 - 0.46 * vReliefCrease);
    float blocked = smoothstep(-feather, feather, roughness * (16.0 * horizon - 0.95 * chips) - clearance);
    colour = mix(colour, dim, 0.88 * roughness * fade * blocked);
  }
  return colour;
}
#endif
uniform vec2 uLandscapeShift;
in mediump float vSideWeight;
vec2 landscapeUV(vec2 uv) {
  // Undo the small-scale 3-4-5 rotation and sample a single repeat per
  // world-frame period. With 64 cells, the broad spots are about 100 m wide.
  return mat2(4, -3, 3, 4) * uv * ${(EDGE_NOISE_UV_SPAN / (25 * PUDDLE_PERIOD_M)).toFixed(6)};
}
struct LandscapePattern {
  float tone;
  float dryness;
  float contrast;
};
const LandscapePattern uniformLandscape = LandscapePattern(0.0, 0.0, 0.0);
LandscapePattern landscapePattern(vec2 uv, float footprint) {
  vec2 regionUV = landscapeUV(uv);
  const float spotSpan = ${PUDDLE_PERIOD_M}.0;
  const float maskSpan = ${PUDDLE_PERIOD_M * LANDSCAPE_MASK_SCALE}.0;
  // A rotated intermediate scale breaks up the repeated spot pattern across the landscape.
  // Integer coefficients preserve the phase when the weather frame wraps.
  vec2 maskUV = (regionUV + uLandscapeShift) / ${LANDSCAPE_MASK_SCALE}.0 + vec2(0.42, 0.27);
  float mask = surfaceNoise(maskUV, maskSpan, footprint).r;
  vec2 swath = surfaceLayers(mat2(4, 3, -3, 4) * maskUV, maskSpan / 5.0, footprint).ba;
  vec2 spots = surfaceLayers(regionUV + vec2(0.17, 0.62) + 0.014 * swath, spotSpan, footprint).ba;
  float coverage = smoothstep(-0.14, 0.20, mask + 0.55 * swath.x);

  // Dry grass collects in patches with broken edges. Fade small contours before they shimmer.
  float feather = max(0.025, 0.85 * footprint * ${EDGE_NOISE_CELLS}.0 / spotSpan);
  float moisture = 0.44 * swath.x - 0.85 * spots.x + 0.22 * spots.y;
  float dry = smoothstep(-feather, feather, -moisture - 0.08) - 0.27;
  float strength = mix(0.37, 1.0, coverage) * (1.0 - smoothstep(12.0, 65.0, footprint));
  float tone = 0.38 * mask + 0.24 * swath.x + strength * (0.25 * spots.x + 0.15 * dry);
  float dryness = 0.34 * mask - 0.60 * swath.x + strength * (0.44 * spots.y + 0.67 * dry);
  return LandscapePattern(tone, dryness, mix(0.90, 2.25, coverage));
}
vec3 landscapeColour(vec3 c, LandscapePattern pattern, float clear) {
  float green = smoothstep(0.0, 0.10, c.g - c.b) * smoothstep(-0.05, 0.04, c.g - c.r);
  vec3 dry = green * pattern.dryness * vec3(0.36, 0.09, 0.02);
  return c * (1.0 + clear * (pattern.tone + dry));
}
vec3 planarDetail(vec3 c, vec2 uv, float footprint, float clear, bool paved, float contrast) {
  const float span = ${(EDGE_NOISE_UV_SPAN / 5).toFixed(2)};
  vec4 broad = surfaceLayers(uv * 0.125, span * 8.0, footprint);
  vec4 patches = surfaceLayers(mat2(0.5, -0.5, 0.5, 0.5) * uv, span, footprint * 0.707);
  float grit = edgeNoiseAt(uv * 4.0, footprint * 4.0).r;
  float grain = footprint < 0.5 ? edgeNoiseAt(uv * 32.0, footprint * 32.0).r : 0.0;
  if (paved) {
    return c * (1.0 + clear * (0.055 * broad.r + 0.11 * patches.r + 0.18 * grit + 0.25 * grain));
  }
  // Dry patches are warmer and paler. Keep the hue of bare rock and snow.
  float green = smoothstep(0.0, 0.12, c.g - c.b) * smoothstep(-0.05, 0.04, c.g - c.r);
  vec2 relief = contrast > 0.0 ? contrast * vec2(broad.a, patches.a) : vec2(broad.r, patches.r);
  vec3 dry = green * (relief.x + 0.6 * relief.y) * vec3(0.16, 0.02, -0.08);
  return c * (1.0 + clear * (dry + 0.20 * relief.x + 0.18 * relief.y + 0.23 * grit + 0.21 * grain));
}
// Only the material grain follows the slope. Geographic masks stay in XZ.
vec3 groundDetail(vec3 c, vec2 uv, float footprint, float heightWidth, float clear, bool paved, float contrast) {
  float side = abs(vSideWeight);
  float h = vGroundHeight / ${(EDGE_NOISE_UV_SPAN / 5).toFixed(2)};
  vec2 sideUV = vSideWeight > 0.0 ? vec2(uv.y, h) : vec2(h, uv.x);
  // Gentle slopes and cliffs each need just one sample per octave.
  vec3 base = planarDetail(c, side == 1.0 ? sideUV : uv, side == 1.0 ? max(footprint, heightWidth) : footprint, clear, paved, contrast);
  if (side == 0.0 || side == 1.0) return base;
  return mix(base, planarDetail(c, sideUV, max(footprint, heightWidth), clear, paved, contrast), side);
}
`;

const GROUND_SNOW_GLSL = `
in vec2 vEdgeNoiseUV;
uniform bool uSnowEdge;
float groundSnowMask(vec2 wxz, float temperature, float footprint) {
  float delta = ${CLIMATE.SNOW_C.toFixed(1)} - temperature;
  // The noise octaves can only affect a narrow climate band. Leave most land pixels cheap.
  if (abs(delta) >= 0.25) return step(0.0, delta);
  // A 12.8 m cell with a smaller 4.5 m octave, plus close-up snowdrift detail.
  const float scale = 4.0 * puddleGrid;
  const float period = ${PUDDLE_PERIOD_M}.0 / scale;
  float noise;
  float fine = 1.0 - smoothstep(0.25, 1.5, footprint);
  if (uEdgeNoiseTextured) {
    noise = 0.355 * edgeNoiseAt(vEdgeNoiseUV * 0.25, footprint * 0.25).g;
    if (fine > 0.0) noise += 0.055 * fine * edgeNoiseAt(vEdgeNoiseUV * 1.5, footprint * 1.5).r;
  } else {
    vec2 p = mat2(4, 3, -3, 4) * (puddleAxes() * wxz + uPuddleFrame.xy) / scale;
    noise = 0.28 * (periodicPuddleNoise(p, period) - 0.5);
    if (footprint < 4.5) {
      noise += 0.075 * (1.0 - smoothstep(1.3, 4.5, footprint)) * (periodicPuddleNoise(mat2(2, 2, -2, 2) * p, period) - 0.5);
    }
    if (fine > 0.0) noise += 0.055 * fine * (puddleNoise(p * 4.0) - 0.5);
  }
  float feather = clamp(0.0015 + 0.009 * footprint, 0.002, 0.030);
  return smoothstep(-feather, feather, delta + noise);
}
`;

const GROUND_MASK_GLSL = `
uniform bool uGroundBlend;
in highp vec4 vBandCoords;
flat in highp uvec4 vBands;
// Track the nearest bank independently of dry cover edges and changes in current.
// A narrow beach can have both in the same pixel's search radius.
struct Coast {
  float metres;
  uint land;
  bool sandy;
  float seaMetres;
  float channelWidth;
  float rise;
  float flowDistance;
};
const float coastReach = ${(COAST_WIDTH_M * GROUND_BLEND_REACH).toFixed(1)};
const Coast noCoast = Coast(coastReach, 0u, false, coastReach, 0.0, 0.0, coastReach);
struct Coping {
  float metres;
  float t;
  float span;
};
const float copingWidth = 0.36;
const float copingMaxPixel = 0.50;
const Coping noCoping = Coping(1.0, 0.0, 0.0);
float groundMask(vec2 wxz, float footprint, float widePixel, bool showCoping,
                 out uint other, out uint otherPlants, out Coping coping) {
  coping = noCoping;
  other = 0u;
  otherPlants = 0u;
  if (!uGroundBlend || widePixel >= 14.0 || vBands.x == 0u) return 0.0;
  float best = ${GROUND_BLEND_REACH.toFixed(2)};
  float signedDistance = 0.0;
  float bandWidth = 0.0;
  bool positive = false;
  bool oneSided = false;
  bool dune = false;
  for (int i = 0; i < 4; i += 2) {
    uint meta = vBands[i], info = vBands[i + 1];
    if (meta == 0u) break;
    float distance = vBandCoords[i];
    if (meta >= ${POOL_WALL}u) {
      if (showCoping) {
        float span = unpackHalf2x16(info).x;
        float along = vBandCoords[i + 1];
        float nearest = clamp(along, 0.0, span);
        float d = length(vec2(distance, along - nearest));
        if (d < coping.metres) coping = Coping(d, nearest / span, span);
      }
      continue;
    }
    uint code = meta & 255u;
    if (code == ${PAVING_EDGE_REF_CM}u || (code != ${DUNE_EDGE}u && footprint >= 4.0)) continue;
    float width = code == ${DUNE_EDGE}u ? ${DUNE_WIDTH_M}.0 : float(code) * 0.01;
    float rank = distance / width + ((meta & ${COLOUR_PENALTY}u) != 0u ? 0.16 : 0.0);
    if (rank >= best) continue;
    best = rank;
    dune = code == ${DUNE_EDGE}u;
    positive = (meta & ${POSITIVE_SIDE}u) != 0u;
    oneSided = (meta & ${ONE_SIDED}u) != 0u;
    signedDistance = positive ? distance : -distance;
    bandWidth = width;
    other = info;
    otherPlants = (meta >> ${PLANT_SHIFT}u) & 3u;
  }
  if (bandWidth <= 0.0) return 0.0;
  if (dune) footprint = widePixel;

  // Both sides use the same world-space contour. Shorter waves fit narrow road verges,
  // while the broad and fine octaves roughen field boundaries at different scales.
  float density = bandWidth < 0.55 ? 8.0 : bandWidth < 1.2 ? 4.0 : 1.0;
  float noise;
  if (uEdgeNoiseTextured) {
    noise = 2.14 * edgeNoiseAt(vEdgeNoiseUV * density, footprint * density).r;
  } else {
    vec2 p = mat2(4, 3, -3, 4) * (puddleAxes() * wxz + uPuddleFrame.xy) * (density / puddleGrid);
    noise = 1.52 * (puddleNoise(p) - 0.5);
    float fine = 1.0 - smoothstep(0.12, 0.60, footprint * density);
    if (fine > 0.0) noise += 0.62 * fine * (puddleNoise(mat2(2, 2, -2, 2) * p) - 0.5);
  }
  if (dune && uEdgeNoiseTextured) {
    // Wind-shaped lobes at 26 m, grass patches at 3 m, then sparse clumps.
    noise = 1.48 * edgeNoiseAt(vEdgeNoiseUV * 0.125, footprint * 0.125).r
          + 0.36 * noise + 0.47 * edgeNoiseAt(vEdgeNoiseUV * 4.0, footprint * 4.0).r;
  }
  float aa = clamp(0.25 * footprint / bandWidth, 0.0, 0.42);
  float feather = (dune ? 0.72 : 0.35) + aa;
  float side = smoothstep(-feather, feather, signedDistance / bandWidth + noise);
  float influence = (1.0 - smoothstep(1.0, ${GROUND_BLEND_REACH.toFixed(2)}, abs(signedDistance) / bandWidth))
    * (1.0 - (dune ? smoothstep(6.0, 14.0, footprint) : smoothstep(2.7, 4.0, footprint)));
  float edgeDistance = abs(signedDistance) / bandWidth;
  float drapeDistance = edgeDistance + noise * smoothstep(0.0, 0.40, edgeDistance) * 0.62;
  float blend = (oneSided ? 1.0 - smoothstep(0.03, 0.80 + aa, drapeDistance) : positive ? 1.0 - side : side) * influence;
  if ((other & ${MATERIAL_FLAG}u) != 0u) other &= ~${PAVED_PARKING_FLAG}u;
  return blend;
}
`;

/** The same planting footprint is used by the crop colour and the nearby blade placement. */
const CROP_BED_GLSL = `
in vec2 vCropUV;
in vec2 vCropXZ;
flat in vec2 vCrop;
uniform highp sampler2D uCropEdges;
uniform bool uGroundPatterns;

vec4 cropEdgeTexel(int i) {
  int width = textureSize(uCropEdges, 0).x;
  return texelFetch(uCropEdges, ivec2(i % width, i / width), 0);
}

float cropEdgeDistance(vec2 p, float area, float limit) {
  float halfSide = cropEdgeTexel(0).x;
  if (halfSide <= 0.0) return limit;
  const int side = ${CROP_EDGE_GRID};
  ivec2 cell = ivec2(clamp((p / halfSide + 1.0) * (0.5 * float(side)), 0.0, float(side - 1)));
  ivec2 range = ivec2(cropEdgeTexel(1 + cell.y * side + cell.x).xy);
  float best = limit * limit;
  for (int i = range.x; i < range.y; i++) {
    vec2 entry = cropEdgeTexel(i).xy;
    if (entry.y != area && entry.y != ${CROP_SHARED_EDGE}.0) continue;
    vec4 edge = cropEdgeTexel(int(entry.x));
    vec2 d = edge.zw - edge.xy;
    float t = clamp(dot(p - edge.xy, d) / max(dot(d, d), 1e-8), 0.0, 1.0);
    vec2 delta = p - (edge.xy + t * d);
    best = min(best, dot(delta, delta));
  }
  return sqrt(best);
}

vec4 cropBed(vec2 cropWidth, float cropAA, float rowReach) {
  bool allotment = vCrop.x == ${CROP_ROWS_KIND.allotments}.0;
  float pitch = allotment ? ${CROP_ROW_STYLE.allotments.pitchM} : ${CROP_ROW_STYLE.farmland.pitchM};
  float row = vCropUV.y / pitch;
  float rowWidth = cropWidth.y / pitch;
  float rowDetail = 1.0 - smoothstep(0.18, 0.55, rowWidth);
  float fill = allotment ? ${CROP_ROW_STYLE.allotments.fill} : ${CROP_ROW_STYLE.farmland.fill};
  float grain = 0.0;
  if (uGroundPatterns) {
    vec2 p = mat2(4, 3, -3, 4) * vCropUV;
    if (uEdgeNoiseTextured) {
      grain = edgeNoiseAt(p * (3.0 / ${EDGE_NOISE_UV_SPAN}.0), max(cropWidth.x, cropWidth.y) * 3.0).r;
    } else {
      vec2 seed = p * (3.0 / puddleGrid);
      grain = 0.75 * (puddleNoise(seed) - 0.5) + 0.25 * (puddleNoise(mat2(2, 2, -2, 2) * seed) - 0.5);
    }
  }
  float rowAA = max(uGroundPatterns ? 0.14 / pitch : 0.0001, 0.5 * rowWidth);
  float edgeOfRow = abs(fract(row + 0.5) - 0.5) - grain * (0.68 / pitch) * rowDetail;
  float ridge = 1.0 - smoothstep(fill * 0.5 - rowAA, fill * 0.5 + rowAA, edgeOfRow);
  float plantingCoverage = mix(fill, ridge, rowDetail);
#ifdef VEGETATION_TEXTURE
  // Integrate the periodic planted strips along the ray. Stems in front of the
  // soil hide the furrow when looking across rows, but leave it open along them.
  float span = rowReach / pitch;
  if (abs(span) > rowAA) {
    vec2 ends = row + vec2(0.0, span) + 0.5 * fill;
    vec2 integral = floor(ends) * fill + min(fract(ends), vec2(fill));
    float average = clamp((integral.y - integral.x) / span, 0.0, 1.0);
    plantingCoverage = mix(plantingCoverage, mix(fill, average, rowDetail), smoothstep(rowAA, 3.0 * rowAA, abs(span)));
  }
#endif
  vec3 rowTint = vec3(0.23, 0.25, 0.20) * rowDetail;
  vec3 relief = rowTint * (ridge - fill);
  vec3 borderTint = -rowTint * fill;
  float borderWidth = pitch * (1.0 - fill);
  if (allotment) {
    const float pathWidth = ${CROP_PLOT_PATH_M.toFixed(2)};
    const vec3 pathTint = vec3(-0.13);
    float band = floor(row / 4.0);
    vec2 plotSize = vec2(17.0, pitch * 4.0);
    float along = vCropUV.x / plotSize.x + 0.45 * mod(band, 2.0);
    vec2 plot = vec2(along, row / 4.0);
    vec2 width = cropWidth / plotSize;
    vec2 edge = min(fract(plot), 1.0 - fract(plot)) * plotSize + grain * 0.32;
    vec2 plotAA = max(vec2(uGroundPatterns ? 0.095 : 0.0001), 0.5 * cropWidth);
    vec2 inside = smoothstep(vec2(pathWidth * 0.5) - plotAA, vec2(pathWidth * 0.5) + plotAA, edge);
    float plotDetail = 1.0 - smoothstep(0.16, 0.46, max(width.x, width.y));
    float planting = glitterHash(floor(plot));
    vec3 tint = mix(vec3(0.04, -0.04, -0.07), vec3(-0.15, 0.08, -0.22), planting);
    float bed = inside.x * inside.y;
    plantingCoverage *= mix(1.0, bed, plotDetail);
    relief = relief * mix(1.0, bed, plotDetail) + mix(pathTint, tint, bed) * plotDetail;
    borderTint = pathTint * plotDetail;
    borderWidth = pathWidth;
  }
  float setback = allotment ? ${CROP_SETBACK_M.allotments}.0 : ${CROP_SETBACK_M.farmland}.0;
  float innerBorder = setback + borderWidth;
  float edgeAA = uGroundPatterns ? max(0.20, cropAA) : cropAA;
  float roughness = uGroundPatterns ? min(0.56, 2.0 * (${CROP_EDGE_AA_M} - edgeAA)) : 0.0;
  float edgeDistance = cropEdgeDistance(vCropXZ, vCrop.y, innerBorder + edgeAA + 0.5 * roughness) + grain * roughness;
  float cultivated = smoothstep(setback - edgeAA, setback + edgeAA, edgeDistance);
  float rows = smoothstep(innerBorder - edgeAA, innerBorder + edgeAA, edgeDistance);
  plantingCoverage *= cultivated * rows;
  return vec4(mix(borderTint, relief, rows) * cultivated, plantingCoverage);
}
`;

// Snap both passes to one world grid so a moving eye cannot reseed a row boundary.
const GRASS_MAP_VS = `
vec2 grassMapOrigin() {
  const float texel = ${2 * GRASS_RANGE_M / GRASS_MAP_SIZE};
  return floor(uCamPos.xz / texel + 0.5) * texel;
}
`;

/** Rasterize the visible terrain's grass faces into a small, camera-local surface map. */
export const GRASS_SURFACE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
${GROUND_BANDS_VS}
layout(location=${WATER_DISTANCE_ATTR}) in vec4 aWaterDistances;
out mediump float vBankDistance;
flat out mediump float vGrassEdge;
layout(location=2) in uint aRamp;
layout(location=5) in vec2 aMorph;
layout(location=6) in float aDepthLevel;
uniform highp int uCapture;
layout(location=${CROP_ROWS_ATTR}) in vec4 aCropRows;
layout(location=${VEGETATION_ATTR}) in float aVegetation;
layout(location=${SLOPE_ASPECT_ATTR}) in float aSlopeAspect;
uniform vec4 uOffset;
uniform vec3 uCamPos;
uniform int uCoarse;
flat out uint vRamp;
flat out float vVegetation;
out vec2 vGroundWorld;
out float vGroundTemperature;
out float vHeight;
out vec2 vCropUV;
out vec2 vCropXZ;
flat out vec2 vCrop;
${PLACE_VS}${CLIMATE_GLSL}${EDGE_NOISE_UV_GLSL}${GRASS_MAP_VS}
void main() {
  groundBands();
  vBankDistance = (1.0 - float(uint(aWaterDistances.x) & 255u) / 255.0) * ${(COAST_WIDTH_M * GROUND_BLEND_REACH).toFixed(1)}
    + float(uint(aWaterDistances.y) >> 8u) * (${LAND_DISTANCE_EXTRA}.0 / 255.0);
  vGrassEdge = (uint(aWaterDistances.w) & ${BANK_SAND >>> 16}u) != 0u ? 4.0 : 1.8;
  vec3 wp = toWorld(aPos);
  vec3 rel = wp - uCamPos;
  vEdgeNoiseUV = uEdgeNoiseTextured ? edgeNoiseUV(wp.xz) : vec2(0.0);
  if ((int(aMorph.y) & uCoarse) != 0) rel.y += aMorph.x;
  vHeight = rel.y;
  vGroundWorld = rel.xz + uCamPos.xz;
  vGroundTemperature = climateTemp(uCamPos + rel, aSlopeAspect)
    + (aVegetation == ${VEGETATION.woodland}.0 ? ${CLIMATE.FOREST_SNOW_DELAY_C}.0 : 0.0);
  vRamp = (aRamp & ${MATERIAL_FLAG}u) != 0u ? aRamp & ~${PAVING_DIRECTION_MASK}u : aRamp;
  vVegetation = aVegetation;
  vCropUV = aCropRows.xy;
  vCropXZ = aPos.xz;
  vCrop = aCropRows.zw;
  // Only clipped covers have positive levels. Skip the unrelated props in the same VAO.
  // A higher level also wins over grass when the topmost cover is paved.
  float depth = 1.0 / (2.0 + aDepthLevel);
#ifdef REVERSED_Z
  depth = 1.0 - depth;
#endif
  if (uCapture == ${GRASS_CAPTURE.drape} && aDepthLevel == 0.0) depth = 2.0;
  gl_Position = vec4((wp.xz - grassMapOrigin()) / ${GRASS_RANGE_M}.0, depth, 1.0);
}
`;

export const GRASS_SURFACE_FS = `#version 300 es
precision highp float;
precision highp int;
in mediump float vBankDistance;
flat in mediump float vGrassEdge;
flat in uint vRamp;
flat in float vVegetation;
in vec2 vGroundWorld;
in float vGroundTemperature;
in float vHeight;
uniform int uCapture;
out uvec2 oSurface;
${SURFACE_NOISE_GLSL}
${GLITTER_GLSL}${WATER_HASH_GLSL}${PUDDLE_NOISE_GLSL}${PUDDLE_AXES_GLSL}${EDGE_NOISE_SAMPLE_GLSL}${GROUND_MATERIAL_GLSL}${GROUND_SNOW_GLSL}${GROUND_MASK_GLSL}${CROP_BED_GLSL}
void main() {
  vec2 cropWidth = fwidth(vCropUV);
  float cropAA = clamp(0.5 * length(fwidth(vCropXZ)), 0.0001, ${CROP_EDGE_AA_M});
  if (abs(vHeight) >= ${GRASS_RANGE_M}.0) discard;
  if (uCapture == ${GRASS_CAPTURE.mask}) {
    if ((vRamp & ${ELEVATED_SURFACE_FLAG}u) != 0u) discard;
    oSurface = uvec2(0u);
    return;
  }
  bool crops = vCrop.x > 0.0;
  uint plants = crops ? ${VEGETATION.crop}u : uint(vVegetation);
  float coverage = crops ? cropBed(cropWidth, cropAA, 0.0).a : 1.0;
  if (plants != 0u && coverage > 0.0) {
    uint other, otherPlants;
    const float footprint = 2.0 * ${GRASS_RANGE_M}.0 / ${GRASS_MAP_SIZE}.0;
    Coping coping;
    float border = groundMask(vGroundWorld, footprint, footprint, true, other, otherPlants, coping);
    if (coping.metres <= copingWidth + 0.5 * footprint) coverage = 0.0;
    if (uGroundPatterns) coverage *= smoothstep(0.35, vGrassEdge, vBankDistance);
    if (otherPlants == 0u) coverage *= 1.0 - border;
    if (uSnowEdge) coverage *= 1.0 - groundSnowMask(vGroundWorld, vGroundTemperature, footprint);
    else if (vGroundTemperature <= ${CLIMATE.SNOW_C.toFixed(1)}) coverage = 0.0;
  }
  if (plants == 0u || coverage <= 0.0) {
    oSurface = uvec2(0u);
    return;
  }
  // Keep the ground colour intact; the height word also carries plant type and planting coverage.
  uint height = uint(round((vHeight + ${GRASS_RANGE_M}.0) * 4096.0)) + 1u;
  uint planting = uint(round(coverage * 255.0));
  oSurface = uvec2(height | (plants << ${GRASS_HEIGHT_BITS}u) | (planting << ${GRASS_COVERAGE_SHIFT}u), vRamp);
}
`;

export const GRASS_VS = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in ivec2 aPatchCell;
uniform highp usampler2D uSurface;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec3 uCamPos;
uniform bool uNear;
uniform float uVegetationBlend;
uniform float uTime;
// Horizontal direction toward which the wind blows, followed by its speed.
uniform vec3 uWind;
uniform float uFogStart;
uniform float uFogEnd;
flat out mediump vec3 vColor;
flat out float vCoverage;
flat out float vDitherOffset;
out float vLogW;
out float vBlade;
${ORTHO_VS}${FOG_GLSL}${HAZE_VS}${SHADOW_RECEIVE_VS}
${GRASS_MAP_VS}${GRASS_LIGHT_VS}${GRASS_FADE_GLSL}
uint grassHash(uint seed) {
  seed ^= seed >> 16u;
  seed *= 0x7feb352du;
  seed ^= seed >> 15u;
  seed *= 0x846ca68bu;
  return seed ^ (seed >> 16u);
}

float grassRandom(uint seed) {
  return float(grassHash(seed) >> 8u) / 16777216.0;
}

void main() {
  // A jittered world grid keeps each blade in place as the camera moves through the field.
  const float mapRange = ${GRASS_RANGE_M}.0;
  const int side = ${GRASS_PATCH_SIDE};
  float spacing = uNear ? ${GRASS_NEAR.spacing} : ${GRASS_FAR.spacing};
  float range = uNear ? ${GRASS_NEAR.range}.0 : mapRange;
  int vertices = uNear ? ${GRASS_NEAR.vertices} : ${GRASS_FAR.vertices};
  int inPatch = gl_VertexID / vertices;
  int vertex = gl_VertexID - inPatch * vertices;
  ivec2 cell = aPatchCell + ivec2(inPatch % side, inPatch / side);
  uint seed = uint(cell.x) * 1597334677u ^ uint(cell.y) * 3812015801u;
  if (uNear) seed ^= 2654435769u;
  vec2 jitter = vec2(grassRandom(seed + 1u), grassRandom(seed + 2u));
  vec2 xz = (vec2(cell) + mix(vec2(0.05), vec2(0.95), jitter)) * spacing;
  vec2 relXZ = xz - uCamPos.xz;
  gl_Position = vec4(2.0, 0.0, 0.5, 1.0);
  if (dot(relXZ, relXZ) >= range * range) return;
  vec2 mapXZ = xz - grassMapOrigin();
  if (any(greaterThanEqual(abs(mapXZ), vec2(mapRange)))) return;
  ivec2 pixel = ivec2((mapXZ / (2.0 * mapRange) + 0.5) * float(${GRASS_MAP_SIZE}));
  uvec2 surface = texelFetch(uSurface, pixel, 0).rg;
  if (surface.r == 0u) return;
  float y = float((surface.r & ${GRASS_HEIGHT_MASK}u) - 1u) / 4096.0 - mapRange;
  uint plants = (surface.r >> ${GRASS_HEIGHT_BITS}u) & 3u;
  float planting = float(surface.r >> ${GRASS_COVERAGE_SHIFT}u) / 255.0;
  float dist = length(vec3(relXZ.x, y, relXZ.y));
  // Thin whole stems. Only a narrow interval around each stem's threshold needs dithering.
  vec2 fade = grassFade(dist);
  float keep = 1.0 - (uNear ? fade.x : fade.y);
  float band = min(0.07, min(keep, 1.0 - keep));
  float selection = grassRandom(seed + 3u);
  vCoverage = planting * (band > 0.0 ? smoothstep(-band, band, keep - selection) : keep);
  if (vCoverage <= 0.0) return;
  vDitherOffset = jitter.x;

  vec3 root = vec3(xz.x, uCamPos.y + y, xz.y);
  root.y -= dot(relXZ, relXZ) / ${(2 * EARTH_R).toFixed(1)};
  vec4 clip = uProj * uView * vec4(root, 1.0);
  const float reach = ${GRASS_BLADE_REACH_M.toFixed(2)};
  vec2 margin = reach * (vec2(abs(uProj[0][0]), abs(uProj[1][1])) + 1.0);
  if (clip.w < -reach || any(greaterThan(abs(clip.xy), max(clip.w, 0.0) + margin))) return;

  float variation = grassRandom(seed + 4u);
  float tuft = uNear ? 0.5 + 0.5 * sin(xz.x * 1.7 + sin(xz.y * 1.15)) * sin(xz.y * 1.3) : 0.5;
  bool crop = plants == ${VEGETATION.crop}u;
  bool wood = plants == ${VEGETATION.woodland}u;
  float heightScale = crop ? ${CROP_BLADE_HEIGHT_SCALE} : wood ? ${WOODLAND_BLADE_HEIGHT_SCALE} : 1.0;
  float height = mix(0.26, 0.78, variation) * mix(0.74, 1.25, tuft) * heightScale;
  float width = mix(0.024, 0.059, grassRandom(seed + 5u));
  vBlade = float(vertex / 2) / float(vertices / 2);
  vec2 across = dot(relXZ, relXZ) > 1e-5 ? normalize(vec2(-relXZ.y, relXZ.x)) : vec2(uView[0][0], uView[2][0]);
  vec2 lean = across * mix(-0.24, 0.24, grassRandom(seed + 6u));
  if (dist < 20.0) {
    float sway = sin(dot(xz, vec2(0.64, 0.41)) - uTime * (1.8 + min(uWind.z, 12.0) * 0.18));
    float ripple = sin(dot(xz, vec2(-1.2, 1.5)) + 2.8 * uTime + 3.0 * variation);
    float windFade = 1.0 - smoothstep(12.0, 20.0, dist);
    lean += windFade * uWind.xy * (0.05 + min(uWind.z, 16.0) * 0.05) * (0.65 + 0.29 * sway + 0.06 * ripple);
  }
  float sideSign = (vertex & 1) == 0 ? -0.5 : 0.5;
  vec3 p = root - vec3(0.0, 0.05, 0.0);
  p.y += height * vBlade;
  p.xz += height * lean * (vBlade * vBlade) + across * (sideSign * width * (1.0 - vBlade * vBlade));
  gl_Position = uProj * uView * vec4(p, 1.0);
  vLogW = logW(gl_Position);
  gl_Position.z = depthZ(gl_Position);

  shadowCoord(p, vec3(0.0, 1.0, 0.0));
  // Only even vertices above the root supply flat colours (grassPatchIndices).
  if (vertex < 2 || (vertex & 1) != 0) return;
  vec3 rel = root - uCamPos;
  vec3 ground = vec3(xz.x, uCamPos.y + y, xz.y);
  float grassAutumn = plants == ${VEGETATION.grass}u && (uSeasonCooling != 0.0 || uVegetationDryness > 0.0) ? grassAutumnWeight(surface.g, 1.0, climateTemp(ground), ground.z) : 0.0;
  grassColours(surface.g, crop, wood, variation, root.y, grassAutumn, fogAt(rel, uCamPos.y), hazeAt(rel), vColor, vShade);
}
`;

// Filter the two axes separately. A grazing wall can lose its columns
// while retaining distinct floors. Below a pixel, use the mean glass coverage.
const FACADE_PANES = `
${WIN_HASH}${GLASS_TINT}
vec3 facadePanes(vec3 colour, vec3 white, vec2 metres, vec3 edge, float fog) {
  vec2 footprint = max(fwidth(metres), vec2(0.001));
  uint code = uint(int(edge.z));
  float wall = mod(edge.y, ${FACADE_PROFILE_M.toFixed(1)});
  if (wall < ${WINDOWS.MIN_WALL_M} || edge.x < ${WINDOWS.MIN_EDGE_M} || (code & ${FACADE_BLIND}u) != 0u) return colour;
  vec2 span = vec2(edge.x, wall);
  vec2 cells = max(floor(span / vec2(${WINDOWS.SPACING_M.toFixed(1)}, ${WINDOWS.FLOOR_M.toFixed(1)})), 1.0);
  vec2 pitch = span / cells;
  vec2 uv = metres / pitch;
  vec2 fw = footprint / pitch;
  uint seed = code & ${(1 << FACADE_SEED_BITS) - 1}u;
  uint style = (code >> ${FACADE_SEED_BITS}u) & 3u;
  bool pano = (code & ${FACADE_PANORAMIC}u) != 0u;
  bool shop = (code & ${FACADE_SHOPS}u) != 0u && uv.y < 1.0;
  bool balcony = style > 0u && uv.y >= 1.0 && (winHash(seed * 31u + uint(abs(uv.x)) * 0x9e3779b9u) & 7u) < 5u;
  vec2 opening = min(vec2(1.4, 1.5) / pitch, vec2(0.60, 0.54));
  if (pano || shop) opening = vec2(0.78, 0.80);
  else if (style == ${FACADE.OPEN_DECKS}u) opening = vec2(1.0, 0.62);
  else if (balcony) opening = vec2(0.74, 0.64);
  // Match the near shader's minimum apparent pane size while a floor is resolved.
  vec2 size = max(opening, min(vec2(0.90, 0.80), fw * 1.2));
  vec2 d = abs(fract(uv) - vec2(0.5, 0.55));
  vec2 pane = 1.0 - smoothstep(0.5 * size - fw * 0.14, 0.5 * size + fw * 0.14, d);
  // Average the last resolvable pattern before it aliases at the horizon.
  vec2 mean = max(opening, vec2(0.62, 0.60));
  pane = mix(pane, mean, smoothstep(0.52, 1.05, fw));
  float visible = 1.0 - fog;
  float inside = step(0.0, metres.y) * step(metres.y, wall);
  // The cornice and recessed window band under the eaves.
  float eave = 1.0 - smoothstep(0.05, 0.65 + footprint.y, abs(wall - metres.y));
  colour *= 1.0 - visible * eave * 0.20 / max(1.0, footprint.y);
  // Keep the tint stable as individual neighbouring panes merge.
  uvec2 slot = uvec2(abs(uv));
  float variation = float(winHash(seed ^ slot.x ^ (slot.y * 7919u)) & 255u) / 255.0 - 0.5;
  vec3 glass = white * glassTint(seed) * (1.0 + variation * 0.16 * (1.0 - smoothstep(0.35, 0.8, max(fw.x, fw.y))));
  if (balcony && style == ${FACADE.GLAZED_BALCONIES}u) glass = mix(glass, colour, 0.38);
  return mix(colour, glass, pane.x * pane.y * visible * inside);
}
`;

/** At altitude the terrain colour, seasonal lighting and fog are already in the vertices. */
export const CITY_SURFACE_FS = `#version 300 es
precision highp int;
precision highp float;
flat in mediump vec3 vColor;
in float vIceThaw;
in float vDirectSun;
in vec2 vWinUV;
flat in vec3 vWinEdge;
flat in vec3 vRef;
flat in float vCityFog;
flat in vec3 vCitySurface;
#ifdef TERRAIN_LIGHT
uniform vec3 uSun;
${PUDDLE_AXES_GLSL}
#endif
out vec4 oColor;
uniform float uOutlined;
${DRY_OUTLINE_GLSL}
in vec2 vEdgeNoiseUV;
flat in float vWater;
${SURFACE_NOISE_GLSL}
${LOG_DEPTH_FS}${SHADOW_RECEIVE_FS}${FACADE_PANES}${EDGE_NOISE_SAMPLE_GLSL}${GROUND_DETAIL_GLSL}
void main() {
  if (vIceThaw > 0.0) discard;
  writeLogDepth();
  float visibility = sunLit();
  vec3 colour = sunShaded(visibility);
  vec2 fw = fwidth(vEdgeNoiseUV) * ${(EDGE_NOISE_UV_SPAN / 5).toFixed(2)};
  float heightWidth = fwidth(vGroundHeight);
  if (uOutlined > 0.0) {
    vec3 white = visibility < 1.0 ? vRef * colour / max(vColor, vec3(0.001)) : vRef;
    colour = facadePanes(colour, white, vWinUV, vWinEdge, vCityFog);
  } else if (vWater < 0.5) {
    float footprint = max(fw.x, fw.y);
    float clear = (1.0 - vCityFog) * vCitySurface.y;
    bool natural = vCitySurface.z > 0.5;
#ifdef TERRAIN_LIGHT
    colour = reliefColour(colour, vEdgeNoiseUV, max(footprint, heightWidth));
#endif
    LandscapePattern landscape = uniformLandscape;
    if (natural) landscape = landscapePattern(vEdgeNoiseUV, footprint);
    colour = groundDetail(colour, vEdgeNoiseUV, footprint, heightWidth, clear, vCitySurface.x > 0.5, landscape.contrast);
    if (natural) colour = landscapeColour(colour, landscape, clear);
  }
  oColor = vec4(colour, outlineAlpha(directVisibility(visibility) * vDirectSun * uOutlined));
}
`;

export const GRASS_FS = `#version 300 es
precision highp float;
uniform bool uNear;
flat in mediump vec3 vColor;
flat in float vCoverage;
flat in float vDitherOffset;
in float vBlade;
out vec4 oColor;
const float uOutlined = 0.0;
${LOG_DEPTH_FS}${SHADOW_RECEIVE_FS}
void main() {
  // Dither partial coverage so intersecting blades still write depth and need no sorting.
  if (vCoverage < 1.0) {
    float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)) + vDitherOffset));
    if (noise >= vCoverage) discard;
  }
  // The triangle has proportionally more dark root than the curved strip.
  float value = mix(uNear ? 0.62 : 0.68, 1.16, smoothstep(0.0, 1.0, vBlade));
  oColor = vec4(min(value * sunShaded(sunLit()), 1.0), 0.0);
  writeLogDepth();
}
`;

export const RAIL_GROUND_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec4 uOffset;
uniform vec3 uCamPos;
out vec3 vRay;
out float vLogW;
// Put the mask just ahead of the land-cover pieces draped over the terrain.
const float aDepthLevel = 8.0;
${PLACE_VS}${ORTHO_VS}${EYE_GLSL}${WORLD_DEPTH_PULL_GLSL}
void main() {
  vec3 wp = toWorld(aPos);
  float d = length((wp - uCamPos).xz);
  wp.y -= (d * d) / (2.0 * 6371000.0);
  vRay = wp - uCamPos;
  vec3 n = normalize(toWorldDir(aNormal));
${WORLD_PROJECT_GLSL}
}
`;

export const RAIL_GROUND_FS = `#version 300 es
precision highp float;
in vec3 vRay;
uniform vec3 uCamPos;
uniform float uFogStart;
uniform float uFogEnd;
out vec4 oColor;
${LOG_DEPTH_FS}${FOG_GLSL}
void main() {
  writeLogDepth();
  float factor = mix(${RAIL_GROUND_MULTIPLIER.toFixed(2)}, 1.0, fogAt(vRay, uCamPos.y));
  oColor = vec4(vec3(factor), 0.0);
}
`;

/** Shared rain-film normals and reflection weights for the world and post passes. */
const WET_FILM_GLSL = `${PUDDLE_AXES_GLSL}
// Each half-metre cell has its own clock. A wave dies before it travels half a
// cell, so only the four cells around the nearest corner can contribute.
vec2 rainSlope(vec2 p, float rain, float footprint, float distanceSq, bool road) {
  // Skip the drop search beyond 30 m even at high pixel densities or narrow FOVs.
  float fade = 1.0 - smoothstep(20.0 * 20.0, 30.0 * 30.0, distanceSq);
  if (fade <= 0.0 || footprint >= 0.055) return vec2(0.0);
  vec2 grid = p * 2.0;
  vec2 corner = floor(grid + 0.5);
  vec2 slope = vec2(0.0);
  for (int i = 0; i < 4; ++i) {
    vec2 cell = corner - vec2(i & 1, i >> 1);
    uvec2 id = uvec2(mod(cell, ${PUDDLE_PERIOD_M * 2}.0));
    uint seed = waterHash(uvec3(id, 101u));
    float phase = float(seed & 65535u) / 65536.0;
    float cycle = uTime * mix(1.25, 1.65, float(seed >> 16u) / 65535.0) + phase;
    uint drop = waterHash(uvec3(id, uint(floor(cycle))));
    // Thin the arrivals in lighter rain without moving the surviving drops.
    if (float(drop >> 24u) >= rain * 256.0) continue;
    vec2 centre = vec2(drop & 4095u, (drop >> 12u) & 4095u) / 4096.0;
    vec2 offset = 0.5 * (grid - cell - centre);
    float radius = length(offset);
    float age = fract(cycle);
    float strength = float((drop ^ (drop >> 12u)) & 255u) / 255.0;
    float behind = age * mix(0.185, 0.245, strength) - radius;
    if (behind <= 0.0 || behind >= 0.12) continue;
    float envelope = smoothstep(0.0, 0.014, behind) * (1.0 - smoothstep(0.018, 0.12, behind));
    envelope *= 1.0 - smoothstep(0.16, 1.0, age);
    slope += offset / max(radius, 0.012) * (envelope * mix(0.55, 1.1, strength) * sin(behind * 105.0));
  }
  float amplitude = road ? 0.106 : 0.0768;
  return (slope * puddleAxes()) * (amplitude * fade * (1.0 - smoothstep(0.012, 0.055, footprint)));
}
float wetFresnel(float facing, float wet) {
  // Treat the first three degrees above the surface as grazing. Ordinary rain
  // covers the whole surface at that angle, drizzle leaves partial coverage.
  float grazing = 1.0 - clamp((facing - 0.05234) / (1.0 - 0.05234), 0.0, 1.0);
  float coverage = min(1.0, wet * 1.25);
  return mix(0.08 * wet, coverage, pow(grazing, 5.0));
}
`;

// Project the current onto the face, so a vertical drop retains its full height.
// Noise layers travel at different speeds to let foam break up along the way.
const RIVER_GLSL = `
#ifndef NO_WATER
vec3 riverDirection(vec3 n) {
  uint heading = vGroundMaterial >> ${PAVING_DIRECTION_SHIFT}u;
  float angle = (float(heading) - 2.0) * ${2 * Math.PI / (PAVING_DIRECTION_STEPS - 2)} + uOffset.w;
  vec3 axis = vec3(cos(angle), 0.0, sin(angle));
  vec3 down = n * n.y - vec3(0.0, 1.0, 0.0);
  float slope = length(n.xz);
  // Trust the mapped centreline on shallow reaches. DEM noise can tilt them across the banks.
  vec3 along = axis - n * dot(axis, n);
  if (heading == 1u || slope > 0.35) {
    if (slope < 0.0001) return vec3(0.0);
    along = down;
  } else if (slope > 0.06) {
    float pull = smoothstep(0.06, 0.35, slope);
    along = dot(along, down) < 0.0 ? down : mix(along, down / slope, pull);
  }
  return normalize(along);
}
vec3 riverSurface(vec3 c, vec3 pos, vec3 d, float fp, float visibility, vec3 n, vec3 along) {
  if (uGlitter.y <= 0.0 || along == vec3(0.0)) return c;
  float slope = length(n.xz);
  vec3 across = cross(n, along);
  vec2 uv = vec2(dot(pos, across), dot(pos, along));
  // On a cascade the tangent of steepest descent is the projected vertical.
  // Use height as its shared phase so adjacent steep facets meet at the same crest.
  float cascade = smoothstep(0.35, 0.65, slope);
  uv.y = mix(uv.y, -pos.y, cascade);
  float whitewater = smoothstep(0.06, 0.62, slope);
  float speed = mix(1.15 + 5.8 * slope, 6.95, cascade);
  float t = uTime * speed;
  float detail = 1.0 - smoothstep(0.3, 2.5, fp);
  vec2 ripple = vec2(0.0);
  float foam = 0.0;
  if (detail > 0.0) {
    float stretch = mix(0.62, 0.18, whitewater);
    vec2 swirls = surfaceNoise(vec2(uv.x, (uv.y - 0.83 * t) * stretch) / 74.0, 74.0, fp);
    vec2 q = vec2(uv.x + 0.23 * swirls.x, (uv.y - t) * stretch + 0.17 * swirls.y);
    vec2 ridges = surfaceNoise(q / 16.0, 16.0, fp);
    float flecks = surfaceNoise((q + vec2(0.0, 0.024 * t)) / 5.0, 5.0, fp).r;
    float spray = surfaceNoise(vec2(q.x, uv.y - 1.08 * t) / 3.5, 3.5, fp).r;
    ripple = vec2(ridges.x + spray, flecks - spray) + 0.62 * swirls;
    float crest = 0.36 * swirls.y + 0.57 * ridges.y + 0.62 * flecks + 0.51 * spray;
    foam = smoothstep(0.21 - 0.58 * whitewater, 0.49 - 0.25 * whitewater, crest);
  }
  vec3 normal = normalize(n + (across * ripple.x + along * ripple.y) * (0.38 + 0.36 * whitewater) * detail);
  float facing = clamp(abs(dot(normal, d)), 0.0, 1.0);
  vec3 reflection = reflect(d, normal);
  vec3 sky = mix(vHaze, skyGradient(abs(reflection.y)), smoothstep(0.0, 0.55, abs(reflection.y)));
  c *= 1.0 + 0.52 * ripple.x * detail;
  c = mix(c, sky, 0.05 + 0.54 * pow(1.0 - facing, 4.0));
  float sun = visibility * uDirect.x * smoothstep(-0.02, 0.10, uGlitterSun.y);
  float glint = pow(max(0.0, dot(reflection, uGlitterSun)), 180.0);
  c = mix(c, uGlitterCore, min(1.0, glint * sun * 1.7));
  vec3 froth = vHaze * vec3(0.96, 0.86, 0.79) + vec3(0.41, 0.39, 0.35) * sun;
  return mix(c, froth, mix(0.56 * whitewater, 0.16 * whitewater + foam * (0.42 + 0.40 * whitewater), detail));
}
#endif
`;

/**
 * The world's faces. One source, compiled in variants (renderer WorldVariant) that leave out what a
 * kind of face never has (NO_WATER, NO_ROADS, NO_WINDOWS): a lighter shader runs
 * faster for every face it draws, the code it never runs included.
 */
export const WORLD_FS = `#version 300 es
precision highp float;
precision highp int;
flat in mediump vec3 vColor;
flat in float vWater;
in float vIceThaw;
#if !defined(NO_WATER) || defined(GROUND_TRANSITIONS)
in vec3 vHaze;
#endif
in vec3 vRay;
in vec2 vWinUV;
in vec2 vForkSize;
flat in vec3 vWinEdge;
flat in highp uint vGroundMaterial;
uniform vec4 uOffset;
${DRY_OUTLINE_GLSL}
#ifndef NO_WET
flat in float vWet;
#endif
#ifndef NO_WINDOWS
in vec2 vSurfaceUV;
flat in highp int vSurfaceTexture;
in float vEaveShade;
uniform bool uEaveShading;
#endif
#ifdef BUILDING_SPILL
in vec3 vBuildingLight;
#endif
flat in float vWood;
flat in float vSelfLit;
flat in float vElevated;
flat in mediump vec3 vStreetNormal;
flat in vec3 vRef;
flat in float vCloudSun;
#ifdef GROUND_TRANSITIONS
in mediump vec4 vWaterDistances;
flat in highp uint vWaterBank;
in vec2 vGroundXZ;
flat in highp uint vGroundRamp;
in float vGroundTemperature;
flat in vec2 vGroundSnow;
flat in float vGrassAutumn;
flat in mediump vec4 vGroundLight;
flat in mediump vec4 vGroundShade;
#endif
#ifdef CROWN_FOLIAGE
${TREE_CUTOUT_GLSL}
in vec3 vCrownPos;
flat in float vLeafFace;
uniform int uFoliageLayer;
uniform highp sampler2DArray uFoliage;
#endif
#ifdef VEGETATION_TEXTURE
flat in float vVegetation;
flat in mediump vec3 vGrassLit;
flat in mediump vec3 vGrassShade;
uniform sampler2D uVegetationTexture;
uniform float uVegetationBlend;
uniform bool uVegetationEnabled;
#endif
#ifdef CLOUD_GLOW
flat in float vCloudUnderside;
${CLOUD_GLOW_GLSL}
#endif
in float vDirectSun;
uniform vec3 uSun;
uniform vec3 uSunDir;
// windows on building facades (renderer.windows): 0 none, 1 glass, 2 glass with some lit (night)
uniform highp int uWindows;
// brightness of a lit window × SDR white (renderer.ts HDR_EMISSION cityLights)
uniform float uWinEmit;
// the share of windows lit now (renderer.litShare, palette.ts litShare by the local hour)
uniform float uLitShare;
// how far the windows are on round dusk and dawn (renderer.litFade, palette.ts windowsOn): the
// all-night buildings and the grow lamps come on with it
uniform float uLitFade;
// 1: the whole draw is self-lit (such as an exhaust flame).
uniform float uSelfLit;
// 1: the silhouette rim pass may light this (renderer.outlined: buildings and aircraft); 0: alpha 0, no rim
uniform float uOutlined;
// brightness of a self-lit face × SDR white (> 1 on an XDR canvas, renderer.ts HDR_EMISSION)
uniform float uEmit;
// > 0: see-through (1 - renderer.opacity; 0, the default, in every other pass), the blend's source alpha
uniform float uClear;
// Glass (renderer.gloss): the strength of the reflection and sky sheen.
uniform float uGloss;
// 1: the ground pass (renderer.speckle: terrain and OSM areas)
uniform int uSpeckle;
// wireframe (renderer.wire): 0 off; 1 edges in the face's colour, 2 in uWireColor; the faces filled
// with uWireFill (hidden edges stay hidden); uWireWidth: the edge's width in target pixels (one CSS pixel)
uniform int uWire;
uniform vec3 uWireColor;
uniform vec3 uWireFill;
uniform float uWireWidth;
in vec3 vBary;
// the water surface's inputs (WATER_GLSL), shared with WORLD_VS
uniform vec3 uCamPos;
// the eye (EYE_GLSL)
uniform mat4 uView;
uniform float uFogStart;
uniform float uFogEnd;
${FOG_GLSL}
uniform vec3 uMoon;
uniform vec4 uDirect;
#ifdef GROUND_TRANSITIONS
${COLOUR_GLSL}${CLIMATE_GLSL}${AUTUMN_GLSL}${FACE_COLOUR_GLSL}
#else
uniform vec3 uHaze;
${RAMP_GLSL}
vec3 lutColor(uint i) { return texelFetch(uLut, ivec2(int(i & 255u), int(i >> 8u)), 0).rgb; }
${EMIT_GLSL}
#endif
// XY is the grid corner in world XZ. Z is the reciprocal grid width in metres.
uniform highp usampler2DArray uStreetMap;
uniform vec3 uStreet;
uniform vec3 uStreetGain;
uniform vec3 uStreetWhiteGain;
uniform bool uLampLens;
${LOG_DEPTH_FS}${EYE_GLSL}${GLITTER_GLSL}${WATER_GLSL}${RIVER_GLSL}${SUN_DISC_GLSL}${GLASS_SUN_GLSL}${WINDOW_GLSL}${TRACK_GLSL}${ROAD_MARK_GLSL}${SHADOW_RECEIVE_FS}${BOARDS_GLSL}${SURFACE_TEXTURE_GLSL}${FENCE_GRID_GLSL}
${CLOUD_SUN_GLSL}
#ifdef CROWN_FOLIAGE
vec2 crownLeaves(vec3 p, vec3 dx, vec3 dy, vec3 weights) {
  float layer = float(uFoliageLayer);
  vec2 leaves = vec2(0.0);
  // Project onto the three axes so the crown can be viewed from above or from the side.
  if (weights.x > 0.0) leaves += weights.x * textureGrad(uFoliage, vec3(p.zy, layer), dx.zy, dy.zy).rg;
  if (weights.y > 0.0) leaves += weights.y * textureGrad(uFoliage, vec3(p.xz, layer), dx.xz, dy.xz).rg;
  if (weights.z > 0.0) leaves += weights.z * textureGrad(uFoliage, vec3(p.xy, layer), dx.xy, dy.xy).rg;
  return leaves;
}

float crownDetail(vec3 p, vec3 dx, vec3 dy, vec3 eye, float sun) {
  const float period = ${FOLIAGE_TEXTURE_PERIOD_M}.0;
  float footprint = max(length(dx), length(dy));
  float detail = 1.0 - smoothstep(0.38, 0.90, footprint);
  if (detail <= 0.0) return 0.0;
  vec3 n = dot(vStreetNormal, eye) >= 0.0 ? vStreetNormal : -vStreetNormal;
  vec3 weight = max(n * n - 0.06, 0.0);
  weight /= weight.x + weight.y + weight.z;
  vec2 leaf = crownLeaves(p / period, dx / period, dy / period, weight);

  // Shift the shallower leaf layers more at glancing angles. Explicit gradients keep the
  // mip level tied to the crown's projected size as the view ray moves through the relief.
  float facing = clamp(dot(n, eye), 0.0, 1.0);
  float relief = (1.0 - smoothstep(0.08, 0.26, footprint)) * (1.0 - smoothstep(0.85, 0.98, facing));
  if (relief > 0.0) {
    vec3 slide = (eye - n * facing) * (relief * 0.13 * (1.0 - leaf.r) / max(facing, 0.42));
    p += slide;
    leaf = crownLeaves(p / period, dx / period, dy / period, weight);
  }

  float shadow = 0.0;
  if (sun > 0.0) {
    float facingSun = dot(n, uSun);
    vec3 sunStep = (uSun - n * facingSun) * (0.11 / max(facingSun, 0.48));
    float caster = crownLeaves((p + sunStep) / period, dx / period, dy / period, weight).r;
    shadow = max(0.0, caster - leaf.r) * sun;
  }
  return detail * (1.02 * leaf.g + 0.12 * leaf.r - 0.34 - 0.42 * shadow);
}
#endif
#ifdef VEGETATION_TEXTURE
${GRASS_FADE_GLSL}
// Intersect the eye ray with vertical sheets fixed to the field. In each sheet
// only the cell under the ray can contribute. Jitter the base as well as the tip
// so neighbouring stems do not line up in horizontal bands.
float grassSheets(vec2 xz, vec2 along, float rise, float aa) {
  const float spacing = 1.1;
  const float cell = 0.15;
  float axis = abs(along.x);
  if (axis < 0.4) return 0.0;
  float stepX = sign(along.x);
  float pos = xz.x / spacing;
  float plane = floor(pos + 0.5);
  float dz = spacing * along.y / along.x;
  float z = xz.y + (plane - pos) * dz;
  float detail = 0.0;
  for (int i = 0; i < 4; ++i) {
    float d = (plane - pos) * stepX;
    float col = z / cell;
    uint bits = winHash(uint(int(plane)) * 1597334677u ^ uint(int(floor(col))) * 3812015801u);
    vec4 jitter = vec4(uvec4(bits, bits >> 8u, bits >> 16u, bits >> 24u) & 255u) / 255.0;
    float tip = (d + jitter.y - 0.5) * max(rise * spacing / axis, 0.34) / mix(0.42, 1.0, jitter.z);
    if (tip > 0.0 && tip < 1.0) {
      float root = mix(0.24, 0.76, jitter.x);
      float center = mix(root, mix(0.14, 0.86, jitter.w), tip);
      float side = abs(fract(col) - center) * cell * axis;
      float width = (0.018 + 0.015 * jitter.z) * (1.0 - tip * tip);
      float coverage = max(0.0, min(side + aa, width) - max(side - aa, -width)) / (2.0 * aa);
      float tone = mix(-0.25, 0.30, smoothstep(0.0, 0.85, tip)) + 0.30 * (jitter.z - 0.5);
      detail = mix(detail, tone, coverage);
    }
    plane += stepX;
    z += stepX * dz;
  }
  return detail;
}

float projectedGrassBlades(vec2 xz, vec2 along, float rise, vec4 jac, float height) {
  vec2 across = vec2(-along.y, along.x);
  float aa = max(0.002, 0.5 * (abs(dot(jac.xy, across)) + abs(dot(jac.zw, across))));
  float pixelHeight = rise * (abs(dot(jac.xy, along)) + abs(dot(jac.zw, along)));
  float resolved = (1.0 - smoothstep(0.03, 0.12, aa)) * (1.0 - smoothstep(0.12, 0.48, pixelHeight / height));
  if (resolved <= 0.0) return 0.0;

  // Cross the sheets so there is no turn at which the grass is seen edge-on.
  float x = grassSheets(xz, along, rise / height, aa);
  float z = grassSheets(xz.yx, along.yx, rise / height, aa);
  return resolved * mix(z, x, smoothstep(0.16, 0.84, along.x * along.x));
}
#endif
#if defined(CROP_ROWS) || !defined(NO_WET) || defined(GROUND_TRANSITIONS)
${PUDDLE_NOISE_GLSL}
#endif
#if defined(CROP_ROWS) || defined(GROUND_TRANSITIONS)
${EDGE_NOISE_SAMPLE_GLSL}
#endif
#ifdef GROUND_TRANSITIONS
${GROUND_DETAIL_GLSL}
#endif
#ifdef CROP_ROWS
${CROP_BED_GLSL}
#endif
#ifndef NO_WET
${WET_FILM_GLSL}
#endif
#ifndef NO_WET
// Fill the same shallow depressions as rain intensifies. Only the contour is
// procedural: all reflections use a single binary mask, including across paint.
bool inPuddle(vec2 p, float rain, float footprint) {
  // Integer octave transforms preserve the period of the base lattice.
  mat2 turn = mat2(2, 2, -2, 2);
  p = mat2(4, 3, -3, 4) * p / puddleGrid;
  float level = puddleNoise(p) - 0.5;
  p = turn * p;
  level += 0.52 * (puddleNoise(p) - 0.5);
  p = turn * p;
  if (footprint < 0.90) level += 0.22 * (puddleNoise(p) - 0.5) * (1.0 - smoothstep(0.20, 0.90, footprint));
  if (footprint < 0.24) level += 0.09 * (puddleNoise(turn * p) - 0.5) * (1.0 - smoothstep(0.06, 0.24, footprint));
  return level < mix(-0.45, 0.06, rain);
}
#endif
float pavingGrout(float distance, float pixelWidth) {
  const float halfWidth = ${PAVING_JOINT.halfWidthM};
  float halfPixel = max(0.0005, 0.5 * pixelWidth);
  return clamp((halfPixel + halfWidth - distance) / (2.0 * halfPixel), 0.0, 1.0)
    - clamp((halfPixel - halfWidth - distance) / (2.0 * halfPixel), 0.0, 1.0);
}
#ifdef GROUND_TRANSITIONS
${GROUND_MATERIAL_GLSL}${GROUND_SNOW_GLSL}${GROUND_MASK_GLSL}
#ifndef NO_WATER
// Trace only the short submerged part of the refracted ray, in tile metres.
// The water surface still writes depth and receives the usual sky and sun reflections.
vec3 poolInterior(vec3 c, vec3 d, vec3 n, float fp, float sun) {
  float detail = (1.0 - smoothstep(35.0, ${POOL_DETAIL_M}.0, length(vRay))) * smoothstep(0.03, 0.32, -d.y);
  if (detail <= 0.0) return c;
  const float depth = ${POOL_DEPTH_M};
  vec3 ray = refract(d, n, 1.0 / 1.333);
  float cs = cos(uOffset.w), sn = sin(uOffset.w);
  vec2 travel = ray.xz * mat2(cs, sn, -sn, cs) * (depth / max(-ray.y, 0.5));
  float hit = 1.0;
  vec2 tangent = vec2(0.0);
  float rim = 1.0;
  if (uGroundBlend) {
    for (int i = 0; i < 4; i += 2) {
      uint meta = vBands[i];
      if (meta < ${POOL_WALL}u) continue;
      float angle = float(meta - ${POOL_WALL}u) * ${2 * Math.PI / POOL_WALL};
      vec2 edge = vec2(cos(angle), sin(angle));
      float d = vBandCoords[i], along = vBandCoords[i + 1];
      float span = unpackHalf2x16(vBands[i + 1]).x;
      rim = min(rim, length(vec2(d, along - clamp(along, 0.0, span))));
      float normalTravel = dot(travel, vec2(-edge.y, edge.x));
      if (abs(normalTravel) < 1e-6) continue;
      float t = -d / normalTravel;
      float u = along + t * dot(travel, edge);
      if (t > 0.0 && t < hit && u >= 0.0 && u <= span) {
        hit = t;
        tangent = edge;
      }
    }
  }
  vec2 point = vGroundXZ + hit * travel;
  bool wall = hit < 1.0;
  vec2 uv = point;
  uint heading = vGroundMaterial >> ${PAVING_DIRECTION_SHIFT}u;
  if (wall) uv = vec2(dot(point, normalize(tangent)), depth * hit);
  else if (heading != 0u) {
    // The floor axis and the refracted hit point are both in tile space.
    float angle = float(heading - 1u) * ${Math.PI / (PAVING_DIRECTION_STEPS - 1)};
    vec2 along = vec2(cos(angle), sin(angle));
    uv = point * mat2(along, -along.y, along.x);
  }
  // Filter the grout before individual tiles become too small to resolve.
  vec2 joint = abs(fract(uv / 0.25 + 0.5) - 0.5) * 0.25;
  float grout = (1.0 - smoothstep(0.003, 0.006 + fp, min(joint.x, joint.y)))
    * (1.0 - smoothstep(0.015, 0.12, fp));
  vec3 lining = wall ? mix(vec3(1.95, 1.12, 1.03), vec3(0.42, 0.69, 0.82), hit)
                     : vec3(0.83, 1.02, 1.06);
  if (wall) lining *= 1.0 - 0.20 * smoothstep(0.88, 1.0, hit);
  else lining *= 0.78 + 0.22 * smoothstep(0.0, 0.65, rim);
  vec3 bed = c * lining * (1.0 - 0.13 * grout);
  // Moving caustics on the lining fade in shade and below pixel resolution.
  if (sun > 0.0 && fp < 0.18) {
    vec2 drift = vec2(0.23, -0.13) * uTime;
    vec2 warp = surfaceNoise((point + drift) / 48.0, 48.0, fp);
    float focus = surfaceNoise((point - drift + 0.34 * warp) / 27.0, 27.0, fp).r;
    float glow = 1.0 - smoothstep(0.0, 0.085, abs(focus));
    bed += c.g * vec3(0.23, 0.16, 0.12) * glow * sun * (1.0 - smoothstep(0.03, 0.18, fp));
  }
  return mix(c, bed, detail);
}
#endif
float pavingEdgeGrout(vec4 jac) {
  if (!uGroundBlend) return 0.0;
  float grout = 0.0;
  for (int i = 0; i < 4; i += 2) {
    uint meta = vBands[i];
    if (meta >= ${POOL_WALL}u || (meta & 255u) != ${PAVING_EDGE_REF_CM}u) continue;
    vec2 along = unpackHalf2x16(vBands[i + 1]);
    vec2 normal = vec2(-along.y, along.x);
    float pixelWidth = abs(dot(jac.xy, normal)) + abs(dot(jac.zw, normal));
    float scale = (meta & ${ONE_SIDED}u) != 0u ? 0.5 : 1.0;
    grout = max(grout, pavingGrout(vBandCoords[i] * scale, pixelWidth * scale));
  }
  return grout;
}
vec3 groundShade(uint ramp, float temperature, float visibility, float grassAutumn) {
  vec4 lit = vGroundLight, dim = vGroundShade;
  vec3 inSun, inShade;
  shadeColours(groundLightingRamp(ramp), lit.a * 11.0, lit.rgb, dim.a * 11.0, dim.rgb, visibility < 1.0 && lit.a > dim.a,
    fogAt(vRay, uCamPos.y), vHaze, temperature, grassAutumn, inSun, inShade);
  return shadowColour(inSun, inShade, visibility);
}

#ifndef NO_WATER
vec3 coastTransition(vec3 colour, Coast coast, float fp, float heightWidth, float visibility, inout bool mirror) {
  // The signed distance follows the rendered mesh. Only the swash moves,
  // leaving the damp high-water mark and the underlying geography fixed.
  float scale = coast.sandy ? 1.0 : ${BANK_SCALE};
  if (coast.channelWidth > 0.0) scale = min(scale, 0.045 * coast.channelWidth);
  float dist = vWater > 0.5 ? coast.metres / scale : -length(vec2(coast.metres / scale, coast.rise));
  if (abs(dist) >= coastReach) return colour;
  vec2 uv = vEdgeNoiseUV;
  float bank = edgeNoiseAt(uv * 0.125, fp * 0.125).r;
  float ripple = edgeNoiseAt(uv, fp).r;
  float wind = waterChop();
  float cove = surfaceNoise(landscapeUV(uv), ${PUDDLE_PERIOD_M}.0, fp).g;
  float phase = uTime * (0.96 + 0.48 * wind) + cove * 7.0 + bank * 2.0;
  // Incoming waves weaken gradually around the corners of an inlet.
  float surf = mix(1.0, 0.22 + 0.24 * wind, smoothstep(0.0, 6.0, coast.seaMetres - coast.metres));
  float swell = sin(phase) * (0.65 + 0.95 * wind) * surf;
  // Vary the waterline on several scales in the same frame on both sides.
  float pockets = edgeNoiseAt(uv * 0.5, fp * 0.5).g;
  float grit = edgeNoiseAt(uv * 4.0, fp * 4.0).r;
  float offset = 5.0 * cove + 6.0 * bank + 3.6 * pockets + 1.9 * ripple + 0.85 * grit;
  float d = dist + offset;
  float wash = d + swell;
  // Let the reflection mask follow the same swash as the colour.
  if (fp < 4.0 && abs(dist) < 9.0 && iceThaw(vGroundTemperature) > 0.0) mirror = wash > 0.0;
  float aa = min(2.0, 0.35 * fp / scale);
  vec3 bed = groundShade(coast.land, vGroundTemperature, visibility, 0.0);
  vec3 foamLight = groundShade(${MATERIAL_FLAG | MAT.SNOW}u, 99.0, visibility, 0.0);
  // Expose silt under the vegetation at the waterline.
  if (!coast.sandy) bed = mix(bed, foamLight * vec3(0.56, 0.47, 0.35), 0.65 + 0.30 * bank);
  vec3 damp = groundDetail(bed, uv, fp, heightWidth, 0.64, false, 0.0) * vec3(0.72, 0.74, 0.79);
  float sheen = pow(max(0.0, 1.0 + gWinD.y), 3.0) * smoothstep(-5.0, 0.0, d);
  damp = mix(damp, vHaze, 0.32 * sheen);
  vec3 film = mix(damp, foamLight * vec3(0.42, 0.69, 0.72), 0.56 + ripple * 0.35);
  vec3 beach = mix(damp, film, smoothstep(-0.65 - aa, 0.85 + aa, wash));
  float exposed = vWater > 0.5 ? smoothstep(0.0, 7.0, dist) * smoothstep(-0.5, 4.5, d)
    : smoothstep(1.0, 8.0, -d + 2.5 * grit) * smoothstep(0.0, 3.0, -dist);
  beach = mix(beach, colour, exposed);

  // A thin advancing lip with broken patches of froth behind it.
  float bubbles = edgeNoiseAt(uv * 4.0 + vec2(0.0, 0.012 * swell), fp * 4.0).r;
  float lip = 1.0 - smoothstep(0.12, 0.85 + aa, abs(wash - 0.42 + bubbles));
  float froth = smoothstep(-0.24, 0.32, ripple + bubbles) * smoothstep(0.0, 1.0, wash)
              * (1.0 - smoothstep(1.0, 4.5 + 3.0 * wind, wash));
  float foam = max(lip * (0.68 + 0.62 * bubbles), froth * 0.68) * (0.52 + 0.48 * wind);
  // Offshore breakers advance towards the swash and dissipate before the next crest.
  float wave = 0.5 + 0.5 * cos(phase + 0.89 * d + ripple);
  float crest = smoothstep(0.79, 1.0, wave) * smoothstep(2.5, 5.0, d) * (1.0 - smoothstep(7.0, 11.0, d));
  foam += (1.0 - foam) * crest * smoothstep(-0.24, 0.20, bubbles + ripple) * wind * 0.68;
  float fade = (1.0 - smoothstep(10.0, coastReach, abs(dist))) * (1.0 - smoothstep(4.0, 14.0, fp));
  return mix(colour, mix(beach, foamLight, foam * surf), fade * smoothstep(0.0, 1.0, iceThaw(vGroundTemperature)));
}
#endif

vec3 poolCoping(vec3 colour, Coping edge, float fp, float visibility, vec3 illumination) {
  float aa = max(0.5 * fp, 0.001);
  float band = 1.0 - smoothstep(copingWidth - aa, copingWidth + aa, edge.metres);
  // Centre an end tile on each vertex so the rounded corner stays free of grout.
  float count = max(1.0, round(edge.span / 0.48));
  float tile = edge.t * count;
  float joint = abs(fract(tile) - 0.5) * edge.span / count;
  float index = floor(tile + 0.5);
  float variation = index == 0.0 || index == count ? 0.0 : 0.07 * (glitterHash(vec2(index, count)) - 0.5);
  float shade = variation - 0.30 * pavingGrout(joint, fp);
  shade -= 0.24 * pavingGrout(abs(copingWidth - edge.metres) * 0.55, fp * 0.55);
  shade += 0.12 * pavingGrout(edge.metres * 0.45, fp * 0.45);
  uint stone = 0xe8dfccu | (vGroundRamp & ${GLOW_LEVEL_MASK << GLOW_SHIFT}u);
  vec3 lit = groundShade(stone, 99.0, visibility, 0.0) * (1.0 + illumination);
  lit *= 1.0 + shade * (1.0 - smoothstep(0.06, 0.22, fp));
  return mix(colour, lit, band * (1.0 - smoothstep(0.22, copingMaxPixel, fp)));
}

vec3 coverTransition(vec3 colour, vec2 wxz, float footprint, float widePixel, float visibility,
                     out float original, out float snowFree, out Coast coast, out Coping coping) {
  coast = noCoast;
  coping = noCoping;
  original = 1.0;
  snowFree = 1.0;
  if (vSelfLit > 0.5 || vElevated > 0.5 || (uSpeckle == 0 && groundIsAsphalt(vGroundRamp))) return colour;
  if (vWater > 0.5 && (vGroundRamp & ${PAYLOAD_MASK}u) == ${MAT.POOL}u) return colour;
  const float snowTemp = ${CLIMATE.SNOW_C.toFixed(1)};
  const float bareTemp = ${CLIMATE.SNOW_C.toFixed(1)} + 0.1;
  float snow = -1.0;
  if (uSnowEdge && groundCanSnow(vGroundRamp)) {
    snow = groundSnowMask(wxz, vGroundTemperature + vGroundSnow.y, footprint);
    snowFree = 1.0 - snow;
    // Reuse the lit face colour unless the sample disagrees with its provoking vertex.
    float snowBlend = abs(snow - vGroundSnow.x);
    if (snowBlend > 0.0) colour = mix(colour, groundShade(vGroundRamp, vGroundSnow.x > 0.0 ? bareTemp : snowTemp, visibility, vGrassAutumn), snowBlend);
  }

  uint other, otherPlants;
  uint id = vGroundRamp & ${PAYLOAD_MASK}u;
  bool water = (vGroundRamp & ${MATERIAL_FLAG}u) != 0u && ${WATER_ID_GLSL};
  if (uGroundPatterns && uWire == 0 && widePixel < 14.0) {
    if (water) coast.flowDistance = vWaterDistances.z * coastReach;
    if (vWaterDistances.x < 1.0) {
      coast.metres = vWaterDistances.x * coastReach;
      if (!water) coast.metres += (1.0 - vWaterDistances.w) * ${LAND_DISTANCE_EXTRA}.0;
      coast.seaMetres = vWaterDistances.y * coastReach;
      coast.rise = (1.0 - vWaterDistances.z) * coastReach;
      coast.sandy = (vWaterBank & ${BANK_SAND}u) != 0u;
      coast.channelWidth = float(vWaterBank >> ${BANK_WIDTH_SHIFT}u) * 0.5;
      coast.land = (vWaterBank & ${PAYLOAD_MASK}u) | (vGroundRamp & ${GLOW_LEVEL_MASK << GLOW_SHIFT}u);
      if ((vWaterBank & ${BANK_MATERIAL}u) != 0u) coast.land |= ${MATERIAL_FLAG}u;
    }
  }
  if (water) return colour;
  bool showCoping = uSpeckle == 1 && footprint < copingMaxPixel && vStreetNormal.y > 0.0;
  float blend = groundMask(wxz, footprint, widePixel, showCoping, other, otherPlants, coping);
  if (blend <= 0.0) return colour;
  original -= blend;
  float grassAutumn = uSpeckle == 1 && otherPlants == ${VEGETATION.grass}u
    ? grassAutumnWeight(other, vStreetNormal.y, vGroundTemperature, wxz.y) : 0.0;
  float otherOffset = otherPlants == ${VEGETATION.woodland}u ? ${CLIMATE.FOREST_SNOW_DELAY_C}.0 : 0.0;
  if (uSnowEdge && groundCanSnow(other)) {
    if (snow < 0.0 || otherOffset != vGroundSnow.y) snow = groundSnowMask(wxz, vGroundTemperature + otherOffset, footprint);
    if (snow > 0.0 && snow < 1.0) {
      vec3 dry = groundShade(other, bareTemp, visibility, grassAutumn);
      return mix(colour, mix(dry, groundShade(other, snowTemp, visibility, grassAutumn), snow), blend);
    }
    return mix(colour, groundShade(other, snow == 1.0 ? snowTemp : bareTemp, visibility, grassAutumn), blend);
  }
  return mix(colour, groundShade(other, vGroundTemperature + otherOffset, visibility, grassAutumn), blend);
}
#endif
${ROAD_ASPHALT_GLSL}
vec3 streetLight(vec2 local, float wet, vec3 filmNormal, float asphaltGloss, out vec3 reflection, out float whiteLight) {
  reflection = vec3(0.0);
  whiteLight = 0.0;
  vec2 uv = local * uStreet.z;
  vec2 edge = min(uv, 1.0 - uv);
  float fade = clamp(16.0 * min(edge.x, edge.y), 0.0, 1.0);
  if (fade <= 0.0) return vec3(0.0);
  ivec2 cell = ivec2(uv * ${STREET_LIGHT.SIZE}.0);
  // Undo the curvature drop to compare with the lamps' tile heights.
  float y = uCamPos.y + vRay.y + dot(vRay.xz, vRay.xz) / (2.0 * 6371000.0);
  vec3 light = vec3(0.0);
  for (int i = 0; i < ${STREET_LIGHT.SLOTS}; ++i) {
    uvec4 lamp = texelFetch(uStreetMap, ivec3(cell, i), 0);
    if (lamp.w == 0u) break;
    bool white = (lamp.w & ${STREET_LAMP.WHITE}u) != 0u;
    bool raised = (lamp.w & ${STREET_LAMP.ELEVATED}u) != 0u;
    if (!raised && vElevated > 0.5) continue;
    vec2 dxz = vec2(lamp.xz) / ${STREET_LIGHT.XZ_SCALE}.0 - ${STREET_LIGHT.RADIUS_M}.0 - local;
    float dy = float(lamp.y) / ${STREET_LIGHT.Y_SCALE}.0 - ${STREET_LIGHT.Y_BIAS}.0 - y;
    float height = ${STREET_LIGHT.HEAD_M.toFixed(3)} - dy;
    float r = max(0.0, 1.0 - dot(dxz, dxz) / ${(STREET_LIGHT.RADIUS_M ** 2).toFixed(1)});
    // The slab shields the level below, including the fascia immediately under the road.
    float below = raised ? smoothstep(-0.3 - 2.7 * max(0.0, vStreetNormal.y), 0.1, height)
                         : smoothstep(-12.0, -2.0, height);
    // The upper roadway also blocks light from fixtures on the span below it.
    float h = below * (vElevated > 0.5 ? 1.0 - smoothstep(1.5, 4.0, height) : smoothstep(-2.0, 5.0, dy));
    vec3 ray = vec3(dxz.x, dy, dxz.y);
    vec3 toLamp = ray * inversesqrt(max(0.01, dot(ray, ray)));
    float incidence = max(0.0, dot(vStreetNormal, toLamp));
    float temperature = float(lamp.w & ${STREET_LAMP.LEVELS - 1}u) / ${(STREET_LAMP.LEVELS - 1).toFixed(1)};
    vec3 tint = mix(vec3(1.0, 0.93, 0.70), vec3(0.94, 1.20, 1.95), temperature);
    // A little diffuse spill softens grazing angles. Never multiply overlapping pools.
    float strength = r * r * h * (0.18 + 0.82 * incidence);
    if (white) whiteLight = max(whiteLight, strength);
    else light = max(light, tint * strength);
#ifndef NO_WET
    if (wet > 0.0 && incidence > 0.0 && h > 0.0) {
      // A rough film stretches a point light along the viewing direction at grazing angles.
      vec3 halfRay = toLamp - gWinD;
      float nh = dot(filmNormal, halfRay);
      vec3 slope = (halfRay - nh * filmNormal) / max(nh, 0.001);
      vec3 across = cross(filmNormal, gWinD);
      float lateral = dot(slope, across);
      float lobe = 1.0 / (1.0 + 23.0 * dot(slope, slope) + 135.0 * lateral * lateral);
      float shine = lobe * (0.95 + 0.80 * lobe) + 0.10 * sqrt(lobe);
      vec3 lampRgb = white ? vec3(1.0) : kelvinRgb(mix(${WINDOW_LIGHT.KELVIN_MIN.toFixed(1)}, ${WINDOW_LIGHT.KELVIN_MAX.toFixed(1)}, temperature));
      reflection += lampRgb * (shine * h * smoothstep(0.0, 0.50, r));
    }
#ifdef ROAD_ASPHALT
    else if (asphaltGloss > 0.0 && !white && incidence > 0.0 && h > 0.0) {
      reflection += tint * (0.16 * asphaltGloss * h * r * r * asphaltLobe(filmNormal, toLamp));
    }
#endif
#endif
  }
  reflection *= fade;
  whiteLight *= fade;
  return light * fade;
}
out vec4 oColor;
void main() {
#ifndef NO_WINDOWS
  if (vSurfaceTexture == ${BUILDING_TEXTURE.ROOF_CAP} && dot(vRay, vRay) > ${(SUPER_DETAIL_RADIUS_M ** 2).toFixed(1)}) discard;
#endif
#if !defined(NO_ROADS) && !defined(OPAQUE)
  // Only the separate road ribbons can contain thawing ice crossings.
  if (vIceThaw > 0.0) discard;
#endif
#ifdef CROWN_FOLIAGE
  float leaf = 0.0;
  if (texturedTree() && vLeafFace > 0.0) leaf = spraySample(vCrownPos.xy);
  treeTransition();
#endif
  writeLogDepth();
  // in a cast shadow the face keeps only the sky's light (vShade), at its edge the penumbra's
  float visibility = sunLit();
  vec3 c = sunShaded(visibility);
  float direct = directVisibility(visibility);
  // a cloud deck's underside: the sun behind it (the true sun, uSun: the light's direction is the moon's by night)
  if (vCloudSun > 0.0) c = mix(c, ${glslRgb(CLOUD_SUN.RGB)}, vCloudSun * cloudSunGlow(normalize(vRay), uSun));
  vec2 wxz = uCamPos.xz + vRay.xz;
#ifdef CLOUD_GLOW
  if (uCloudGlowCount > 0 && vCloudUnderside > 0.0 && vRay.y > 0.0) {
    float h = uCamPos.y + vRay.y + dot(vRay.xz, vRay.xz) / (2.0 * 6371000.0);
    c += cloudGlow(wxz, h) * vCloudUnderside * (1.0 - fogAt(vRay, uCamPos.y));
  }
#endif
#ifndef NO_WINDOWS
  // Frames, glazing and trim are painted from a white reference instead of the wall.
  gWinSun = direct * vDirectSun;
  gWinRef = vRef;
  if (visibility < 1.0) gWinRef *= c / max(vColor, vec3(0.001));
#endif
  vec3 eye = toEye(uCamPos + vRay);
  gWinD = -eye / max(length(eye), 1e-4);
#ifdef CROWN_FOLIAGE
  float foliage = 0.0;
  if (texturedTree()) {
    if (vLeafFace > 0.0) {
      float back = pow(max(0.0, dot(gWinD, uSun)), 4.0) * vDirectSun;
      // Use the same instance colour and climate shading at every distance.
      foliage = 0.65 * (leaf - 0.55) + 0.72 * (vCrownPos.z - 0.75);
      foliage += 0.28 * back * leaf * direct;
    } else if (vSelfLit < 0.5) {
      float grain = texture(uTreeAtlas, vec3(vCrownPos.xy, ${SPRAY.BARK}.0)).r;
      c *= vec3(0.90,1.06,1.23) * vCrownPos.z * grain * 1.57;
    }
  } else if (uFoliageLayer >= 0) {
    vec3 crownDx = dFdx(vCrownPos), crownDy = dFdy(vCrownPos);
    if (vLeafFace > 0.0) {
      foliage = crownDetail(vCrownPos, crownDx, crownDy, -gWinD, direct * vDirectSun);
    }
  }
  if (vLeafFace > 0.0) c *= 1.0 + foliage * (1.0 - fogAt(vRay, uCamPos.y));
#endif
  // Derivatives must be taken outside non-uniform control flow.
  vec4 jac = vec4(dFdx(wxz), dFdy(wxz));
#ifndef NO_WATER
  vec2 heightJac = vec2(dFdx(vRay.y), dFdy(vRay.y));
#endif
  vec2 fw = abs(jac.xy) + abs(jac.zw);
  vec2 winFw = fwidth(vWinUV);
#ifndef NO_WET
  vec2 puddlePos = puddleAxes() * wxz + uPuddleFrame.xy;
#endif
  Asphalt asphalt = plainAsphalt();
  bool roadAsphalt = false;
  bool roadPuddles = false;
  float groundOriginal = 1.0;
  float snowFree = 1.0;
#ifdef GROUND_TRANSITIONS
  float heightWidth = fwidth(vGroundHeight);
#ifdef TERRAIN_LIGHT
  if (uWire == 0) c = reliefColour(c, vEdgeNoiseUV, max(max(fw.x, fw.y), heightWidth));
#endif
  // At a grazing angle the long axis of a pixel often runs along the beach.
  // Use its area for wide bands so a distant coastline stays continuous.
  float widePixel = sqrt(abs(jac.x * jac.w - jac.y * jac.z));
  Coast coast;
  Coping coping;
  c = coverTransition(c, wxz, max(fw.x, fw.y), widePixel, visibility, groundOriginal, snowFree, coast, coping);
  bool natural = uWire == 0 && uSpeckle == 1 && vWater < 0.5 && vSelfLit < 0.5 && vElevated < 0.5
    && vStreetNormal.y >= 0.0 && groundIsNatural(vGroundRamp);
  LandscapePattern landscape = uniformLandscape;
  if (natural) landscape = landscapePattern(vEdgeNoiseUV, max(fw.x, fw.y));
  // Runway paint shares the colours but has no road frame.
  uint paintId = vGroundRamp & ${PAYLOAD_MASK}u;
  bool paintOverlay = (paintId == ${ZEBRA_WHITE}u || paintId == ${ZEBRA_YELLOW}u) && hasRoadFrame(vWinEdge);
  vec2 paintFw = fwidth(vForkSize);
  // Default footways and their bridge decks carry a literal colour instead of a material ID.
  bool paved = paintOverlay || groundIsPaved(vGroundRamp) || groundHasHardSurfaceFlags(vGroundRamp);
  bool textured = uSpeckle == 1 ? vStreetNormal.y >= 0.0 : (paved || vGroundMaterial != 0u) && vStreetNormal.y > 0.0;
  if (textured && vWater < 0.5 && vSelfLit < 0.5) {
    float exposed = uSnowEdge ? snowFree : 1.0 - vGroundSnow.x;
    float clear = (1.0 - fogAt(vRay, uCamPos.y)) * mix(0.18, 1.0, exposed);
    if (vGroundMaterial == ${MAT.AIRFIELD_CONCRETE}u) clear *= 0.35;
    // Break up the smooth bands of the elevation mesh on exposed slopes.
    if (natural && !paved) {
      float slope = 1.0 - smoothstep(0.68, 0.95, vStreetNormal.y);
#ifdef TERRAIN_LIGHT
      if (useReliefLight()) slope = smoothstep(0.14, 0.88, vReliefLit.w);
#endif
      clear *= 1.0 + 1.3 * slope * exposed;
    }
#ifdef ROAD_ASPHALT
    bool parking = (vGroundRamp & ${PAVED_PARKING_FLAG}u) != 0u;
    bool roadFrame = uSpeckle == 0 && hasRoadFrame(vWinEdge);
    roadAsphalt = uWire == 0 && (uSpeckle == 0 || parking) && (paintOverlay || groundIsAsphalt(vGroundRamp))
      && (vGroundRamp & ${PAYLOAD_MASK}u) != ${MAT.AIRFIELD_ASPHALT}u;
    roadPuddles = vWet > 0.0 && uWire == 0 && (roadAsphalt || roadFrame);
    if (roadAsphalt || roadPuddles) {
      asphalt = roadSurface(puddlePos, roadFrame ? winFw : fw, max(fw.x, fw.y), clear, direct, roadAsphalt, paintOverlay, paintFw);
    }
#endif
    if (!roadAsphalt) c = groundDetail(c, vEdgeNoiseUV, max(fw.x, fw.y), heightWidth, clear, paved, landscape.contrast);
  }
#endif
  float wet = 0.0;
  vec3 filmNormal = vStreetNormal;
#ifndef NO_WET
  vec2 ripple = vec2(0.0);
  if (vWet * snowFree > 0.0 && dot(vStreetNormal, gWinD) < 0.0) {
    // Rain coats pitched roofs continuously. Only flat roofs and roads collect puddles.
    bool pitchedRoof = uWindows > 0 && vStreetNormal.y < 0.99999;
    float footprint = max(fw.x, fw.y);
    if (pitchedRoof) wet = uWetness.x;
    else if (roadPuddles) wet = asphalt.water * snowFree;
    else if (inPuddle(puddlePos, vWet * snowFree, footprint)) wet = uWetness.x * snowFree;
    if (!pitchedRoof && wet > 0.0) {
      ripple = rainSlope(puddlePos, uWetness.x, footprint, dot(vRay, vRay), roadPuddles);
      if (ripple != vec2(0.0)) filmNormal = normalize(vStreetNormal - vec3(ripple.x, 0.0, ripple.y));
    }
  }
#endif
  vec3 reflection = vec3(0.0);
  vec3 illumination = vec3(0.0);
  if (uStreetGain.r > 0.0 && vSelfLit < 0.5 && vWater < 0.5) {
    float whiteLight;
    vec3 normal = wet > 0.0 ? filmNormal : asphalt.normal;
    illumination = streetLight(wxz - uStreet.xy, wet, normal, asphalt.gloss, reflection, whiteLight) * uStreetGain;
    // The diffuse pool of light becomes visible as skylight fades.
    illumination *= 1.0 - 0.85 * uClearDusk;
    whiteLight *= 1.0 - 0.85 * uClearDusk;
    // A small diffuse floor keeps dark materials such as asphalt readable under a lamp.
    c += max(c, vec3(0.035, 0.042, 0.084)) * illumination;
    if (whiteLight > 0.0) {
      c += max(c * uStreetWhiteGain, vec3(0.16)) * whiteLight;
      illumination += uStreetWhiteGain * whiteLight;
    }
  }
#ifndef NO_WINDOWS
  gWinRef *= 1.0 + illumination;
#endif
#ifdef BUILDING_SPILL
  c += vBuildingLight;
  gWinRef += vBuildingLight;
#endif
#ifdef GROUND_TRANSITIONS
  vec4 groundJac = vec4(dFdx(vGroundXZ), dFdy(vGroundXZ));
#endif
#ifdef VEGETATION_TEXTURE
  vec3 toCamera = -gWinD;
  float horizontal = length(toCamera.xz);
  float incidence = max(0.05, dot(vStreetNormal, toCamera));
  float projection = max(vStreetNormal.y, 0.0) / incidence;
  float slope = horizontal * projection;
  float planting = 1.0;
  vec2 fade = vec2(0.0);
  float vegetationWeight = 0.0;
  if (uVegetationEnabled && vVegetation > 0.0) {
    fade = grassFade(length(vRay));
    if (fade.x > 0.0) vegetationWeight = snowFree * groundOriginal;
  }
#endif
#ifdef CROP_ROWS
  // Keep the crop edges crisp up close and filter them over a pixel.
  vec2 cropWidth = fwidth(vCropUV);
  float cropAA = clamp(0.5 * length(fwidth(vCropXZ)), 0.0001, ${CROP_EDGE_AA_M});
  float rowReach = 0.0;
#ifdef VEGETATION_TEXTURE
  vec2 rowDelta = vec2(dFdx(vCropUV.y), dFdy(vCropUV.y));
  if (vegetationWeight > 0.0 && vCrop.x > 0.0) {
    // Recover metres across a row per metre in world XZ, including the tile rotation.
    float det = jac.x * jac.w - jac.y * jac.z;
    vec2 across = rowDelta.x * vec2(jac.w, -jac.z) + rowDelta.y * vec2(-jac.y, jac.x);
    if (abs(det) > 1e-10) rowReach = 0.55 * projection * dot(toCamera.xz, across / det);
  }
#endif
  if (vCrop.x > 0.0) {
    vec4 bed = cropBed(cropWidth, cropAA, rowReach);
#ifdef VEGETATION_TEXTURE
    planting = bed.a;
#endif
    c *= 1.0 + snowFree * groundOriginal * bed.rgb * (1.0 - fogAt(vRay, uCamPos.y));
  }
#endif
  uint groundMaterial = vGroundMaterial & ~${PAVING_DIRECTION_MASK}u;
  if (groundMaterial == ${MAT.AIRFIELD_ASPHALT}u || groundMaterial == ${MAT.AIRFIELD_CONCRETE}u) {
    // Broad forward reflection from dry, rough aggregate. Paint is drawn separately.
    vec3 reflected = reflect(normalize(vRay), normalize(vStreetNormal));
    float lobe = pow(max(0.0, dot(reflected, uSun)), 12.0);
    float grazing = 1.0 - smoothstep(0.08, 0.60, uSun.y);
    c += vec3(0.12, 0.09, 0.045) * lobe * grazing * visibility * vDirectSun
      * smoothstep(0.0, 0.045, uSun.y) * (1.0 - fogAt(vRay, uCamPos.y));
  }
  if (groundMaterial != 0u && groundMaterial != ${TAGGED_ASPHALT_ID}u) {
    vec2 size = vec2(0.24);
    bool laid = false;
    bool paving = groundMaterial == ${PAVING_STONES_ID}u;
    switch (groundMaterial - ${GROUND_SURFACE_START}u) {
      ${LAID_SURFACES.map(([name, across, along]) =>
        `case ${GROUND_SURFACE_NAMES.indexOf(name)}u: size = vec2(${across.toFixed(2)}, ${along.toFixed(2)}); laid = true; break;`).join('\n      ')}
      case ${MAT.AIRFIELD_CONCRETE - GROUND_SURFACE_START}u: size = vec2(5.0); laid = true; break;
      case ${GROUND_SURFACE_NAMES.indexOf('grass')}u: size = vec2(1.0); break;
      case ${GROUND_SURFACE_NAMES.indexOf('fine_gravel')}u: size = vec2(0.10); break;
      case ${GROUND_SURFACE_NAMES.indexOf('sand')}u: size = vec2(0.6, 0.28); break;
      default: break;
    }
    bool deckPlanks = (vWinEdge.z == ${TIMBER_DECK_UV}.0 && vWinEdge.xy == vec2(0.0))
      || (vElevated > 0.5 && vWinEdge.x < ${TRACK_EDGE + 0.5}
        && groundMaterial == ${GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf('wood')}u);
    // Each deck board spans the width of the deck, with seams only along the way.
    vec2 metres = wxz, pixelWidth = fw;
    uint direction = vGroundMaterial >> ${PAVING_DIRECTION_SHIFT}u;
    if (direction != 0u && !deckPlanks) {
      float angle = float(direction - 1u) * ${Math.PI / (PAVING_DIRECTION_STEPS - 1)} + uOffset.w;
      vec2 along = vec2(cos(angle), sin(angle)), across = vec2(-along.y, along.x);
      mat2 axes = mat2(across, along);
      metres = wxz * axes;
      pixelWidth = abs(jac.xy * axes) + abs(jac.zw * axes);
    }
    vec2 uv = deckPlanks ? vec2(0.5, vWinUV.x / size.y) : metres / size;
    if (laid && size.x < 1.0) uv.x += 0.5 * mod(floor(uv.y), 2.0);
    vec2 sampleWidth = (deckPlanks ? vec2(0.0, fwidth(vWinUV.x)) : pixelWidth) / size;
    float detail = 1.0 - smoothstep(0.18, 0.55, max(sampleWidth.x, sampleWidth.y));
    vec2 joint = min(fract(uv), 1.0 - fract(uv));
    float shade = 0.09 * (glitterHash(floor(uv)) - 0.5);
    if (paving) {
      vec2 distance = joint * size;
      float grout = max(pavingGrout(distance.x, pixelWidth.x), pavingGrout(distance.y, pixelWidth.y));
#ifdef GROUND_TRANSITIONS
      if (detail > 0.0 && vElevated < 0.5) grout = max(grout, pavingEdgeGrout(groundJac));
#endif
      shade = mix(shade, -${PAVING_JOINT.shade}, grout);
    } else if (groundMaterial == ${MAT.AIRFIELD_CONCRETE}u) {
      // A narrow expansion joint, filtered over the projected pixel footprint.
      float jointM = min(joint.x, joint.y) * size.x;
      float filterM = max(0.012, max(pixelWidth.x, pixelWidth.y));
      shade = shade * 0.55 - 0.26 * (1.0 - smoothstep(0.0, filterM + 0.014, jointM)) * min(1.0, 0.025 / filterM);
    } else if (laid) shade -= 0.15 * (1.0 - smoothstep(0.018, 0.07, min(joint.x, joint.y)));
    c *= 1.0 + snowFree * groundOriginal * detail * shade * (1.0 - fogAt(vRay, uCamPos.y));
  }
#ifdef VEGETATION_TEXTURE
  if (vegetationWeight > 0.0 && planting > 0.0) {
    bool crop = vVegetation == ${VEGETATION.crop}.0;
    bool wood = vVegetation == ${VEGETATION.woodland}.0;
    float scale = (crop ? 0.68 : wood ? 0.57 : 1.0) / ${VEGETATION_TEXTURE_PERIOD_M}.0;
    vec2 uv = wxz * scale;
    vec2 gradX = jac.xy * scale, gradY = jac.zw * scale;
    float heightScale = crop ? ${CROP_BLADE_HEIGHT_SCALE} : wood ? ${WOODLAND_BLADE_HEIGHT_SCALE} : 1.0;

    // Replace just the projected area lost to thinning. The probability of seeing soil
    // through overlapping blades is exp(-area); the two populations add in the exponent.
    const vec2 area = 0.0415 * 0.52 * vec2(0.56, 0.43) /
      vec2(${GRASS_NEAR.spacing ** 2}, ${GRASS_FAR.spacing ** 2});
    float cover = 1.0 - exp(-dot(area, fade) * heightScale * slope * planting);
    vec2 tuft = textureGrad(uVegetationTexture, uv, gradX, gradY).rg;
    vec2 offset = uSun.xz * scale * (0.11 * heightScale / max(uSun.y, 0.23));
    float caster = textureGrad(uVegetationTexture, uv + offset, gradX, gradY).r;
    float relief = (tuft.r - 0.10) * 0.42 + 0.20 * (tuft.g - 0.5)
      - max(caster - tuft.r, 0.0) * 0.24 * direct * vDirectSun;
    float grazing = smoothstep(0.65, 2.0, slope);
    float detail = relief * (1.0 - 0.65 * grazing);
    if (grazing > 0.0) {
      detail += grazing * projectedGrassBlades(wxz, toCamera.xz / horizontal, 1.0 / slope, jac, 0.78 * heightScale);
    }
    // The tips become more visible as low angles hide the darker roots.
    vec3 grass = shadowColour(vGrassLit, vGrassShade, visibility) * mix(0.88, 0.90, smoothstep(3.0, 18.0, slope));
    vec3 field = mix(c, grass, cover) * (1.0 + detail * fade.x * min(1.0, planting * 2.0));
    c = mix(c, field, vegetationWeight * (1.0 - fogAt(vRay, uCamPos.y)));
  }
#endif
#ifdef GROUND_TRANSITIONS
  if (natural) {
    float exposed = uSnowEdge ? snowFree : 1.0 - vGroundSnow.x;
    float clear = (1.0 - fogAt(vRay, uCamPos.y)) * mix(0.18, 1.0, exposed);
    c = landscapeColour(c, landscape, clear);
  }
  if (coping.metres < copingWidth + 0.5 * copingMaxPixel) c = poolCoping(c, coping, max(fw.x, fw.y), visibility, illumination);
#endif
#ifndef NO_WINDOWS
  vec2 surfaceFw = fwidth(vSurfaceUV);
#endif
  vec3 baryFw = fwidth(vBary);
  // the face's normal from the ray's derivatives (faces are flat), toward the eye; for the windows
  vec3 faceN = cross(dFdx(vRay), dFdy(vRay));
  gWinN = dot(faceN, faceN) > 1e-12 ? normalize(faceN) : -gWinD;
  if (dot(gWinN, gWinD) > 0.0) gWinN = -gWinN;
#if !defined(NO_WINDOWS) || !defined(NO_ROADS)
#ifdef OPAQUE
  const bool fence = false;
#else
  bool fence = fencePanel(vWinEdge.xy);
  if (fence && !fenceBars(vWinUV, vWinEdge)) discard;
#endif
#endif
#ifndef NO_WATER
  bool sea = false;
  bool mirror = vWater > 0.5;
  vec3 channel = vec3(0.0);
  if (vWater > 0.5) {
    float shore = 1.0;
    sea = true;
    bool pool = false;
#ifdef GROUND_TRANSITIONS
    sea = (vGroundRamp & ${PAYLOAD_MASK}u) == ${MAT.SEA}u;
    pool = (vGroundRamp & ${PAYLOAD_MASK}u) == ${MAT.POOL}u;
    if (!pool && uGroundPatterns && uWire == 0) shore = vWaterDistances.w;
#endif
    vec3 base = c;
    float rapids = 0.0, current = 1.0;
    vec3 n = vec3(0.0, 1.0, 0.0), along = vec3(0.0);
    if (vWater > 1.5) {
      sea = false;
      n = normalize(vStreetNormal);
      if (n.y < 0.0) n = -n;
      along = riverDirection(n);
      rapids = smoothstep(0.04, 0.32, length(n.xz));
#ifdef GROUND_TRANSITIONS
      current = mix(smoothstep(0.0, coastReach, coast.flowDistance), 1.0, rapids);
#endif
      if (current > 0.0 && rapids < 1.0 && along.xz != vec2(0.0)) channel = vec3(normalize(along.xz), current);
    }
    if (rapids < 1.0) c = waterSurface(gWinD, wxz, jac, c, vHaze, pool, shore, direct, channel);
    if (vWater > 1.5) {
      float fp = sqrt(dot(jac, jac) + dot(heightJac, heightJac));
      float flow = mix(0.32 * (1.0 - smoothstep(0.3, 2.5, fp)), 1.0, rapids) * current;
      if (flow > 0.0) c = mix(c, riverSurface(mix(c, base, rapids), uCamPos + vRay, gWinD, max(fp, 0.001), direct, n, along), flow);
    }
    // Apply haze once, after reflections, just as for the base sea.
    float fog = fogAt(vRay, uCamPos.y);
    if (sea && uOrthoFar <= 0.0) fog = max(fog, surfaceHorizonFog(gWinD.y, uCamPos.y));
    c = hazeMix(c, vHaze, fog);
  }
#ifdef GROUND_TRANSITIONS
  if (coast.metres < coastReach && uGlitter.y > 0.0 && gWinD.y < 0.0)
    c = coastTransition(c, coast, widePixel, heightWidth, visibility, mirror);
#endif
#endif
  float selfLit = max(uSelfLit, vSelfLit);
  float alpha = direct * vDirectSun * uOutlined * (1.0 - selfLit);
  c *= asphalt.tone;
#ifndef NO_ROADS
  float apronCoverage = -1.0;
#ifdef ROAD_ASPHALT
  if (paintOverlay) {
    float fog = fogAt(vRay, uCamPos.y);
    c = roadPaint(c, paintId == ${ZEBRA_YELLOW}u, asphalt.paint.z * (1.0 - fog));
  } else
#endif
  // TRACK_EDGE, ROAD_EDGE: negative; a facade's edge length is positive
  if (!fence && vWinEdge.x < ${TRACK_EDGE + 0.5}) {
    float fog = fogAt(vRay, uCamPos.y);
#ifndef OPAQUE
    if (vWinEdge.x == ${APRON_ROAD_PAINT.EDGE}) {
      apronCoverage = apronPaintAt(vWinUV, winFw, vWinEdge.y, vWinEdge.z > 0.5);
      if (apronCoverage <= 0.0) discard;
    } else
#endif
    if (vWinEdge.x < ${ROAD_EDGE + 0.5}) c = roadMarkAt(c, vWinUV, vWinEdge, winFw, fog, vForkSize, asphalt.paint);
    else if (vWinEdge.y < 0.5) c = trackAt(c, vWinUV, winFw, fog, vWinEdge.z > 0.5, alpha);
#ifndef OPAQUE
    else {
      // The rail band writes only pixels covered by steel.
      float a = railCover(vWinUV, winFw);
      if (a <= 0.0) discard;
      c = railsAt(c);
      alpha = a * (1.0 - fog);
    }
#endif
  }
#endif
#ifdef ROAD_ASPHALT
  c += asphalt.sheen;
  if (wet == 0.0) c += reflection * (1.0 - 0.85 * uClearDusk);
#endif
#ifndef NO_WINDOWS
  if (uWindows > 0 && vSurfaceTexture >= 0 && vSurfaceTexture != ${BUILDING_TEXTURE.GLASS}) {
    float clear = 1.0 - fogAt(vRay, uCamPos.y);
    if (vWinEdge.x > 0.0 && vWinEdge.y > 0.0) {
      // Rain streaks run down the wall. Splash marks collect just above the footing.
      vec2 wall = vWinUV * vec2(3.0, 0.42);
      float streak = surfaceNoise(wall / 200.0, 200.0, max(3.0 * winFw.x, 0.42 * winFw.y)).r;
      float base = 1.0 - smoothstep(0.04, 1.35 + streak, vWinUV.y);
      float corner = 1.0 - smoothstep(0.0, 0.36, min(vWinUV.x, vWinEdge.x - vWinUV.x));
      c *= 1.0 + clear * (0.105 * streak - 0.22 * base - 0.08 * corner);
    } else if (vWinEdge == vec3(0.0) && vWinUV.y > 0.0 && vStreetNormal.y > 0.0) {
      // Weathering crosses the individual triangles of the roof, even on untagged buildings.
      float pixel = max(fw.x, fw.y);
      float patina = 0.22 * surfaceNoise(puddlePos / 256.0, 256.0, pixel).r
        + 0.16 * surfaceNoise(puddlePos / 32.0, 32.0, pixel).r;
      c *= 1.0 + clear * patina;
      if (vSurfaceTexture == ${BUILDING_TEXTURE.ROOF_METAL}) {
        float gloss = pow(max(0.0, dot(reflect(gWinD, gWinN), uSun)), 42.0);
        c = mix(c, uGlitterCore, 0.38 * gloss * clear * gWinSun * sunAboveHorizon());
      }
    }
  }
  vec3 wallBase = c;
  // wooden boards on walls and pitched roofs, under the windows
  if (fence && vWinEdge.z == ${WOOD_FENCE.SURFACE}.0) {
    float pitch = fencePitch(vWinEdge.x, ${WOOD_FENCE.PITCH_M});
    float board = floor(vWinUV.x / pitch + 0.5);
    float show = textureVisibility(vec2(winFw.x / pitch, 0.0)) * (1.0 - fogAt(vRay, uCamPos.y));
    c *= 1.0 + 0.20 * (glitterHash(vec2(board, 0.0)) - 0.5) * show;
  } else if (vWood > 0.5 && abs(gWinN.y) < ${BOARDS.MAX_UP}) {
    c = boardsAt(c, vWinUV.y, winFw.y, fogAt(vRay, uCamPos.y));
  }
  if (vSurfaceTexture > 0) {
    if (vSurfaceTexture != ${BUILDING_TEXTURE.GLASS}) c = surfaceTextureAt(c, vSurfaceUV, surfaceFw, vSurfaceTexture, fogAt(vRay, uCamPos.y));
  } else if ((fence || vWinEdge.xy == vec2(0.0)) && vWinEdge.z < 0.0 && abs(gWinN.y) < ${BOARDS.MAX_UP}) {
    c = surfaceTextureAt(c, vWinUV, winFw, int(-vWinEdge.z), fogAt(vRay, uCamPos.y));
  }
  // Tint the wall and its material below the eave before adding window lighting.
  if (uEaveShading && vEaveShade > 0.0) {
    float shade = 0.12 * smoothstep(0.0, 1.0, vEaveShade) * (1.0 - fogAt(vRay, uCamPos.y));
    c *= 1.0 - shade;
    wallBase *= 1.0 - shade;
  }
  if (vSurfaceTexture == ${BUILDING_TEXTURE.GLASS}) {
    if (facadeGlassAt(c, vSurfaceUV, vWinEdge, surfaceFw, fogAt(vRay, uCamPos.y))) alpha = 0.0;
  } else if (uWindows > 0 && vWinEdge.y > 0.0) {
    float fog = fogAt(vRay, uCamPos.y);
    // a lit window is a light source: alpha 0 keeps the silhouette rim pass off it
    if (windowAt(c, wallBase, vWinUV, vWinEdge, winFw, fog)) alpha = 0.0;
  }
#endif
#ifndef NO_WET
  // Damp pavement stays matte between puddles.
  if (vWet > 0.0) c *= 1.0 - 0.20 * vWet * (1.0 - fogAt(vRay, uCamPos.y));
  if (wet > 0.0) {
    // Sample individual flecks of pavement without smoothing neighbouring cells.
    // Suppress subpixel contrast toward the horizon to limit shimmer in flight.
    float film = 0.85;
    if (!roadAsphalt) {
      float grain = waterRand(mod(floor(puddlePos * 48.0), ${PUDDLE_PERIOD_M * 48}.0), 37.0);
      float detail = 1.0 - smoothstep(0.025, 0.24, max(fw.x, fw.y));
      film += (grain - 0.5) * (0.20 + 0.85 * detail);
    }
    float clear = 1.0 - fogAt(vRay, uCamPos.y);
    float fresnel = wetFresnel(dot(roadPuddles ? filmNormal : vStreetNormal, -gWinD), wet) * clear;
    c *= 1.0 - wet * clear * (0.18 + 0.10 * (film - 0.85));
    // Sky is the fallback. The post pass substitutes visible geometry at the same weight.
    c = mix(c, uHaze, fresnel);
    // Ring crests scatter skylight even when the reflected sky is featureless.
    if (roadPuddles) c += uHaze * (wet * clear * min(0.18, 1.75 * length(ripple)));
    c += reflection * (2.0 * film * fresnel);
  }
#endif
  // Keep every outline out of the water mask, including aircraft and dry variants.
  if (uWetness.y > 0.0) {
#ifndef NO_WET
    float flag = ripple != vec2(0.0) ? ${RAIN_ALPHA}.0 : 128.0;
    // Roads have no outline. Codes 1..15 carry their film coverage through
    // the wet fringe and LOD fade. Codes 16..31 carry other surfaces' outlines.
    if (wet > 0.0) {
      float payload = roadPuddles ? round(15.0 * wet / uWetness.x) : 16.0 + round(15.0 * alpha);
      alpha = payload > 0.0 ? (flag + payload) / 255.0 : 0.0;
    } else alpha = outlineAlpha(alpha);
#else
    alpha = outlineAlpha(alpha);
#endif
#ifndef NO_WATER
    // A horizontal screen-space mirror cannot represent a falling sheet.
    if (mirror && gWinD.y < 0.0 && (vWater < 1.5 || vStreetNormal.y > 0.99)) {
      float tag = sea ? ${SEA_ALPHA}.0 : ${WATER_ALPHA}.0;
      if (channel.z >= 0.25) {
        bool outlet = channel.z < 0.75;
        float bins = outlet ? ${OUTLET_HEADINGS}.0 : ${FLOW_HEADINGS}.0;
        float heading = round(atan(channel.y, channel.x) * (bins / ${2 * Math.PI}));
        tag = (outlet ? ${OUTLET_ALPHA}.0 : ${FLOW_ALPHA}.0) + mod(heading, bins);
      }
      alpha = tag / 255.0;
    }
#endif
    if (uLampLens) alpha = ${LAMP_LENS_ALPHA}.0 / 255.0;
  }
#ifdef CLOUD_GLOW
  // Clouds share the same range on both sides of the main frame.
  if (uWetness.y > 0.0) alpha = ${CLOUD_ALPHA}.0 / 255.0;
#endif
  if (selfLit > 0.5) c = emitLight(c, uEmit);
  // see-through: the blend's source alpha (the target's own alpha is kept, renderer.drawWorld)
  if (uClear > 0.0) alpha = 1.0 - uClear;
#ifndef NO_ROADS
  if (apronCoverage >= 0.0) alpha = apronCoverage;
#endif
#ifndef NO_WINDOWS
  if (uGloss > 0.0) {
    // The pane becomes more reflective and less transparent at grazing angles.
    float fres = pow(max(0.0, 1.0 - abs(dot(gWinN, gWinD))), 5.0) * ${GLASS_SHEEN_MAX.toFixed(2)} * uGloss;
    vec3 reflected = reflect(gWinD, gWinN);
    c = mix(c, glassEnvironment(reflected.y), fres);
    alpha = mix(alpha, 1.0, fres);
    // the sun mirrored to the eye: a stepped hot spot, opaque at its core
    float s = dot(reflected, uGlitterSun);
    float g = s > ${GLASS_GLINT[0]} ? 1.0 : s > ${GLASS_GLINT[1]} ? 0.55 : s > ${GLASS_GLINT[2]} ? 0.25 : 0.0;
    if (g > 0.0) {
      float sunlight = sunAboveHorizon() * gWinSun * uGloss * (1.0 - fogAt(vRay, uCamPos.y));
      if (g == 1.0) c = glassSunCore(c, sunlight);
      else c = min(c + mix(vec3(0.5), vec3(1.0), uGlitterCore) * (g * sunlight), vec3(1.0));
      alpha = mix(alpha, 1.0, g * sunlight);
    }
  }
#endif
  if (uWire > 0) {
    // an edge is drawn by both faces that share it: half its width on each side
    float half_ = 0.5 * uWireWidth;
    vec3 e = smoothstep(baryFw * (half_ - 0.5), baryFw * (half_ + 0.5), vBary);
    float edge = 1.0 - min(min(e.x, e.y), e.z);
    c = mix(uWireFill, uWire == 1 ? vColor : uWireColor, edge);
  }
  oColor = vec4(c, alpha);
}
`;

export const TREE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
// Self-lit bulbs use this attribute for their pivot.
layout(location=1) in vec3 aNormal;
// 0 crown, 1 trunk, 1.5 trellis wire, 2–4 turbine parts, negative for garland and topper bulbs
layout(location=2) in float aPart;
layout(location=3) in vec3 aInstPos;
// x: height, y: the face colour's payload (RGB or material id), exact in a float
layout(location=4) in vec2 aInstSR;
// the face colour's bits 24..31 (glow level, snow, material)
layout(location=5) in float aInstFlags;
// yaw: the mesh's +x turns towards (cos, sin) in x, z
layout(location=6) in float aInstYaw;
layout(location=7) in float aInstWidthLimit;
layout(location=${SLOPE_ASPECT_ATTR}) in float aSlopeAspect;
uniform int uFoliageLayer;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec4 uOffset;
${PLACE_VS}${ORTHO_VS}
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uFogStart;
uniform float uFogEnd;
${FOG_GLSL}uniform int uTwoSided;
flat out mediump vec3 vColor;
out float vLogW;
flat out float vWater;
out vec3 vRay;
// Trees share WORLD_FS and use its neutral values for surface effects.
out vec2 vWinUV;
out vec2 vForkSize;
flat out vec3 vWinEdge;
flat out highp uint vGroundMaterial;
flat out float vWood;
flat out float vSelfLit;
flat out float vElevated;
flat out mediump vec3 vStreetNormal;
flat out vec3 vRef;
flat out float vCloudSun;
out float vDirectSun;
out vec3 vBary;
out vec3 vCrownPos;
flat out float vLeafFace;
${GLOW_VS}${EYE_GLSL}${RIM_GLSL}${SHADOW_RECEIVE_VS}${TREE_THIN_GLSL}${PROP_TRANSFORM_GLSL}
uniform float uAutumnCrown;
uniform float uOutputHeight;
out float vIceThaw;
const uint TOPPER_COLOURS[${CHRISTMAS_TREE.TOPPER_COLOURS.length}] = uint[](${CHRISTMAS_TREE.TOPPER_COLOURS.map((colour) => `${colour}u`).join(', ')});
uint autumnColour(uint packed, float tempC, float z) {
  // Instance yaw is stable through tile rebuilds and all geometry levels.
  float seed = aInstYaw / 6.2831853;
  float yellow = autumnWeight(tempC, z, seed);
  if (yellow <= 0.0) return packed;
  vec3 base = (packed & ${MATERIAL_FLAG}u) != 0u ? ${glslRgb(CANOPY.RGB)} : rgbOf(packed);
  vec3 tint = mix(${glslRgb(FOLIAGE_AUTUMN.OCHRE)}, ${glslRgb(FOLIAGE_AUTUMN.GOLD)}, fract(seed * 5.37));
  uvec3 rgb = uvec3(round(255.0 * mix(base, tint, yellow * uAutumnCrown * mix(0.71, 0.95, seed))));
  return (packed & ~${MATERIAL_FLAG | PAYLOAD_MASK}u) | (rgb.r << 16u) | (rgb.g << 8u) | rgb.b;
}
void main() {
  vIceThaw = 0.0;
  vTreeCoverage = vec2(0.0, 1.0);
  // a far tree thinned out (TREE_THIN): off the screen, before any of the lighting
  vec2 thin = aPart >= ${TURBINE_PART.TOWER}.0 ? vec2(1.0) : treeThin(toWorld(aInstPos), aInstWidthLimit);
  if (thin.x <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  int corner = gl_VertexID % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
  vWinUV = vec2(0.0);
  vForkSize = vec2(0.0);
  vWinEdge = vec3(0.0);
  vGroundMaterial = 0u;
  vWood = 0.0;
  bool bulb = aPart < 0.0;
  vSelfLit = bulb ? 1.0 : 0.0;
  vElevated = 0.0;
  vRef = vec3(0.0);
  vec3 lp = propLocal(aPos, false) * thin.xyx;
  // Anchor the material to the instance, even when the world origin moves.
  vLeafFace = (texturedTree() || uFoliageLayer >= 0) && aPart == 0.0 ? 1.0 : 0.0;
  vCrownPos = texturedTree() ? aSpray : vLeafFace > 0.0 ? toWorldDir(lp * aInstSR.x) + vec3(aInstPos.x, aInstPos.z * 0.37, aInstPos.z) : vec3(0.0);
  // widened more than raised: the normal by the inverse
  vec3 ln = bulb ? vec3(0.0, 1.0, 0.0) : propLocal(aNormal, true) / thin.xyx;
  vec3 wp = toWorld(lp * aInstSR.x + aInstPos);
  vWater = 0.0;
  vCloudSun = 0.0;
  vec3 rel = wp - uCamPos;
  float d = length(rel.xz);
  float height = wp.y;
  vDirectSun = directSunAt(height);
  wp.y -= (d * d) / (2.0 * 6371000.0);
  vRay = wp - uCamPos;
  vec3 n = normalize(toWorldDir(ln));
  vStreetNormal = n;
  // two-sided lighting: a face seen from its back (thin plates such as fins, open meshes) is lit
  // by the normal of the side the eye sees, not the other side's
  if (uTwoSided == 1 && dot(n, toEye(wp)) < 0.0) n = -n;
  if (vineBay() && aPart == 0.0) {
    // Give shoots and distant foliage the same outward light from either side of the row.
    n = normalize(toWorldDir(vec3(-sin(aInstYaw) * aNormal.z, max(0.72, aNormal.y), cos(aInstYaw) * aNormal.z)));
    vStreetNormal = n;
  } else if (texturedTree() && aPart == 0.0) {
    // Light the volume of the crown. A flat spray normal alone lights every
    // needle in a cluster identically and gives away the supporting quad.
    vec3 canopy = normalize(toWorldDir(vec3(lp.x, 0.11, lp.z)));
    n = normalize(canopy * 0.74 + n * 0.26);
    vStreetNormal = n;
  }
  vec4 light = sceneLight(n, height);
  float fog = fogAt(rel, uCamPos.y);
  uint packed = (uint(aInstFlags) << 24u) | uint(aInstSR.y);
  if (aPart == 1.0) packed = (packed & ${GLOW_LEVEL_MASK << GLOW_SHIFT}u) | ${TREE_TRUNK_RAMP}u;
  if (aPart == ${VINE.wirePart}) packed = (packed & ${GLOW_LEVEL_MASK << GLOW_SHIFT}u) | 0x77736Bu;
  if (bulb) {
    uint rgb = uint(-aPart);
    if (aPart == ${CHRISTMAS_TREE.TOPPER_PART}.0) {
      int colour = int(fract(aInstYaw * 1.671) * ${CHRISTMAS_TREE.TOPPER_COLOURS.length}.0);
      rgb = TOPPER_COLOURS[colour];
    }
    packed = ${SELF_LIT_FLAG}u | rgb;
  }
  // the climate at the tree's foot: the whole tree takes snow as the ground under it does, not its
  // crown alone where the snow line runs between the two
  float tempC = climateTemp(toWorld(aInstPos), aSlopeAspect);
  bool snowyCrown = aPart == 0.0 && (packed & ${SNOW_FLAG}u) != 0u && tempC <= ${CLIMATE.SNOW_C.toFixed(1)};
  if (aPart == 0.0 && !snowyCrown && uAutumnCrown > 0.0) packed = autumnColour(packed, tempC, toWorld(aInstPos).z);
  vec4 shade = sceneShade(n, vDirectSun);
  bool shaded = uShadowOn > 0.5 && light.a > shade.a;
  vec3 lit, dim;
  vec3 haze = hazeAt(rel);
  shadeColours(packed, light.a * 11.0, light.rgb, shade.a * 11.0, shade.rgb, shaded, fog, haze, tempC, lit, dim);
  // Snow catches the upper branches while foliage remains visible on the sides.
  if (aPart == 0.0 && !snowyCrown && uVegetationDryness > 0.0) {
    float stress = uVegetationDryness * smoothstep(8.0, 22.0, tempC) * (1.0 - fog);
    vec3 shift = mix(vec3(1.0), vec3(1.27, 0.96, 0.80), stress);
    lit *= shift;
    dim *= shift;
  }
  // A dusting on upward-facing branches deepens to continuous snow at the woodland threshold.
  const float forestSnowC = ${(CLIMATE.SNOW_C - CLIMATE.FOREST_SNOW_DELAY_C).toFixed(1)};
  if (snowyCrown && tempC > forestSnowC) {
    vec3 foliage, shadow;
    shadeColours(packed & ~${SNOW_FLAG}u, light.a * 11.0, light.rgb, shade.a * 11.0, shade.rgb, shaded, fog, haze, tempC, foliage, shadow);
    float dusting = mix(0.14, 0.76, smoothstep(0.18, 0.9, n.y));
    float cover = mix(1.0, dusting, smoothstep(forestSnowC, ${CLIMATE.SNOW_C.toFixed(1)}, tempC));
    lit = mix(foliage, lit, cover);
    dim = mix(shadow, dim, cover);
  }
  vColor = vSelfLit > 0.5 ? lit : min(lit + rimLight(n, wp, fog), 1.0);
  vShade = shaded ? dim : vColor;
  shadowCoord(wp, n);
  gl_Position = uProj * uView * vec4(wp, 1.0);
  if (bulb && gl_Position.w > 0.0) {
    vec3 pivot = toWorld(propLocal(aNormal, false) * thin.xyx * aInstSR.x + aInstPos);
    vec2 delta = pivot.xz - uCamPos.xz;
    pivot.y -= dot(delta, delta) / (2.0 * 6371000.0);
    vec4 clip = uProj * uView * vec4(pivot, 1.0);
    if (clip.w > 0.0) {
      // The octahedron encloses a sphere of 1/sqrt(3) of its radius. Use that diameter
      // so the bulb keeps its pixel coverage even when viewed along a narrow diagonal.
      float diameter = length(aPos - aNormal) * aInstSR.x * abs(uProj[1][1]) * uOutputHeight / (sqrt(3.0) * clip.w);
      float minPx = aPart == ${CHRISTMAS_TREE.TOPPER_PART}.0 ? ${CHRISTMAS_TREE.TOPPER_MIN_PX}.0 : ${CHRISTMAS_TREE.BULB_MIN_PX}.0;
      float magnify = max(1.0, minPx / max(1e-4, diameter));
      // Expand around the projected bulb while retaining scene depth and occlusion.
      vec2 centre = clip.xy * (gl_Position.w / clip.w);
      gl_Position.xy = centre + (gl_Position.xy - centre) * magnify;
    }
  }
  vLogW = logW(gl_Position);
  gl_Position.z = depthZ(gl_Position);
}
`;

const carUints = (list: readonly (readonly [number, number, number])[]) =>
  `uint[${list.length}](${list.map(([r, g, b]) => `${(r << 16) | (g << 8) | b}u`).join(', ')})`;
const carBoxes = (key: 'body' | 'top') =>
  `vec4[${CAR_SHAPES.length}](${CAR_SHAPES.map((s) => `vec4(${s[key].slice(0, 4).map((v) => v.toFixed(2)).join(', ')})`).join(', ')})`;
const carWidths = (key: 'body' | 'top') => `float[${CAR_SHAPES.length}](${CAR_SHAPES.map((s) => s[key][4].toFixed(2)).join(', ')})`;
const rgbUint = ([r, g, b]: readonly [number, number, number]) => `${(r << 16) | (g << 8) | b}u`;

/** Vehicle bodies, distant paint dots and night lights share the same interpolated trajectory. */
export const CAR_VS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
// the unit box of a part (traffic.ts CAR_GEOMETRY), its normal, the part (CAR_PART)
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in float aPart;
// World positions and their fractions of the tick (a car can enter or leave a lane mid-tick).
layout(location=3) in vec4 aStart;
layout(location=4) in vec4 aEnd;
layout(location=5) in vec4 aHeading;
layout(location=6) in vec3 aStartHeading;
layout(location=7) in vec4 aSteering;
layout(location=8) in float aAcceleration;
uniform mat4 uView;
uniform mat4 uProj;
${ORTHO_VS}
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uFogStart;
uniform float uFogEnd;
${FOG_GLSL}uniform float uCarTime;
// Zero for triangles, positive for lamps, negative for a single daytime point.
uniform float uCarPoint;
flat out mediump vec3 vColor;
out float vLogW;
flat out float vWater;
out vec3 vRay;
out vec2 vWinUV;
flat out vec3 vWinEdge;
flat out highp uint vGroundMaterial;
flat out float vSelfLit;
flat out float vElevated;
flat out mediump vec3 vStreetNormal;
flat out float vCloudSun;
out float vDirectSun;
out float vIceThaw;
out vec3 vBary;
${GLOW_VS}${EYE_GLSL}${RIM_GLSL}${SHADOW_RECEIVE_VS}
// Clockwise from the path tangent to the body in the horizontal plane.
vec3 followingAxis(vec3 axis, float angle) {
  float c = cos(angle), s = sin(angle);
  return vec3(axis.x * c + axis.z * s, axis.y, axis.z * c - axis.x * s);
}
const float FRONT_AXLE[3] = float[3](${CAR_SHAPES.map(s => s.axle.toFixed(2)).join(', ')});
const vec4 BODY_BOX[${CAR_SHAPES.length}] = ${carBoxes('body')};
const vec4 TOP_BOX[${CAR_SHAPES.length}] = ${carBoxes('top')};
const float BODY_W[${CAR_SHAPES.length}] = ${carWidths('body')};
const float TOP_W[${CAR_SHAPES.length}] = ${carWidths('top')};
const uint PAINT[${CAR_PAINTS.length}] = ${carUints(CAR_PAINTS)};
const uint CARGO[${CARGO_PAINTS.length}] = ${carUints(CARGO_PAINTS)};
void main() {
  if (uCarTime < aStart.w || uCarTime >= aEnd.w) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 1.0;
    return;
  }
  float t = (uCarTime - aStart.w) / max(1e-6, aEnd.w - aStart.w);
  t += aAcceleration * t * (t - 1.0);
  vec3 at = mix(aStart.xyz, aEnd.xyz, t);
  // Hermite correction to the path of the front axle.
  vec3 chord = aEnd.xyz - aStart.xyz;
  vec3 turn = aHeading.xyz - aStartHeading;
  if (dot(turn, turn) > 1e-6) {
    float span = length(chord);
    at += t * (1.0 - t) * (mix(aStartHeading, -aHeading.xyz, t) * span + (2.0 * t - 1.0) * chord);
  }
  uint appearance = uint(aHeading.w);
  float hType = float(appearance & 255u) / 256.0;
  uint hPaint = (appearance >> 8u) & 255u;
  vWinUV = vec2(0.0);
  vWinEdge = vec3(0.0);
  vGroundMaterial = 0u;
  vElevated = 0.0;
  vCloudSun = 0.0;
  vIceThaw = 0.0;
  vWater = 0.0;
  int corner = gl_VertexID % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
  int type = hType < ${CAR_SHAPES[2].share.toFixed(2)} ? 2 : hType < ${(CAR_SHAPES[2].share + CAR_SHAPES[1].share).toFixed(2)} ? 1 : 0;
  int part = uCarPoint < 0.0 ? 0 : int(aPart + 0.5);
  bool light = part >= ${CAR_PART.HEAD};
  bool head = part == ${CAR_PART.HEAD} || part == ${CAR_PART.HEAD_POINT};
  bool top = part == ${CAR_PART.TOP} || (head && type != 0);
  vec4 box = top ? TOP_BOX[type] : BODY_BOX[type];
  float width = top ? TOP_W[type] : BODY_W[type];
  // x forward, y up, z to the right
  vec3 lp = light
    ? vec3(box.x + aPos.x * (box.z + 0.06), box.y - 0.5 * box.w + 0.42 + aPos.y * 0.22, aPos.z * width)
    : vec3(box.x + aPos.x * box.z, box.y + aPos.y * box.w, aPos.z * width);
  // Interpolate tangents across the tick, including the two halves of a junction crossing.
  vec3 along = mix(aStartHeading, aHeading.xyz, t);
  vec3 fwd = normalize(dot(along.xz, along.xz) > 1e-12 ? along : vec3(1.0, 0.0, 0.0));
  vec2 angles = mix(aSteering.xy, aSteering.zw, t);
  if (angles.x != 0.0) fwd = followingAxis(fwd, angles.x);
  lp.x -= FRONT_AXLE[type];
  if (type == 2 && !top && uCarPoint >= 0.0) {
    // The trailer and its rear lamps rotate together around the moving kingpin.
    const float base = ${CAR_SHAPES[2].base.toFixed(2)};
    at -= fwd * base;
    lp.x += base;
    if (angles.y != 0.0) fwd = followingAxis(fwd, angles.y);
  }
  vec3 right = normalize(vec3(-fwd.z, 0.0, fwd.x));
  vec3 up = cross(right, fwd);
  vec3 wp = uCarPoint < 0.0 ? at + vec3(0.0, 1.0, 0.0) : at + fwd * lp.x + up * lp.y + right * lp.z;
  vec3 rel = wp - uCamPos;
  float dist = length(rel.xz);
  float drop = (dist * dist) / (2.0 * 6371000.0);
  vDirectSun = directSunAt(wp.y);
  wp.y -= drop;
  vRay = wp - uCamPos;
  vec3 nrm = uCarPoint < 0.0 ? up : fwd * aNormal.x + up * aNormal.y + right * aNormal.z;
  vStreetNormal = nrm;
  vec4 lit = sceneLight(nrm, wp.y + drop);
  float fog = fogAt(rel, uCamPos.y);
  uint packed;
  if (light) {
    packed = ${SELF_LIT_FLAG}u | (head ? ${rgbUint(HEAD_LIGHT)} : ${rgbUint(TAIL_LIGHT)});
  } else {
    uint paint = type == 0 ? PAINT[hPaint % ${CAR_PAINTS.length}u] : CARGO[hPaint % ${CARGO_PAINTS.length}u];
    if (part == ${CAR_PART.TOP}) paint = type == 0 ? ${rgbUint(CAR_GLASS)} : type == 2 ? PAINT[(hPaint >> 3u) % ${CAR_PAINTS.length}u] : paint;
    packed = paint | ((appearance >> 16u) << ${GLOW_SHIFT}u);
  }
  float tempC = climateTemp(vec3(wp.x, wp.y + drop, wp.z));
  vColor = shadeColour(packed, lit.a * 11.0, fog, lit.rgb, hazeAt(rel), tempC);
  vSelfLit = light && uGlow == 1 ? 1.0 : 0.0;
  if (light) {
    vShade = vColor;
  } else {
    vColor = min(vColor + rimLight(nrm, wp, fog), 1.0);
    vec4 shade = sceneShade(nrm, vDirectSun);
    vShade = uShadowOn > 0.5 && lit.a > shade.a ? shadeColour(packed, shade.a * 11.0, fog, shade.rgb, hazeAt(rel), tempC) : vColor;
  }
  shadowCoord(wp, nrm);
  gl_Position = uProj * uView * vec4(wp, 1.0);
  vLogW = logW(gl_Position);
  gl_Position.z = depthZ(gl_Position);
  gl_PointSize = abs(uCarPoint);
}
`;

/** Static-baked AI aircraft transformed on the GPU via uRot and uPos; pairs with WORLD_FS bare. */
export const AIRCRAFT_VS = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in uint aRamp;
uniform mat4 uView;
uniform mat4 uProj;
${ORTHO_VS}
uniform vec3 uPos;
uniform mat3 uRot;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uFogStart;
uniform float uFogEnd;
${FOG_GLSL}uniform int uTwoSided;
flat out mediump vec3 vColor;
out float vLogW;
flat out float vWater;
out vec3 vRay;
out vec2 vWinUV;
flat out vec3 vWinEdge;
flat out highp uint vGroundMaterial;
flat out float vSelfLit;
flat out float vElevated;
flat out mediump vec3 vStreetNormal;
flat out float vCloudSun;
out float vDirectSun;
out float vIceThaw;
out vec3 vBary;
${GLOW_VS}${EYE_GLSL}${RIM_GLSL}${SHADOW_RECEIVE_VS}
void main() {
  vWinUV = vec2(0.0);
  vWinEdge = vec3(0.0);
  vGroundMaterial = 0u;
  vSelfLit = 0.0;
  vElevated = 0.0;
  vCloudSun = 0.0;
  vIceThaw = 0.0;
  vWater = 0.0;
  int corner = gl_VertexID % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
  vec3 wp = uRot * aPos + uPos;
  vec3 rel = wp - uCamPos;
  float dist = length(rel.xz);
  float drop = (dist * dist) / (2.0 * 6371000.0);
  vDirectSun = directSunAt(wp.y);
  wp.y -= drop;
  vRay = wp - uCamPos;
  vec3 n = normalize(uRot * aNormal);
  if (uTwoSided == 1 && dot(n, toEye(wp)) < 0.0) n = -n;
  vStreetNormal = n;
  vec4 lit = sceneLight(n, wp.y + drop);
  float fog = fogAt(rel, uCamPos.y);
  float tempC = climateTemp(vec3(wp.x, wp.y + drop, wp.z));
  vec4 shade = sceneShade(n, vDirectSun);
  bool shaded = uShadowOn > 0.5 && lit.a > shade.a;
  vec3 cLit, cDim;
  shadeColours(aRamp, lit.a * 11.0, lit.rgb, shade.a * 11.0, shade.rgb, shaded, fog, hazeAt(rel), tempC, cLit, cDim);
  vColor = min(cLit + rimLight(n, wp, fog), 1.0);
  vShade = shaded ? cDim : vColor;
  shadowCoord(wp, n);
  gl_Position = uProj * uView * vec4(wp, 1.0);
  vLogW = logW(gl_Position);
  gl_Position.z = depthZ(gl_Position);
}
`;

export const POINTS_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in float aIndex;
layout(location=2) in vec4 aFixture;
// Airport points use -1, ordinary lights use 0, and airport fixtures use 1.
uniform mediump int uAirfieldLod;
uniform mediump int uOn;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec4 uOffset;
${PLACE_VS}${ORTHO_VS}
uniform vec3 uCamPos;
uniform float uPointSize;
// Aircraft mode 1: surface colour as -(RGB + 1) or strobe as RGB, with body thickness and depth bias in aFixture.xy.
// Mode 2: attached lamp RGB, and aFixture supplies the airframe centre and distance fade.
uniform int uAircraftPoint;
/**
 * Pull toward the eye along the view ray, metres: x + y × distance. The point stays where it is on
 * screen; only its depth comes nearer, so terrain a little above it (the far OSM ring's heights are
 * from the DEM, the coarse terrain under it is a simplified TIN) no longer hides it.
 */
uniform vec2 uPull;
// brightness of the fixed light colours × SDR white (> 1 on an XDR canvas, renderer.ts HDR_EMISSION)
uniform float uEmit;
// the share of windows lit now (renderer.litShare): far building window dots go dark with it
uniform float uLitShare;
// how far the windows are on round dusk and dawn (renderer.litFade): the all-night ones' dots too
uniform float uLitFade;
// far window dots: the framebuffer height (pixels) and the width of a dot's facade cell (metres)
uniform float uFbH;
uniform float uCell;
// Weather fog for the point lights, matching the near panes and lamp lenses.
uniform float uFogStart;
uniform float uFogEnd;
uniform bool uRoofLights;
// far street lamps (palette.ts FAR_LAMP_FREE_PATH_M): the free path among the buildings that are not
// drawn there, metres; 0: every lamp is drawn (near: the buildings' bodies hide what they hide)
uniform float uLampFree;
uniform float uLampRange;
${FOG_GLSL}flat out mediump vec3 vColor;
flat out float vAircraftOpacity;
out float vLogW;
out float vIceThaw;
${HAZE_VS}${WINDOW_LIGHT_GLSL}${EYE_GLSL}
// a point's own hash, the same from frame to frame
uint pointHash(vec3 p) {
  uvec3 q = uvec3(ivec3(floor(p * 4.0)) + 1048576);
  uint hx = q.x * 0x8da6b343u ^ q.y * 0xd8163841u ^ q.z * 0xcb1ab31fu;
  hx ^= hx >> 16u; hx *= 0x7feb352du; hx ^= hx >> 15u; hx *= 0x846ca68bu; hx ^= hx >> 16u;
  return hx;
}
// the run of a point's view ray through the canopy of buildings round it, metres (FAR_WINDOWS.CANOPY_M); d: its distance in plan
float canopyRun(vec3 wp, float d) {
  vec3 te = toEye(wp);
  float slope = uOrthoFar > 0.0 ? max(te.y, 0.0) / max(length(te.xz), 1e-4) : max(uCamPos.y - wp.y, 1.0) / max(d, 1.0);
  return min(uOrthoFar > 0.0 ? 1e9 : d, ${FAR_WINDOWS.CANOPY_M.toFixed(1)} / max(slope, 1e-4));
}
void main() {
  vec3 wp = toWorld(aPos);
  vAircraftOpacity = 0.0;
  vIceThaw = aIndex == ${ICE_ROAD_LINE_INDEX}.0 ? iceThaw(climateTemp(wp)) : 0.0;
  vec3 rel = wp - uCamPos;
  float d = length(rel.xz);
  wp.y -= (d * d) / (2.0 * 6371000.0);
  if (uAirfieldLod != 0) {
    vec3 lens = wp - uCamPos;
    bool nearLight = dot(lens, lens) <= ${(AIRFIELD_LIGHT_DETAIL_M ** 2).toFixed(1)};
    if (nearLight != (uAirfieldLod > 0)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    if (uAirfieldLod > 0) {
      vec3 local = aFixture.xyz;
      if (aIndex == ${AIRFIELD_LIGHT_CENTER}.0 || aIndex == ${AIRFIELD_LIGHT_THRESHOLD}.0 || aIndex == ${AIRFIELD_LIGHT_TAXI_INSET}) {
        local.y *= ${AIRFIELD_LIGHT_INSET_SCALE};
      }
      wp += toWorldDir(local);
    }
  }
  float depthBias = uAircraftPoint == 1 ? aFixture.y : 0.0;
  if (uPull.x + uPull.y > 0.0 || depthBias > 0.0) {
    vec3 ray = wp - uCamPos;
    float len = length(ray);
    float pull = uPull.x + uPull.y * len - depthBias;
    wp = uOrthoFar > 0.0
      ? wp + normalize(toEye(wp)) * pull
      : uCamPos + ray * max(0.0, 1.0 - pull / max(len, 1.0));
  }
  gl_Position = uProj * uView * vec4(wp, 1.0);
  vLogW = logW(gl_Position);
  gl_Position.z = depthZ(gl_Position);
  gl_PointSize = uPointSize;
  // Use the same haze as the surrounding scene.
  float fog = fogAt(rel, uCamPos.y);
  if (uAircraftPoint != 0) {
    float pxPerM = 0.5 * uFbH * uProj[1][1] / max(gl_Position.w, 1e-3);
    if (uAircraftPoint == 1) {
      float bodyPx = aFixture.x * pxPerM;
      vAircraftOpacity = 1.0 - smoothstep(0.5, 1.0, bodyPx / uPointSize);
    } else {
      vec3 centre = toWorld(aFixture.xyz);
      vec2 relCentre = centre.xz - uCamPos.xz;
      centre.y -= dot(relCentre, relCentre) / ${(2 * EARTH_R).toFixed(1)};
      vec4 centreClip = uProj * uView * vec4(centre, 1.0);
      vec2 offset = gl_Position.xy / max(gl_Position.w, 1e-3) - centreClip.xy / max(centreClip.w, 1e-3);
      vec2 pixels = offset * 0.5 * uFbH * vec2(uProj[1][1] / uProj[0][0], 1.0);
      float separated = smoothstep(1.75, 3.0, length(pixels) / uPointSize);
      // A close lamp can resolve on its own even when it lies directly over the centre.
      float lensPx = 0.36 * pxPerM;
      float lensVisible = smoothstep(1.0, 2.0, lensPx / uPointSize);
      vAircraftOpacity = max(separated, lensVisible) * smoothstep(0.0, 1.0, aFixture.w);
      gl_PointSize = max(uPointSize, lensPx);
    }
    if (vAircraftOpacity == 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    if (aIndex >= 0.0) {
      vColor = emitLight(mix(rgbOf(uint(aIndex)), uHaze, 0.5 * fog), uEmit);
    } else {
      // Shade the distant airframe as a face pointing toward the viewer.
      vec4 light = sceneLight(normalize(toEye(wp)), uCamPos.y + rel.y);
      vec3 colour = imageryShade(rgbOf(uint(-aIndex - 1.0)), light.a * 11.0, 0u);
      vColor = min(hazeMix(colour, hazeAt(rel), fog) * mix(light.rgb, vec3(1.0), fog), 1.0);
    }
    return;
  }
  // >= 0: a LUT index; < 0: -(RGB + 1), shaded like a lit face by daylight (palette.ts pointValue);
  // from STREET_LAMP.BASE a street lamp's colour temperature (palette.ts streetLampRgb)
  bool lamp = aIndex >= ${STREET_LAMP.BASE.toFixed(1)};
  vColor = lamp ? kelvinRgb(mix(${WINDOW_LIGHT.KELVIN_MIN.toFixed(1)}, ${WINDOW_LIGHT.KELVIN_MAX.toFixed(1)}, mod(aIndex - ${STREET_LAMP.BASE.toFixed(1)}, ${STREET_LAMP.LEVELS}.0) / ${(STREET_LAMP.LEVELS - 1).toFixed(1)}))
    : aIndex >= 0.0 ? lutColor(uint(aIndex)) : imageryShade(rgbOf(uint(-aIndex - 1.0)), ${POINT_STEP}.0, 0u);
  // light sources (windows, street lamps, beacons, runway lights) shine above white on XDR, and
  // through half the haze, as self-lit faces do (shadeColour)
  bool emits = lamp, shines = lamp;
  if (aIndex >= 0.0 && !lamp) {
    uint li = uint(aIndex);
    emits = (li >= ${LIGHT.TAXI_BLUE}u && li <= ${LIGHT.WINDOW_FIXED}u) || li == ${LIGHT.STREET}u || (li >= ${LIGHT.SEA_WHITE}u && li <= ${LIGHT.SEA_ORANGE}u);
    // the runway's edge, centre and threshold lights are steps of the emissive and HUD ramps
    uint ramp = li / 16u;
    shines = emits || ramp == ${MAT.EMISSIVE}u || ramp == ${MAT.HUD_GREEN}u || ramp == ${MAT.HUD_AMBER}u;
  }
  if (uAirfieldLod > 0 && (aFixture.w < 0.0 || uOn == 0)) {
    bool housing = aFixture.w < 0.0;
    vec3 surface = housing ? vec3(0.28, 0.29, 0.30) : mix(vec3(0.16), vColor, 0.52);
    vColor = hazeMix(imageryShade(surface, abs(aFixture.w) * 10.0, 0u), uHaze, fog);
  } else if (uRoofLights && aIndex == ${LIGHT.RED}.0) {
    vColor = windowGlow(vColor, uEmit, eyeDist(rel), fog);
  } else {
    vColor = shines ? mix(vColor, uHaze, 0.5 * fog) : hazeMix(vColor, uHaze, fog);
    if (emits) vColor = emitLight(vColor, uEmit);
    if (uAirfieldLod > 0) vColor *= aFixture.w;
  }
  float pxPerM = uProj[1][1] * 0.5 * uFbH / max(gl_Position.w, 1e-3);
  if (lamp) {
    // Shrink and dim before the far ring. Below one pixel, thin the dots by their remaining area.
    float area = uLampRange > 0.0 ? 1.0 - smoothstep(${STREET_LAMP.FADE_START_SHARE.toFixed(2)} * uLampRange, uLampRange, eyeDist(rel)) : 1.0;
    float fade = sqrt(area);
    float lampPx = uPointSize * fade;
    float seen = uLampFree > 0.0 ? 1.0 / (1.0 + canopyRun(wp, d) / uLampFree) : 1.0;
    float hash = float(pointHash(aPos) & 0xffffu) / 65536.0;
    bool useLens = uLampFree <= 0.0 && ${LAMP_SHAPE.LENS_LEN.toFixed(2)} * pxPerM > uPointSize;
    if (useLens || hash >= seen * min(1.0, lampPx * lampPx)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0;
    } else {
      gl_PointSize = max(1.0, lampPx);
      vColor = mix(uHaze, vColor, fade);
    }
  }
  // Sample the facade with pane-sized dots. Account for each cell's area in the lit probability
  // so changing the grid size does not change the size or expected coverage of the visible lights.
  if (aIndex == ${LIGHT.WINDOW_YELLOW}.0 || aIndex == ${LIGHT.WINDOW_WHITE}.0 || aIndex == ${LIGHT.WINDOW_FIXED}.0) {
    bool allNight = aIndex == ${LIGHT.WINDOW_WHITE}.0;
    uint hx = pointHash(aPos);
    float hLit = float(hx & 0xffffu) / 65536.0;
    float hCol = float(((hx * 0x9e3779b9u) >> 8u) & 0xffffu) / 65536.0;
    float share = allNight ? ${WINDOWS.ALL_NIGHT_SHARE.toFixed(2)} * uLitFade : uLitShare;
    float panePx = clamp(${FAR_WINDOWS.PANE_M.toFixed(1)} * pxPerM, 1.0, ${FAR_WINDOWS.MAX_PX.toFixed(1)});
    float cellToPane = uCell * pxPerM / panePx;
    // the buildings likely in front of it along the view ray (FAR_WINDOWS.CANOPY_M, FREE_PATH_M)
    float seen = 1.0 / (1.0 + canopyRun(wp, d) / ${FAR_WINDOWS.FREE_PATH_M.toFixed(1)});
    if (hLit >= ${FAR_WINDOW_LIT_FACTOR.toFixed(3)} * share * seen * cellToPane * cellToPane) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0;
    } else gl_PointSize = panePx;
    if (aIndex == ${LIGHT.WINDOW_YELLOW}.0) {
      vec3 lc = windowLightColour(hCol, ${WINDOW_LIGHT.KELVIN_MIN.toFixed(1)});
      vColor = windowGlow(lc, uEmit, eyeDist(rel), fog);
    } else {
      vColor = fixedWindowGlow(fixedWindowIntensity(hx), uEmit, eyeDist(rel), fog);
    }
  }
}
`;

export const POINTS_FS = `#version 300 es
precision highp float;
flat in mediump vec3 vColor;
flat in float vAircraftOpacity;
in float vIceThaw;
uniform mediump int uOn;
uniform mediump int uAirfieldLod;
/** 1: round points; 0: GL lines (gl_PointCoord is undefined for lines) */
uniform int uRound;
out vec4 oColor;
${LOG_DEPTH_FS}
void main() {
  if ((uOn == 0 && uAirfieldLod <= 0) || vIceThaw > 0.0) discard;
  writeLogDepth();
  if (uRound == 1) {
    vec2 c = gl_PointCoord - 0.5;
    if (dot(c, c) > 0.25) discard;
  }
  oColor = vec4(vColor, vAircraftOpacity); // Aircraft point passes use alpha for coverage.
}
`;

/** Instanced oriented boxes and the two limiting views of a distant box. */
export const BUILDING_SILHOUETTE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aSpan; // centre x, bottom, centre z, top
layout(location=1) in vec4 aFootprint; // long axis xz and two half-extents
layout(location=2) in vec4 aRoofAndColours; // roof base, facade colour, roof colour, facade code
layout(location=3) in vec2 aWindowRange; // base and height of window rows
uniform mat4 uView;
uniform mat4 uProj;
uniform vec4 uOffset;
uniform vec3 uCamPos;
uniform vec2 uPull;
uniform float uFogStart;
uniform float uFogEnd;
${PLACE_VS}${ORTHO_VS}${FOG_GLSL}${HAZE_VS}${EYE_GLSL}
#ifdef BUILDING_CASTER
${SHADOW_CLIP_GLSL}
const int uBuildingLod = ${BUILDING_LOD.BOX};
#else
${SHADOW_RECEIVE_VS}
uniform int uBuildingLod;
flat out mediump vec3 vColor;
flat out vec3 vEdge;
flat out vec4 vWhiteFog;
flat out float vOutline;
out vec2 vFacade;
out float vLogW;

vec3 buildingColour(float value, vec4 light, vec3 haze, float fog) {
  float s = light.a * 11.0;
  vec3 colour = value >= 0.0 ? litRamp(uint(value) / 16u * 16u, s) : imageryShade(rgbOf(uint(-value - 1.0)), s, 0u);
  return min(hazeMix(colour, haze, fog) * mix(light.rgb, vec3(1.0), fog), 1.0);
}
#endif

void main() {
  vec3 centre = toWorld(vec3(aSpan.x, 0.5 * (aSpan.y + aSpan.w), aSpan.z));
  vec3 rel = centre - uCamPos;
  float drop = dot(rel.xz, rel.xz) / ${(2 * EARTH_R).toFixed(1)};
  centre.y -= drop;
  vec2 axis = toWorldDir(vec3(aFootprint.x, 0.0, aFootprint.y)).xz;
  vec2 across = vec2(-axis.y, axis.x);
#ifdef BUILDING_CASTER
  // Reuse the roof and the two walls facing the sun, including the gable.
  vec3 eye = uSun;
#else
  vec3 eye = toEye(centre);
#endif
  int i = gl_VertexID;
  vec2 corner;
  vec3 normal;
  float height, along = 0.0, width = 0.0;
  float rise = clamp(aSpan.w - aRoofAndColours.x, 0.0, aSpan.w - aSpan.y);
  bool canopy = aRoofAndColours.x <= aSpan.y;
  if (canopy) rise = 0.0;
  float eaves = aSpan.w - rise;
  bool roof;
  if (uBuildingLod == ${BUILDING_LOD.BOX}) {
    // See BUILDING_BOX_INDEX. U runs along the ridge and V down the near slope.
    // Each face takes its normal and facade dimensions from the last index.
    vec2 u = dot(eye.xz, axis) < 0.0 ? -axis : axis;
    vec2 v = dot(eye.xz, across) < 0.0 ? -across : across;
    bool left = i <= 1;
    bool right = i == 4 || i == 5;
    bool ridge = i >= 7;
    float x = left || i == 6 || i == 8 ? -aFootprint.z : aFootprint.z;
    float z = right || i == 6 ? -aFootprint.w : ridge ? 0.0 : aFootprint.w;
    corner = u * x + v * z;
    height = ridge || canopy ? aSpan.w : (i == 0 || i == 2 || i == 4) ? aSpan.y : eaves;
    along = left ? -2.0 * aFootprint.z : right ? 2.0 * aFootprint.w : 0.0;
    roof = i == 1 || i == 6 || canopy;
    vec2 n = i == 2 ? v : u;
    normal = vec3(n.x, 0.0, n.y);
    if (roof) {
      vec2 slope = v * (i == 6 ? -rise : rise);
      normal = normalize(vec3(slope.x, max(aFootprint.w, 0.01), slope.y));
    } else if (i != 5) {
      width = 2.0 * (i == 2 ? aFootprint.z : aFootprint.w);
    }
  } else {
    float x = (i & 1) == 0 ? -1.0 : 1.0;
    roof = uBuildingLod == ${BUILDING_LOD.ROOF};
    if (roof) {
      // One horizontal strip, with the light of each slope on its half.
      float y = float(i / 2) - 1.0;
      corner = axis * (x * aFootprint.z) + across * (y * aFootprint.w);
      height = aSpan.w;
      vec2 slope = across * (i < 4 ? -rise : rise);
      normal = normalize(vec3(slope.x, max(aFootprint.w, 0.01), slope.y));
    } else {
      vec2 right = length(eye.xz) > 0.001 ? normalize(vec2(eye.z, -eye.x)) : axis;
      vec2 projected = vec2(dot(right, axis), dot(right, across)) * aFootprint.zw;
      float halfWidth = abs(projected.x) + abs(projected.y);
      width = 2.0 * halfWidth;
      along = (x + 1.0) * halfWidth;
      corner = right * (x * halfWidth);
      height = i < 2 ? aSpan.y : aSpan.w;
      // Weight the two wall normals by their projected widths. A long
      // facade keeps its orientation as the camera turns past it.
      vec2 n = across * projected.x - axis * projected.y;
      normal = normalize(vec3(n.x, 0.0, n.y));
    }
  }
  vec3 wp = vec3(centre.x + corner.x, height + uOffset.y - drop, centre.z + corner.y);
#ifdef BUILDING_CASTER
  gl_Position = shadowClip(wp);
#else
  shadowCoord(wp, normal);
  // The far ring's DEM can lie below the simplified terrain. Apply its existing depth pull.
  if (uPull.x + uPull.y > 0.0) {
    vec3 ray = wp - uCamPos;
    float len = length(ray);
    wp = uOrthoFar > 0.0
      ? wp + normalize(toEye(wp)) * (uPull.x + uPull.y * len)
      : uCamPos + ray * max(0.0, 1.0 - (uPull.x + uPull.y * len) / max(len, 1.0));
  }
  float fog = fogAt(rel, uCamPos.y);
  vec3 haze = hazeAt(rel);
  float faceHeight = (roof ? aSpan.w : 0.5 * (aSpan.y + aSpan.w)) + uOffset.y;
  vOutline = directSunAt(faceHeight);
  haze = landHaze(haze, vOutline, 1.0);
  vec4 shade = sceneShade(normal, vOutline);
  vec4 light = sunlitSurface(sceneLight(normal, faceHeight), shade, 1.0);
  float s = light.a * 11.0;
  float value = roof ? aRoofAndColours.z : aRoofAndColours.y;
  if (roof && rise == 0.0 && climateTemp(vec3(centre.x, aSpan.y + uOffset.y, centre.z)) <= ${CLIMATE.SNOW_C.toFixed(1)}) value = ${MAT.SNOW * 16}.0;
  vec3 tint = mix(light.rgb, vec3(1.0), fog);
  vColor = buildingColour(value, light, haze, fog);
  vWhiteFog = vec4(min(hazeMix(imageryShade(vec3(0.94), s, 0u), haze, fog) * tint, 1.0), fog);
  vShade = uShadowOn > 0.5 && light.a > shade.a ? buildingColour(value, shade, haze, fog) : vColor;
  vEdge = vec3(width, aWindowRange.y, aRoofAndColours.w);
  vFacade = vec2(along, height - aWindowRange.x);
  gl_Position = uProj * uView * vec4(wp, 1.0);
  vLogW = logW(gl_Position);
  gl_Position.z = depthZ(gl_Position);
#endif
}
`;

export const BUILDING_SILHOUETTE_FS = `#version 300 es
precision highp int;
precision highp float;
flat in mediump vec3 vColor;
flat in vec3 vEdge;
flat in vec4 vWhiteFog;
flat in float vOutline;
in vec2 vFacade;
const float uOutlined = 1.0;
${DRY_OUTLINE_GLSL}
${SHADOW_RECEIVE_FS}${FACADE_PANES}
out vec4 oColor;
${LOG_DEPTH_FS}
void main() {
  writeLogDepth();
  float visibility = sunLit();
  vec3 wall = sunShaded(visibility);
  vec3 white = visibility < 1.0 ? vWhiteFog.rgb * wall / max(vColor, vec3(0.001)) : vWhiteFog.rgb;
  vec3 colour = facadePanes(wall, white, vFacade, vEdge, vWhiteFog.a);
  oColor = vec4(colour, outlineAlpha(directVisibility(visibility) * vOutline));
}
`;

/** Antialiased cables from instanced endpoint pairs, with the same air as world meshes. */
export const WIRES_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aStart;
layout(location=1) in vec4 aEnd;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec4 uOffset;
${PLACE_VS}${ORTHO_VS}
uniform vec3 uCamPos;
uniform vec2 uViewport;
uniform float uPixelScale;
uniform float uRange;
uniform float uFogStart;
uniform float uFogEnd;
${FOG_GLSL}${GLOW_VS}
out vec3 vColour;
out vec3 vRelative;
out float vAcrossTimesW;
out float vFade;
flat out int vWall;
out float vLogW;
void main() {
  vec3 a = toWorld(aStart.xyz), b = toWorld(aEnd.xyz);
  vec3 ra = a - uCamPos, rb = b - uCamPos;
  a.y -= dot(ra.xz, ra.xz) / ${(2 * EARTH_R).toFixed(1)};
  b.y -= dot(rb.xz, rb.xz) / ${(2 * EARTH_R).toFixed(1)};
  vec4 p = uProj * uView * vec4(a, 1.0);
  vec4 q = uProj * uView * vec4(b, 1.0);
  if (uOrthoFar <= 0.0) {
    // Clip the centreline before dividing by w, including spans that cross behind the eye.
    const float nearClip = ${REVERSED_NEAR.toFixed(2)};
    if (max(p.w, q.w) <= nearClip) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    if (p.w < nearClip) {
      float t = (nearClip - p.w) / (q.w - p.w);
      p = mix(p, q, t);
      ra = mix(ra, rb, t);
    } else if (q.w < nearClip) {
      float t = (nearClip - q.w) / (p.w - q.w);
      q = mix(q, p, t);
      rb = mix(rb, ra, t);
    }
  }
  vec2 d = (q.xy / q.w - p.xy / p.w) * uViewport;
  vec2 tangent = d / max(length(d), 1e-4);
  vec2 n = vec2(-tangent.y, tangent.x);
  bool end = (gl_VertexID & 2) != 0;
  vec3 rel = end ? rb : ra;
  vRelative = rel;
  vFade = 1.0 - smoothstep(0.72 * uRange, uRange, length(rel));
  float value = end ? aEnd.w : aStart.w;
  vec3 c = value >= 0.0 ? lutColor(uint(value)) : imageryShade(rgbOf(uint(-value - 1.0)), ${POINT_STEP}.0, 0u);
  vColour = hazeMix(c, hazeAt(rel), fogAt(rel, uCamPos.y));
  // The shared buffer uses packed RGB for wall edges and palette entries for cables.
  vWall = aStart.w < 0.0 ? 1 : 0;
  float maxRadius = vWall == 1 ? 0.5 : uPixelScale;
  float side = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
  float across = side * (maxRadius + 0.5);
  gl_Position = end ? q : p;
  vAcrossTimesW = across * gl_Position.w;
  // A small overlap closes the joints between separately projected segments.
  vec2 shift = n * across + tangent * (end ? 0.25 : -0.25);
  gl_Position.xy += (2.0 * shift) / uViewport * gl_Position.w;
  vLogW = logW(gl_Position);
  gl_Position.z = depthZ(gl_Position);
}
`;

export const WIRES_FS = `#version 300 es
precision highp float;
in vec3 vColour;
in vec3 vRelative;
in float vAcrossTimesW;
in float vFade;
flat in int vWall;
uniform float uPixelScale;
out vec4 oColor;
${LOG_DEPTH_FS}
void main() {
  // Cables taper from 2 CSS px at 16 m to 0.25 CSS px at 128 m.
  float radius = vWall == 1 ? 0.5 : uPixelScale * clamp(16.0 / max(length(vRelative), 1.0), 0.125, 1.0);
  // Undo perspective interpolation across the stroke, then integrate its overlap with one pixel.
  float across = vAcrossTimesW * gl_FragCoord.w;
  float coverage = max(0.0, min(across + 0.5, radius) - max(across - 0.5, -radius)) * vFade;
  if (coverage <= 0.0) discard;
  writeLogDepth();
  oColor = vec4(vColour, coverage);
}
`;

const LIGHTHOUSE_BEAM_LENGTH_M = 85;
const LIGHTHOUSE_BEAM_HALF_WIDTH_M = 4;
export const LIGHTHOUSE_BEAM_RADIUS_M = Math.hypot(LIGHTHOUSE_BEAM_LENGTH_M, LIGHTHOUSE_BEAM_HALF_WIDTH_M);
export const LIGHTHOUSE_HALO_RADIUS_M = 0.85;

/** A soft shaft and a lens halo, both depth-tested against the lantern and scenery. */
export const LIGHTHOUSE_BEAM_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aLens;
layout(location=1) in vec2 aDirection;
layout(location=2) in vec2 aColourFade;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec4 uOffset;
uniform vec3 uCamPos;
uniform float uEmit;
${PLACE_VS}${ORTHO_VS}${COLOUR_GLSL}
out vec2 vUv;
out float vLogW;
flat out vec3 vColour;
flat out int vHalo;
const vec2 corners[6] = vec2[6](
  vec2(-1.0, 0.0), vec2(1.0, 0.0), vec2(-1.0, 1.0),
  vec2(-1.0, 1.0), vec2(1.0, 0.0), vec2(1.0, 1.0)
);
void main() {
  vec3 lens = toWorld(aLens);
  vec3 direction = toWorldDir(vec3(aDirection.x, 0.0, aDirection.y));
  vUv = corners[gl_VertexID % 6];
  vHalo = gl_VertexID / 6;
  vec3 wp;
  float strength;
  if (vHalo == 1) {
    vec3 right = vec3(uView[0].x, uView[1].x, uView[2].x);
    vec3 up = vec3(uView[0].y, uView[1].y, uView[2].y);
    wp = lens + ${LIGHTHOUSE_HALO_RADIUS_M.toFixed(2)} * (right * vUv.x + up * (vUv.y * 2.0 - 1.0));
    vec2 toEye = uCamPos.xz - lens.xz;
    float facing = dot(direction.xz, toEye) / max(length(toEye), 1e-3);
    strength = mix(0.45, 0.95, smoothstep(0.0, 1.0, facing));
  } else {
    vec3 across = cross(direction, uCamPos - lens);
    vec3 side = length(across) > 1e-3 ? normalize(across) : vec3(0.0, 1.0, 0.0);
    wp = lens + direction * (${LIGHTHOUSE_BEAM_LENGTH_M.toFixed(1)} * vUv.y) + side * (vUv.x * mix(0.5, ${LIGHTHOUSE_BEAM_HALF_WIDTH_M.toFixed(1)}, vUv.y));
    strength = 0.27;
  }
  vColour = emitLight(lutColor(uint(aColourFade.x)), uEmit) * (aColourFade.y * strength);
  vec2 delta = wp.xz - uCamPos.xz;
  wp.y -= dot(delta, delta) / (2.0 * ${EARTH_R.toFixed(1)});
  gl_Position = uProj * uView * vec4(wp, 1.0);
  vLogW = logW(gl_Position);
  gl_Position.z = depthZ(gl_Position);
}
`;

export const LIGHTHOUSE_BEAM_FS = `#version 300 es
precision highp float;
in vec2 vUv;
flat in vec3 vColour;
flat in int vHalo;
out vec4 oColor;
${LOG_DEPTH_FS}
void main() {
  float glow;
  if (vHalo == 1) {
    vec2 p = vec2(vUv.x, vUv.y * 2.0 - 1.0);
    float r = length(p);
    glow = 0.65 * (1.0 - smoothstep(0.0, 0.45, r)) + 0.35 * (1.0 - smoothstep(0.0, 1.0, r));
  } else {
    glow = (1.0 - smoothstep(0.0, 1.0, abs(vUv.x))) * (1.0 - smoothstep(0.06, 1.0, vUv.y));
  }
  writeLogDepth();
  oColor = vec4(vColour * glow, 0.0);
}
`;

/**
 * Rain and snow (Q48, precipitation.ts): one instanced quad a particle. A particle is a fixed
 * random point of a cube of side uBox round the camera, moved by uOffset and wrapped into the
 * cube, so the same few thousand fall for ever. On screen it runs from where it is to where it was
 * uStreak ago (its motion against the camera over the exposure), uWidth pixels wide and at least
 * as long: a square flake when slow, a streak when fast. Opaque, depth-tested, no depth write.
 */
export const PRECIP_VS = `#version 300 es
precision highp float;
/** x: across the streak, -0.5..0.5; y: 0 the head, 1 the tail */
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aSeed;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec3 uCamPos;
uniform vec3 uOffset;
uniform vec3 uStreak;
uniform float uBox;
/** xy: the target's size in pixels, z: the width of a particle in pixels */
uniform vec3 uScreen;
${ORTHO_VS}
out float vLogW;
void main() {
  vec3 rel = mod(aSeed * uBox + uOffset, uBox) - 0.5 * uBox;
  vec4 head = uProj * uView * vec4(uCamPos + rel, 1.0);
  vec4 tail = uProj * uView * vec4(uCamPos + rel - uStreak, 1.0);
  if (head.w < 0.3 || tail.w < 0.3) {
    vLogW = 1.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 a = head.xy / head.w * 0.5 * uScreen.xy;
  vec2 b = tail.xy / tail.w * 0.5 * uScreen.xy;
  vec2 along = b - a;
  float len = length(along);
  vec2 dir = len > 1e-3 ? along / len : vec2(0.0, 1.0);
  vec2 px = a + dir * max(len, uScreen.z) * aCorner.y + vec2(-dir.y, dir.x) * aCorner.x * uScreen.z;
  vLogW = logW(head);
  gl_Position = vec4(px / (0.5 * uScreen.xy) * head.w, depthZ(head), head.w);
}
`;

// WORLD_FS uses at most 252. Both RGBA8 and RGBA16F round this tag back to 254.
const PRECIP_ALPHA = 254;
export const PRECIP_FS = `#version 300 es
precision highp float;
uniform vec3 uColor;
uniform bool uMaskOnly;
out vec4 oColor;
${LOG_DEPTH_FS}
void main() {
  writeLogDepth();
  oColor = vec4(uColor, uMaskOnly ? ${PRECIP_ALPHA}.0 / 255.0 : 1.0);
}
`;

export const FULLSCREEN_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
out vec2 vNdc;
void main() {
  vNdc = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

/**
 * Cloud veil (Q46): inside a cloud the view whites out in the cloud's colour, a screen-door dither
 * (4×4 Bayer) whose density steps with how deep in the cloud the eye is — no blending (§7). The
 * pattern is in screen pixels (uScale: the supersampling of the world pass) so it stays crisp.
 * Alpha 0 keeps the silhouette rim pass off its pixels.
 */
export const VEIL_FS = `#version 300 es
precision highp float;
uniform float uDensity;
uniform vec3 uColor;
uniform float uScale;
out vec4 oColor;
const float BAYER[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
void main() {
  ivec2 p = ivec2(floor(gl_FragCoord.xy / uScale)) & 3;
  if ((BAYER[p.y * 4 + p.x] + 0.5) / 16.0 >= uDensity) discard;
  oColor = vec4(uColor, 0.0);
}
`;

/** the moon disc's lit side: step 13 of the sky ramp (208 + 13) */
const MOON_LIT_INDEX = 208 + 13;
/** Angular radius used both to draw the solar disc and to sample its visibility. */
export const SUN_RADIUS_RAD = 0.00465;

export const SKY_FS = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
// base ground (horizon): camera height above it in m, its face colour and fog
uniform float uGroundH;
uniform uint uGroundRamp;
uniform float uFogStart;
uniform float uFogEnd;
${FOG_GLSL}// brightness of the sun disc × SDR white (> 1 on an XDR canvas, renderer.ts HDR_EMISSION)
uniform float uSunEmit;
// the moon's lit side glows like the windows on XDR (renderer HDR_EMISSION.cityLights), far below the sun
uniform float uMoonEmit;
// an overcast deck (Q46): how far its base is above the camera / the camera above its top, m (0: none),
// and its face colour. Like the base ground, it goes on to the horizon under the deck's tiles.
uniform float uDeckUp;
uniform float uDeckDown;
uniform uint uDeckColour;
uniform uint uDeckUnder;
out vec4 oColor;
${GLOW_VS}${GLITTER_GLSL}${WATER_GLSL}${CLOUD_GLOW_GLSL}
void main() {
  vec4 p = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(p.xyz / p.w - uCamPos);
  // the curvature of the Earth along the ray: height gained at distance t is t·dir.y - t²·a/2
  float ca = max(1.0 - dir.y * dir.y, 0.0) / ${EARTH_R.toFixed(1)};
  if (uDeckDown > 0.0 && dir.y < 0.0) {
    float disc = dir.y * dir.y - 2.0 * ca * uDeckDown;
    if (disc >= 0.0) {
      float t = ca > 1e-12 ? (-dir.y - sqrt(disc)) / ca : uDeckDown / -dir.y;
      float fog = fogAt(dir * t, uCamPos.y);
      fog = max(fog, surfaceHorizonFog(dir.y, uDeckDown));
      vec4 lit = sceneLight(vec3(0.0, 1.0, 0.0), uCamPos.y - uDeckDown);
      oColor = vec4(shadeColour(uDeckColour, lit.a * 11.0, fog, lit.rgb, hazeAt(dir), 99.0), 1.0);
      return;
    }
  }
  if (uDeckUp > 0.0 && dir.y > 0.0) {
    // the underside, unlit (its faces look down); a ray that passes under it sees the far haze
    float disc = dir.y * dir.y - 2.0 * ca * uDeckUp;
    float fog = 1.0;
    vec3 ray = vec3(0.0);
    if (disc >= 0.0) {
      float t = ca > 1e-12 ? (dir.y - sqrt(disc)) / ca : uDeckUp / dir.y;
      ray = dir * t;
      fog = max(fogAt(ray, uCamPos.y), surfaceHorizonFog(-dir.y, uDeckUp));
    }
    vec4 lit = sceneLight(vec3(0.0, -1.0, 0.0), uCamPos.y + uDeckUp);
    vec3 haze = hazeAt(dir);
    vec3 cloud = shadeColour(uDeckUnder, lit.a * 11.0, 0.0, lit.rgb, haze, 99.0);
    cloud = mix(cloud, ${glslRgb(CLOUD_SUN.RGB)}, cloudSunGlow(dir, uSun));
    if (uCloudGlowCount > 0 && disc >= 0.0) cloud += cloudGlow(uCamPos.xz + ray.xz, uCamPos.y + uDeckUp);
    oColor = vec4(hazeMix(cloud, haze, fog), 1.0);
    return;
  }
  // the base sea's point in world xz and its footprint, taken here where every fragment runs
  // (fwidth is undefined in non-uniform control flow); a ray over the horizon gets a far point
  vec2 seaXZ;
  {
    float a = max(1.0 - dir.y * dir.y, 0.0) / ${EARTH_R.toFixed(1)};
    float disc = dir.y * dir.y - 2.0 * a * uGroundH;
    float t = dir.y < 0.0 && disc >= 0.0 ? (a > 1e-12 ? (-dir.y - sqrt(disc)) / a : uGroundH / -dir.y) : uFogEnd;
    seaXZ = uCamPos.xz + dir.xz * t;
  }
  vec4 seaJac = vec4(dFdx(seaXZ), dFdy(seaXZ));
  // Base ground: a flat face colour on the curved Earth below the camera (the world shader's
  // d^2 / 2R drop), out to the true horizon. Drawn here, under every tile, so the horizon and the
  // ground are there before (and between) the terrain tiles; loaded terrain simply covers it.
  if (dir.y < 0.0) {
    float a = max(1.0 - dir.y * dir.y, 0.0) / ${EARTH_R.toFixed(1)};
    float disc = dir.y * dir.y - 2.0 * a * uGroundH;
    if (disc >= 0.0) {
      float t = a > 1e-12 ? (-dir.y - sqrt(disc)) / a : uGroundH / -dir.y;
      float fog = fogAt(dir * t, uCamPos.y);
      fog = max(fog, surfaceHorizonFog(dir.y, uGroundH));
      vec3 haze = hazeAt(dir);
      if (fog >= 1.0) {
        oColor = vec4(haze, 1.0);
        return;
      }
      vec4 lit = sceneLight(vec3(0.0, 1.0, 0.0), uCamPos.y - uGroundH);
      // the base ground's climate: at the camera's latitude, at the ground's height
      float tempC = climateTemp(vec3(uCamPos.x, uCamPos.y - uGroundH, uCamPos.z));
      bool ocean = uGroundRamp == ${MATERIAL_FLAG | MAT.SEA}u && !frozenWater(uGroundRamp, tempC);
      oColor = vec4(shadeColour(uGroundRamp, lit.a * 11.0, ocean ? 0.0 : fog, lit.rgb, haze, tempC), 1.0);
      if (ocean) {
        vec3 water = waterSurface(dir, seaXZ, seaJac, oColor.rgb, haze, false, 1.0, 1.0, vec3(0.0));
        oColor.rgb = hazeMix(water, haze, fog);
      }
      return;
    }
  }
  vec3 col = skyAt(dir, uSunDir);
  // The sky and the nearest curved surface share the same directional haze at the tangent.
  float height = uDeckDown > 0.0 ? min(uDeckDown, uGroundH) : uGroundH;
  float aboveHorizon = dir.y - surfaceHorizonY(height);
  if (uDeckUp > 0.0) col = hazeAt(dir);
  else if (aboveHorizon < 0.12) col = mix(hazeAt(dir), col, smoothstep(0.0, 0.12, aboveHorizon));
  float ang = acos(clamp(dot(dir, uSunDir), -1.0, 1.0));
  uint idx = 0u;
  // moon: disc (exaggerated ~1.8 deg radius) lit by the sun; the dark limb stays sky-coloured
  float md = dot(dir, uMoonDir);
  if (md > 0.0) {
    vec3 o = dir - uMoonDir * md;
    float moonR = 0.031;
    if (length(o) < moonR) {
      vec3 s = uSunDir - uMoonDir * dot(uSunDir, uMoonDir);
      float sl = length(s);
      vec3 a = sl > 1e-5 ? s / sl : normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
      vec3 b = cross(uMoonDir, a);
      vec2 xy = vec2(dot(o, a), dot(o, b)) / moonR;
      float z = sqrt(max(1.0 - dot(xy, xy), 0.0));
      vec3 n = xy.x * a + xy.y * b - z * uMoonDir;
      if (dot(n, uSunDir) > 0.0) idx = ${MOON_LIT_INDEX}u;
    }
  }
  if (idx > 0u) col = emitLight(lutColor(idx), uMoonEmit);
  // Separate the bright solar core from forward scattering, especially on long lenses.
  float edge = max(0.0005 + 0.0015 * uWinterSun, 0.5 * fwidth(ang));
  float disc = 1.0 - smoothstep(${SUN_RADIUS_RAD} - edge, ${SUN_RADIUS_RAD} + edge, ang);
  // A bright lens halo adds apparent width on wide-angle views. The physical
  // disc and occultation stay fixed, so a telephoto view keeps a sharp edge.
  float lens = max(length(uInvViewProj[0].xyz), length(uInvViewProj[1].xyz));
  float glare = smoothstep(0.10, 0.70, lens) * smoothstep(0.0, 0.021, uSunDir.y);
  // As the short path through the atmosphere becomes clearer, the aureole narrows.
  glare *= mix(1.0, 0.36, smoothstep(0.024, 0.070, uSunDir.y));
  if (ang < 0.12 && glare > 0.0) {
    float radius = ${SUN_RADIUS_RAD} + 0.0106 * glare;
    float core = 1.0 - smoothstep(radius * 0.74, radius * 1.34, ang);
    float fringe = exp(-ang * ang / (9.0 * radius * radius));
    // Let the lens fringe use the remaining headroom without clipping around the disc.
    col += min(vec3(0.28, 0.25, 0.045), (1.0 - col) * vec3(0.96, 0.74, 0.22)) * fringe * glare;
    disc = max(disc, core);
  }
  if (disc > 0.0) {
    vec3 sun = sunDiscColour(uSunDir.y, uWinterSun);
    col = mix(col, emitLight(sun, uSunEmit), disc);
  }
  // Mark the actual light source for the lens pass. Ground and cloud decks return above.
  oColor = vec4(col, disc > 0.0 ? ${SUN_ALPHA}.0 / 255.0 : 1.0);
}
`;

/**
 * The night sky (sky.ts): catalogue stars and planets as points, drawn after SKY_FS with additive
 * blending, so they fade into the twilight sky by themselves. aDir is a J2000 equatorial unit vector,
 * uSky turns it into a world direction. A point is dropped when it is fainter than uLimit (the
 * limiting magnitude, after extinction toward the horizon), behind the sun or moon disc, or where
 * SKY_FS drew the base ground or an overcast deck instead of sky. Brightness in quarter steps;
 * size 1–3 px by magnitude, × uPx.
 */
export const STARS_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aDir;
layout(location=1) in float aMag;
layout(location=2) in vec3 aRgb;
uniform mat3 uSky;
uniform mat4 uViewProj;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uLimit;
uniform float uPx;
uniform float uGroundH;
uniform float uDeckUp;
uniform float uDeckDown;
flat out mediump vec3 vColor;
// the ray meets a surface uH below the eye on the curved Earth (SKY_FS)
bool hits(vec3 d, float uH) {
  float a = max(1.0 - d.y * d.y, 0.0) / ${EARTH_R.toFixed(1)};
  return d.y < 0.0 && d.y * d.y - 2.0 * a * uH >= 0.0;
}
void main() {
  vec3 d = normalize(uSky * aDir);
  // extinction: 0.2 mag per air mass (Kasten & Young air mass)
  float h = max(d.y, 0.0);
  float airmass = 1.0 / (h + 0.025 * exp(-11.0 * h));
  float m = aMag + 0.2 * (airmass - 1.0);
  bool hidden = m > uLimit || hits(d, uGroundH) || (uDeckDown > 0.0 && hits(d, uDeckDown))
    || (uDeckUp > 0.0 && d.y > 0.0) || dot(d, uSunDir) > 0.9999892 || dot(d, uMoonDir) > 0.99952;
  if (hidden) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColor = vec3(0.0);
    return;
  }
  float vis = ceil(clamp((uLimit - m) / 2.0 + 0.25, 0.0, 1.0) * 4.0) / 4.0;
  vColor = aRgb * vis;
  gl_Position = uViewProj * vec4(d, 0.0);
  gl_Position.z = 0.0;
  gl_PointSize = (aMag < -1.0 ? 3.0 : aMag < 1.5 ? 2.0 : 1.0) * uPx;
}
`;

export const STARS_FS = `#version 300 es
precision highp float;
flat in mediump vec3 vColor;
out vec4 oColor;
void main() {
  oColor = vec4(vColor, 0.0);
}
`;

// The shortest first step needs the most iterations to reach the far shore.
const REFLECTION_FIRST_M = 0.6;
const REFLECTION_GROWTH = 1.5;
const REFLECTION_STEPS = 1 + Math.ceil(Math.log(WATER_TRACE_M / REFLECTION_FIRST_M) / Math.log(REFLECTION_GROWTH));

/** Sample the visible disc on the three resolve vertices, never per pixel or via CPU readback. */
export const RESOLVE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
uniform highp sampler2D uWorldTex;
uniform highp sampler2D uDepthTex;
uniform sampler2D uLut;
uniform float uSunGlow;
// Centre in UV, projected radius in frame heights (zero without a sky), elevation in degrees.
uniform vec4 uLens;
flat out vec4 vLens;
flat out vec3 vLensTint;
flat out vec4 vArc;
out vec2 vFrame;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vec2 size = vec2(textureSize(uWorldTex, 0));
  vec2 scale = size / size.y;
  vFrame = aPos * 0.5 * scale;
  vLens = vec4((uLens.xy - 0.5) * scale, 0.0, smoothstep(10.0, 20.0, uLens.w));
  vLensTint = vec3(1.0);
  vArc = vec4(0.0);
  if (uLens.z <= 0.0 || any(greaterThan(abs(vLens.xy), 0.5 * scale + uLens.z))) return;
  // Follow the atmospheric colour before the disc washes out to white.
  if (uSunGlow > 0.0) {
    vec3 tint = texelFetch(uLut, ivec2(${SKY_GLOW_INDEX & 255}, ${SKY_GLOW_INDEX >> 8}), 0).rgb;
    vLensTint = mix(vec3(1.0), tint, uSunGlow);
  }
  if (vLens.w > 0.0) {
    // The offset and projected radius share the same focal length and perspective divide.
    float offset = length(vLens.xy);
    float sinAngle = offset * ${SUN_RADIUS_RAD} / uLens.z;
    float open = smoothstep(sin(radians(2.0)), sin(radians(9.0)), sinAngle);
    vArc = vec4(vLens.xy / max(offset, 0.00001), open, 0.215 + 0.06 * offset * open);
  }
#ifdef REVERSED_Z
  const float skyDepth = 0.0;
#else
  const float skyDepth = 1.0;
#endif
  // Depth rejects geometry even when its uncompressed outline alpha matches the disc tag.
  float visible = 0.0, samples = 0.0;
  for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
    if (x*x + y*y > 10) continue;
    samples += 1.0;
    vec2 uv = uLens.xy + vec2(x, y) * (uLens.z / 3.5) / scale;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) continue;
    ivec2 p = ivec2(uv * size);
    if (texelFetch(uDepthTex, p, 0).r == skyDepth &&
        round(texelFetch(uWorldTex, p, 0).a * 255.0) == ${SUN_ALPHA}.0) visible += 1.0;
  }
  vLens.z = visible / samples;
}
`;

const SOLAR_LENS_GLSL = `
${EMIT_GLSL}
flat in vec4 vLens;
flat in vec3 vLensTint;
flat in vec4 vArc;
in vec2 vFrame;
uniform float uLensEmit;
float spot(vec2 p, float radius) {
  return exp(-dot(p, p) / (radius * radius));
}
vec3 solarLens(vec3 base) {
  if (vLens.z <= 0.0) return base;
  vec2 axis = vLens.xy, p = vFrame - axis;
  vec2 ghost = vFrame - 0.46 * axis;
  vec2 opposite = vFrame + 0.73 * axis;
  // Beyond three radii the remaining contribution is below a display step.
  if (dot(p, p) > 0.64 && dot(ghost, ghost) > 0.09 && dot(opposite, opposite) > 0.0225) return base;
  vec3 scatter = vec3(1.0, 0.985, 0.94) * (0.58 * spot(p, 0.027) + 0.20 * spot(p, 0.054))
               + vec3(1.0, 0.83, 0.58) * (0.26 * spot(p, 0.105) + 0.095 * spot(p, 0.255))
               + vec3(1.0, 0.67, 0.40) * (0.080 * spot(ghost, 0.038) + 0.035 * spot(ghost, 0.094));
  scatter *= vLensTint;
  scatter += vec3(0.25, 1.0, 0.76) * (0.037 * spot(opposite, 0.046));
  if (vLens.w > 0.0) {
    // Keep one spectral band. Close its dim side and centre it on the sun near the optical axis.
    vec2 delta = p + (0.068 * vArc.z) * axis;
    float r = length(delta);
    float sector = 0.5 - 0.5 * dot(delta, vArc.xy) / max(0.00001, r);
    float weight = mix(1.0, sector * sector, vArc.z);
    vec3 band = (r - vArc.w - vec3(0.019, 0.0, -0.018)) / vec3(0.023, 0.019, 0.020);
    scatter += vLens.w * weight * vec3(0.163, 0.118, 0.132) * exp(-band * band);
  }
  vec3 glow = 1.0 - exp(-1.30 * vLens.z * scatter);
  vec3 c = base + max(1.0 - base, 0.0) * glow;
  // Only the scattered light receives extra linear energy on an extended-range canvas.
  if (uLensEmit > 1.0) {
    vec3 energy = srgbToLinear(c) + (uLensEmit - 1.0) * srgbToLinear(glow);
    c = max(c, linearToSrgb(min(energy, vec3(${HDR_PEAK.toFixed(1)}))));
  }
  return c;
}
`;

const OVERLAY_GLSL = `
uniform highp usampler2D uOverlayTex;
uniform sampler2D uLut;
bool overlayAt(ivec2 p, out vec4 colour) {
  uint o = texelFetch(uOverlayTex, p, 0).r;
  if (o == 0u) return false;
  colour = vec4(texelFetch(uLut, ivec2(int(o), ${OVERLAY_LUT_BASE / 256}), 0).rgb, 1.0);
  return true;
}
`;

/**
 * World and overlay → canvas, with 2x
 * supersampling (uScale 2: the mean of each 2×2 block), wet reflections or the silhouette rim light.
 *
 * Silhouette rim (rim.ts, контровой свет по силуэту): a pixel lights up when, walking from it on
 * the screen toward the sun, the depth jumps away within uOutline.y pixels (an edge with sky or far
 * ground behind it on the sun's side); nearer the edge, brighter. uOutline: x strength (0: off),
 * y width in world pixels, z the depth jump between neighbouring pixels that makes an edge (ratio),
 * w backlight power (how much it needs the eye to look into the sun). Faded with the fog.
 */
export const WORLD_POST_FS = `#version 300 es
precision highp float;
precision highp int;
${OVERLAY_GLSL}${SOLAR_LENS_GLSL}
uniform highp sampler2D uWorldTex;
uniform highp sampler2D uDepthTex;
uniform int uScale;
uniform vec4 uOutline;
uniform float uRimSteps;
uniform vec3 uRimColor;
uniform vec3 uSunDir;
uniform mat4 uViewProj;
uniform mat4 uInvViewProj;
uniform float uFogStart;
uniform float uFogEnd;
${FOG_GLSL}out vec4 oColor;
const float LOG_FAR = ${Math.log2(DEPTH_FAR + 1).toFixed(8)};
ivec2 worldSize;
// distance to the eye from the log depth (LOG_DEPTH_FS); nothing drawn (sky) is far away
float eyeDepth(float d) {
#ifdef REVERSED_Z
  return d <= 0.0 ? 1e9 : ${REVERSED_NEAR.toFixed(2)} / d;
#else
  return d >= 1.0 ? 1e9 : exp2(d * LOG_FAR) - 1.0;
#endif
}
float dist(ivec2 q) {
  return eyeDepth(texelFetch(uDepthTex, clamp(q, ivec2(0), worldSize - 1), 0).r);
}
vec3 outline(ivec2 p) {
  float d0 = dist(p);
  if (d0 >= 1e8) return vec3(0.0);
  vec4 sc = uViewProj * vec4(uSunDir, 0.0);
  if (sc.w <= 1e-4) return vec3(0.0); // the sun is behind the eye
  vec2 size = vec2(worldSize);
  vec2 here = vec2(p) + 0.5;
  vec2 dir = (sc.xy / sc.w * 0.5 + 0.5) * size - here;
  float len = length(dir);
  if (len < 1.0) return vec3(0.0);
  dir /= len;
  vec2 ndc = here / size * 2.0 - 1.0;
  vec4 a = uInvViewProj * vec4(ndc, -1.0, 1.0);
  vec4 b = uInvViewProj * vec4(ndc, 1.0, 1.0);
  vec3 ray = normalize(b.xyz / b.w - a.xyz / a.w);
  float back = max(dot(ray, uSunDir), 0.0);
  back = uOutline.w > 0.0 ? pow(back, uOutline.w) : 1.0;
  if (back <= 0.0) return vec3(0.0);
  float w = uOutline.y * float(uScale);
  float prev = d0;
  float hit = 0.0;
  for (int k = 1; k <= 32; k++) {
    if (float(k) > w) break;
    float dk = dist(ivec2(here + dir * float(k)));
    if (dk > prev * (1.0 + uOutline.z)) { hit = 1.0 - float(k - 1) / w; break; }
    prev = dk;
  }
  float r = clamp(uOutline.x * hit * back, 0.0, 1.0);
  if (uRimSteps > 0.0) r = floor(r * uRimSteps + 0.5) / uRimSteps;
  float fog = clamp((d0 - uFogStart) / (uFogEnd - uFogStart), 0.0, 1.0);
  return uRimColor * r * (1.0 - fog);
}
// Perspective scale in XY (zero disables reflections), rain film in Z.
uniform vec3 uWetReflection;
uniform vec3 uPrecipColor;
uniform vec3 uHaze;
uniform float uClearDusk;
uniform float uTime;
${WATER_HASH_GLSL}
${WATER_SLOPE_GLSL}
${WET_FILM_GLSL}
// Undo the perspective scale and recover the view-space world axes and origin.
vec3 viewColumn(vec4 column) {
  return vec3(column.xy / uWetReflection.xy, -column.w);
}
vec3 viewPoint(ivec2 pixel, float depth) {
  vec2 ndc = (vec2(pixel) + 0.5) * (2.0 / vec2(worldSize)) - 1.0;
  return vec3(ndc / uWetReflection.xy, -1.0) * depth;
}
// Pick the neighbour on this face at silhouettes, curbs and roof edges.
vec3 tangentAt(ivec2 q, ivec2 axis, vec3 p) {
  float a = dist(q - axis), b = dist(q + axis);
  return abs(a + p.z) < abs(b + p.z) ? p - viewPoint(q - axis, a) : viewPoint(q + axis, b) - p;
}
uniform bool uHasSkyline;
uniform highp sampler2D uSkylineDepth;
uniform sampler2D uSkylineColor;
uniform mat4 uSkylineProj;
uniform highp usampler2DArray uStreetMap;
uniform vec3 uStreet;
uniform vec3 uStreetGain;
bool isWaterMask(float tag) {
  return (tag >= ${OUTLET_ALPHA}.0 && tag <= ${WATER_ALPHA}.0) || tag == ${SEA_ALPHA}.0;
}
// Signed distance behind the sampled surface, measured along the selected camera's axis.
// March and refine in the same ray parameter even when a step crosses the frame edge.
float rayDepth(vec3 v, bool water, float minDepth, out ivec2 pixel, out float edge, out bool skyline) {
  vec3 clip = vec3(v.xy * uWetReflection.xy, -v.z);
  skyline = false;
  if (clip.z >= 0.5 && all(lessThan(abs(clip.xy), vec2(clip.z)))) {
    vec2 uv = 0.5 + 0.5 * clip.xy / clip.z;
    vec2 margin = min(uv, 1.0 - uv);
    edge = min(margin.x, margin.y);
    pixel = ivec2(uv * vec2(worldSize));
    float d = dist(pixel);
    // A sloping river mesh can cross the horizontal mirror ray. Keep looking past the water.
    if (water && clip.z > d && isWaterMask(round(texelFetch(uWorldTex, pixel, 0).a * 255.0))) return -1e9;
    if (d >= minDepth) return clip.z - d;
    // A foreground silhouette hides the background only from the main camera.
    // Sample the skyline at this same point, then retry the main view next step.
    if (!uHasSkyline) return -1e9;
  } else if (!water || !uHasSkyline) {
    edge = -1.0;
    return -1e9;
  }
  skyline = true;
  clip = (uSkylineProj * vec4(v, 0.0)).xyw;
  vec2 uv = 0.5 + 0.5 * clip.xy / max(clip.z, 0.5);
  vec2 margin = min(uv, 1.0 - uv);
  edge = clip.z < 0.5 ? -1.0 : min(margin.x, margin.y);
  if (edge <= 0.0) return -1e9;
  pixel = ivec2(uv * vec2(textureSize(uSkylineDepth, 0)));
  return clip.z - eyeDepth(texelFetch(uSkylineDepth, pixel, 0).r);
}
// A thin lens can fall entirely between the main march's depth samples. The street grid
// locates each candidate, while the rendered lens still supplies its coverage and colour.
vec3 waterLamp(vec3 p, vec3 ray, mat2x3 xz, vec3 up, vec3 origin, vec2 world, inout float limit) {
  vec2 uv = (world - uStreet.xy) * uStreet.z;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) return vec3(0.0);
  ivec2 cell = ivec2(uv * ${STREET_LIGHT.SIZE}.0);
  vec3 colour = vec3(0.0);
  for (int i = 0; i < ${STREET_LIGHT.SLOTS}; ++i) {
    uvec4 lamp = texelFetch(uStreetMap, ivec3(cell, i), 0);
    if (lamp.w == 0u) break;
    if ((lamp.w & ${STREET_LAMP.WHITE}u) != 0u) continue;
    vec2 lampXZ = vec2(lamp.xz) / ${STREET_LIGHT.XZ_SCALE}.0 - ${STREET_LIGHT.RADIUS_M}.0 + uStreet.xy;
    float y = float(lamp.y) / ${STREET_LIGHT.Y_SCALE}.0 - ${STREET_LIGHT.Y_BIAS}.0;
    vec2 eyeXZ = lampXZ + origin * xz;
    y -= dot(eyeXZ, eyeXZ) / (2.0 * 6371000.0);
    vec3 toLamp = xz * (lampXZ - world) + up * (y - dot(p - origin, up));
    float at = dot(toLamp, ray);
    vec3 miss = toLamp - ray * at;
    // Allow for the grid's position quantization around the half-metre lens.
    if (at <= 0.0 || at >= limit || dot(miss, miss) > 0.25) continue;
    for (int j = -2; j <= 2; ++j) {
      float t = at + float(j) * 0.16;
      if (t <= 0.0 || t >= limit) continue;
      ivec2 pixel;
      float edge;
      bool skyline;
      float delta = rayDepth(p + ray * t, true, 0.0, pixel, edge, skyline);
      if (abs(delta) > 0.16) continue;
      vec4 hit = skyline ? texelFetch(uSkylineColor, pixel, 0) : texelFetch(uWorldTex, pixel, 0);
      if (round(hit.a * 255.0) != ${LAMP_LENS_ALPHA}.0) continue;
      colour = min(hit.rgb, vec3(1.6));
      limit = t;
      break;
    }
  }
  return colour;
}
// Reflected clouds have their own planar view. At cloud-base altitude the
// main eye sees the underside edge-on, making its depth unusable for SSR.
uniform sampler2D uMirrorColour;
uniform highp sampler2D uMirrorDepth;
uniform vec3 uMirrorView; // projection scale (inverted Y), eye height over water
vec4 reflectedClouds(vec3 p, vec3 ray, vec3 up, float height, float reach) {
  // Fold the reflected ray back into the main camera basis. A flat sea
  // maps to the original pixel, with waves shifting the lookup by slope.
  vec3 dir = reflect(ray, up);
  if (dir.z >= -0.001) return vec4(0.0);
  vec3 start = p + 2.0 * (height - uMirrorView.z) * up;
  vec2 uv = 0.5 - 0.5 * uMirrorView.xy * dir.xy / dir.z;
  float depth = eyeDepth(textureLod(uMirrorDepth, uv, 0.0).r);
  float travel = max(0.0, (depth + start.z) / -dir.z);
  vec3 hit = start + travel * dir;
  if (hit.z >= -0.001) return vec4(0.0);
  uv = 0.5 - 0.5 * uMirrorView.xy * hit.xy / hit.z;
  vec2 margin = min(uv, 1.0 - uv);
  float fade = smoothstep(0.0, 0.04, min(margin.x, margin.y));
  vec4 cloud = textureLod(uMirrorColour, uv, 0.0);
  fade *= 1.0 - smoothstep(0.65 * reach, reach, travel);
  return cloud * fade;
}
// RGB is premultiplied reflected light. Alpha attenuates the full-resolution
// surface under it, so filtering never softens the bed, foam or shoreline.
vec4 reflection(ivec2 q, float mask, bool water) {
  bool rippling = !water && mask >= ${RAIN_ALPHA}.0;
  float payload = mod(mask, 32.0);
  bool roadPuddle = !water && payload < 16.0;
  float depth = dist(q);
  // Nearby water activates this pass, but the reflected terrain in the
  // main depth buffer can be kilometres beyond the point of reflection.
  const float localReach = ${WATER_REFLECTION_M}.0;
  float reach = water ? min(uFogEnd, ${WATER_TRACE_M}.0) : 450.0;
  if (depth >= reach) return vec4(0.0);
  vec3 p = viewPoint(q, depth);
  float range = water ? length(p) : depth;
  if (range >= reach) return vec4(0.0);
  float waterHeight = 0.0;
  vec3 dx, dy, n;
  if (water) {
    // The mesh follows terrain. Reflect about world up at the fragment's height,
    // and measure the wave footprint on that same horizontal tangent plane.
    n = viewColumn(uViewProj[1]);
    vec2 stepXY = (2.0 * depth) / (vec2(worldSize) * uWetReflection.xy);
    // Fade with altitude before the nearby-water pass switches off.
    waterHeight = -dot(p, n);
    if (waterHeight >= localReach) return vec4(0.0);
    vec3 along = p / min(-waterHeight, -1e-4);
    dx = (vec3(1, 0, 0) - n.x * along) * stepXY.x;
    dy = (vec3(0, 1, 0) - n.y * along) * stepXY.y;
  } else {
    dx = tangentAt(q, ivec2(1, 0), p);
    dy = tangentAt(q, ivec2(0, 1), p);
    n = cross(dx, dy);
    n /= max(length(n), 1e-9);
  }
  vec3 eyeRay = normalize(p);
  float facing = -dot(eyeRay, n);
  if (facing <= 0.0) return vec4(0.0);
  vec3 origin = viewColumn(uViewProj[3]);
  float seaFog = mask == ${SEA_ALPHA}.0 ? surfaceHorizonFog(-facing, -dot(origin, n)) : 0.0;
  if (seaFog >= 1.0) return vec4(0.0);
  vec3 filmNormal = n;
  mat2x3 xz = mat2x3(viewColumn(uViewProj[0]), viewColumn(uViewProj[2]));
  vec2 world = (p - origin) * xz;
  if (water || rippling) {
    vec2 fw = abs(dx * xz) + abs(dy * xz);
    vec2 slope = water ? mirrorSlope(world, max(length(fw), 1e-3), mask)
                       : rainSlope(puddleAxes() * world + uPuddleFrame.xy, uWetReflection.z, max(fw.x, fw.y), dot(p, p), roadPuddle);
    filmNormal = normalize(n - xz * slope);
  }
  vec3 ray = reflect(eyeRay, filmNormal);
  if (dot(ray, n) <= 0.0) return vec4(0.0);
  float lo = 0.0, hi = max(${REFLECTION_FIRST_M}, range * 0.015);
  float limit = water ? reach : 260.0;
  float traceLimit = limit;
  vec3 lampColour = vec3(0.0);
  if (water && range < localReach && uStreetGain.r > 0.0) lampColour = waterLamp(p, ray, xz, n, origin, world, traceLimit);
  float waterWeight = water ? 0.10 + 0.78 * pow(1.0 - clamp(facing, 0.0, 1.0), 3.0) : 0.0;
  waterWeight *= (1.0 - seaFog) * (1.0 - smoothstep(0.6 * localReach, localReach, waterHeight));
  hi = min(hi, traceLimit);
  // A ray moving away from the eye cannot intersect anything in front of
  // the reflecting water. Steep downward views can reverse this direction.
  float minDepth = water && ray.z <= 0.0 ? depth : 0.0;
  ivec2 hit;
  float edge;
  bool skyline;
  for (int i = 0; i < ${REFLECTION_STEPS}; ++i) {
    vec3 samplePos = p + ray * hi;
    float delta = rayDepth(samplePos, water, minDepth, hit, edge, skyline);
    // When looking down, a ray can cross a gap between the two frusta
    // before it climbs into the part of the sky visible to the second camera.
    if (edge <= 0.0 && !skyline) break;
    if (delta > 0.0) {
      // Refine the crossing, rejecting foreground occluders and depth discontinuities.
      for (int j = 0; j < 5; ++j) {
        float t = 0.5 * (lo + hi);
        ivec2 candidate;
        float margin;
        bool offscreen;
        float d = rayDepth(p + ray * t, water, minDepth, candidate, margin, offscreen);
        if (d > 0.0) {
          hi = t;
          hit = candidate;
          edge = margin;
          skyline = offscreen;
          delta = d;
        } else lo = t;
      }
      vec4 sampleHit = skyline ? texelFetch(uSkylineColor, hit, 0) : texelFetch(uWorldTex, hit, 0);
      float tag = round(sampleHit.a * 255.0);
      bool cloud = tag == ${CLOUD_ALPHA}.0 || (tag >= 1.0 && tag <= ${CLOUD_MASK_MAX}.0);
      if (water && cloud) break;
      if (abs(delta) > 0.5 + hi * 0.035) break;
      float fade = smoothstep(0.0, 0.06, edge);
      if (water && uHasSkyline && !skyline) {
        fade = mix(1.0, smoothstep(0.0, 0.16, edge), smoothstep(0.65 * localReach, localReach, max(hi, range)));
      }
      if (skyline) reach = limit = localReach;
      fade *= 1.0 - smoothstep(water ? 0.6 * reach : 200.0, reach, range);
      fade *= 1.0 - smoothstep(water ? 0.65 * limit : 160.0, limit, hi);
      // Keep the source silhouette sharp, even for a single-pixel light.
      vec3 source = min(sampleHit.rgb, vec3(1.6));
      if (water) {
        // Unresolved ripples scatter the solar band across dark reflections.
        float toward = max(0.0, dot(ray * xz, uSunDir.xz));
        float scatter = uClearDusk * smoothstep(0.72, 1.0, toward);
        return vec4(source, 1.0) * (fade * waterWeight * (1.0 - 0.78 * scatter));
      }
      float wet = uWetReflection.z * min(1.0, payload / 15.0);
      float filmFacing = roadPuddle ? -dot(eyeRay, filmNormal) : facing;
      return vec4(source - uHaze, 0.0) * (fade * wetFresnel(filmFacing, wet));
    }
    if (hi >= traceLimit) break;
    // After a miss outside the main frustum the ray cannot re-enter it.
    // Past the skyline fade there is then nothing left to sample. A foreground
    // occluder can also select the skyline inside the frame, so check both.
    if (skyline && max(hi, range) >= localReach &&
        any(greaterThanEqual(abs(samplePos.xy * uWetReflection.xy), vec2(-samplePos.z)))) break;
    lo = hi;
    hi = min(traceLimit, hi * ${REFLECTION_GROWTH});
  }
  if (traceLimit < limit) {
    float fade = 1.0 - smoothstep(0.6 * localReach, localReach, range);
    return vec4(lampColour, 1.0) * (fade * waterWeight);
  }
  if (water && uMirrorView.x > 0.0) {
    float fade = 1.0 - smoothstep(0.6 * reach, reach, range);
    return reflectedClouds(p, ray, n, waterHeight, reach) * (fade * waterWeight);
  }
  return vec4(0.0);
}
// 0: inline fallback (rain without nearby water), 1: trace, 2: composite.
uniform int uWaterPass;
uniform highp sampler2D uWaterReflection;
vec3 px(ivec2 q) {
  vec4 t = texelFetch(uWorldTex, q, 0);
  // Undo WORLD_FS packing for both the 8-bit and half-float world targets.
  if (uWetReflection.x > 0.0 && t.a < 1.0) {
    float mask = round(t.a * 255.0);
    // Only the direct view sees drops. Reflection rays read the intact RGB behind them.
    if (mask == ${PRECIP_ALPHA}.0) return uPrecipColor;
    if (mask <= ${CLOUD_MASK_MAX}.0 || mask == ${LAMP_LENS_ALPHA}.0 || mask == ${CLOUD_ALPHA}.0 || mask == ${SUN_ALPHA}.0) return t.rgb;
    if (isWaterMask(mask)) {
      vec4 r;
      if (uWaterPass == 2) {
        // Align with the sampled world texel in each block. The last
        // block may be incomplete when the output dimensions are odd.
        vec2 uv = vec2(q) / (vec2(textureSize(uWaterReflection, 0)) * float(2 * uScale));
        r = textureLod(uWaterReflection, uv, 0.0);
      } else r = reflection(q, mask, true);
      return t.rgb * (1.0 - r.a) + r.rgb;
    }
    if (mask >= 128.0) {
      t.rgb = max(vec3(0.0), t.rgb + reflection(q, mask, false).rgb);
      t.a = max(0.0, mod(mask, 32.0) - 16.0) / 15.0;
    } else t.a = mask / 120.0;
  }
  // Alpha 0 leaves unoutlined geometry and self-lit faces out of the silhouette pass.
  // (the clamp to white keeps what an XDR light source already has above it)
  if (uOutline.x > 0.0 && t.a > 0.0) return max(t.rgb, min(t.rgb + t.a * outline(q), 1.0));
  return t.rgb;
}
void main() {
  worldSize = textureSize(uWorldTex, 0);
  if (uWaterPass == 1) {
    // Trace one ray per 2x2 output pixels, still against full-resolution depth.
    ivec2 q = min(ivec2(gl_FragCoord.xy * float(2 * uScale)), worldSize - 1);
    float mask = round(texelFetch(uWorldTex, q, 0).a * 255.0);
    oColor = isWaterMask(mask) ? reflection(q, mask, true) : vec4(0.0);
    return;
  }
  if (overlayAt(ivec2(gl_FragCoord.xy), oColor)) return;
  ivec2 p = ivec2(gl_FragCoord.xy) * uScale;
  // Share a single copy of the reflection march across all samples.
  vec3 c = vec3(0.0);
  for (int i = 0; i < uScale * uScale; i++) c += px(p + ivec2(i & 1, i >> 1));
  if (uScale == 2) c *= 0.25;
  oColor = vec4(solarLens(c), 1.0);
}
`;

export const RESOLVE_FS = `#version 300 es
precision highp float;
uniform highp sampler2D uWorldTex;
${OVERLAY_GLSL}${SOLAR_LENS_GLSL}
out vec4 oColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (overlayAt(p, oColor)) return;
  oColor = vec4(solarLens(texelFetch(uWorldTex, p, 0).rgb), 1.0);
}
`;

export const FONT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec2 aUV;
uniform vec2 uScreen;
out vec2 vUV;
void main() {
  vec2 ndc = (aPos / uScreen) * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
  vUV = aUV;
}
`;

export const FONT_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform highp usampler2D uAtlas;
uniform uint uIndex;
out uint oIndex;
void main() {
  uint coverage = texelFetch(uAtlas, ivec2(floor(vUV)), 0).r;
  if (coverage == 0u) discard;
  oIndex = uIndex;
}
`;

// The visible cumulus surface is the first intersection with a noisy ellipsoid.
// A single instanced convex hull bounds the work. No volume ray march or sorting.
export const CLOUD_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=9) in vec4 aCentre;
layout(location=10) in vec3 aRadius;
uniform mat4 uView, uProj;
uniform vec3 uCamPos;
uniform vec4 uOffset, uCloudTile;
${PLACE_VS}${ORTHO_VS}${HAZE_VS}
out vec3 vRay, vLocal, vHaze;
flat out vec4 vSunlight;
flat out vec3 vEye;
flat out vec4 vCentre;
flat out vec3 vRadius;
const vec3 hull[${CLOUD_PROXY.length}] = vec3[](
  ${CLOUD_PROXY.map(v => 'vec3(' + v.map(x => x.toFixed(6)).join(',') + ')').join(',\n  ')});
void main() {
  bool puff = uCloudTile.w > 0.0;
  vec3 p = aPos;
  vCentre = aCentre;
  vRadius = aRadius;
  if (puff) p = aCentre.xyz + hull[gl_VertexID] * aRadius;
  vec3 wp = toWorld(p);
  vec3 centre = toWorld(puff ? aCentre.xyz : p);
  vec2 delta = centre.xz - uCamPos.xz;
  float drop = dot(delta, delta) / (2.0 * ${EARTH_R.toFixed(1)});
  vSunlight = sunlightAt(centre.y);
  wp.y -= drop;
  centre.y -= drop;
  vRay = wp - uCamPos;
  vEye = uCamPos - centre;
  vLocal = p;
  vHaze = hazeAt(vRay);
  gl_Position = uProj * uView * vec4(wp, 1.0);
  gl_Position.z = depthZ(gl_Position);
}
`;

export const CLOUD_FS = `#version 300 es
precision highp float;
uniform highp sampler3D uCloudNoise;
uniform vec4 uCloudTile, uOffset;
uniform vec3 uCamPos, uSun, uMoon;
uniform vec4 uSky, uDirect;
uniform float uFogStart, uFogEnd;
in vec3 vRay, vLocal, vHaze;
flat in vec3 vEye;
flat in vec4 vCentre, vSunlight;
flat in vec3 vRadius;
${COLOUR_GLSL}${FOG_GLSL}${CLOUD_SUN_GLSL}${CLOUD_GLOW_GLSL}
out vec4 oColor;

// Coordinates in the drifting cloud frame are common to adjacent tiles
// and to both views. Explicit LOD avoids derivatives across discarded edges.
vec4 billows(vec3 p, float scale, float pixel) {
  vec3 uv = p + vec3(uCloudTile.x, 0.0, uCloudTile.y);
  float mip = max(0.0, log2(pixel * ${CLOUD_NOISE_SIZE}.0 / scale));
  return textureLod(uCloudNoise, uv / scale, mip) - vec4(0.5, 0.5, 0.5, 0.62);
}
void main() {
  vec3 ray = normalize(vRay);
  // Use angular footprint so mip selection is independent of hull facets.
  float pixel = max(length(dFdx(ray)), length(dFdy(ray))) * max(1.0, length(vEye));
  float depth = 1.0 / gl_FragCoord.w;
  float cosine = dot(ray, uSun);
  vec3 col;
  float under;
  float opacity = 1.0;
  vec3 rel = vRay;
  if (uCloudTile.w > 0.0) {
    // Transform the eye ray to a unit sphere. Measure the closest point
    // before looking up any density, so empty pixels exit cheaply.
    float cs = cos(uOffset.w), sn = sin(uOffset.w);
    mat2 turn = mat2(cs, sn, -sn, cs);
    vec3 eye = vEye;
    eye.xz = eye.xz * turn;
    eye /= vRadius;
    vec3 stepRay = ray;
    stepRay.xz = stepRay.xz * turn;
    stepRay /= vRadius;
    float rate = length(stepRay);
    vec3 axis = stepRay / rate;
    float mid = -dot(eye, axis);
    vec3 closest = eye + mid * axis;
    float r2 = dot(closest, closest);
    if (r2 > 1.30 || mid < -1.15) discard;

    // A broad lobe and progressively smaller lobes on its outer skin.
    vec3 guess = closest - axis * sqrt(max(0.02, 0.92 - 0.85 * r2));
    vec3 p = vCentre.xyz + guess * vRadius;
    float scale = clamp(vRadius.x * 3.2, 520.0, 2500.0);
    vec4 big = billows(p, scale, pixel);
    vec4 small = billows(p + 65.0 * big.a, scale * 0.29, pixel);
    float detail = 1.0 - smoothstep(2.0, 7.0, pixel);
    vec4 fine = vec4(0.0);
    if (detail > 0.0) fine = billows(p - 14.0 * small.a, scale * 0.072, pixel) * detail;
    float noise = big.a + 0.49 * small.a + 0.21 * fine.a;
    float radius = clamp(0.94 + 0.55 * noise, 0.48, 1.14);
    float h2 = radius * radius - r2;
    if (h2 <= 0.0) discard;
    float h = sqrt(h2);
    float front = max(-h, -mid);
    float back = h;
    float floorY = (vCentre.w - vCentre.y) / vRadius.y + 0.23 * noise;
    float cut = (floorY - closest.y) / max(abs(axis.y), 0.0001);
    if (axis.y > 0.0) front = max(front, cut);
    else back = min(back, -cut);
    float path = back - front;
    opacity = smoothstep(0.01, 1.03, path + 0.10 * small.a);
    if (opacity < 0.02) discard;
    // From inside a puff the visible boundary is the exit. Writing the
    // near plane here would occlude the cockpit and nearby geometry.
    float surface = mid + front > 0.0 ? front : back;
    float distanceM = max(0.15, (mid + surface) / rate);
    depth *= distanceM / length(vRay);
    rel = ray * distanceM;
    vec3 hit = closest + surface * axis;
    float belly = 1.0 - smoothstep(0.0, 0.44, hit.y - floorY);
    float altitude = clamp((vCentre.y + hit.y * vRadius.y) / uCloudTile.z, 0.0, 1.0);
    vec3 slope = 0.92 * big.rgb + 0.51 * small.rgb + 0.24 * fine.rgb;
    vec3 n = normalize(mix(hit, vec3(0.0,-1.0,0.0), belly) + slope);
    n.xz = turn * n.xz;
    float thin = exp(-1.80 * path);
    float side = clamp(0.46 + 0.54 * dot(n, uSun), 0.0, 1.0);
    float rim = pow(max(0.0, cosine), 12.0);
    float direct = (0.09 + 0.91 * side * side) * (0.46 + 0.64 * altitude) + thin * (0.18 + 1.18 * rim);
    float ambient = 0.53 + 0.16 * altitude + 0.045 * n.y - 0.19 * noise;
    vec3 light = vSunlight.rgb * vSunlight.a * (0.60 + 0.40 * uDirect.x);
    col = uLight[0] * (ambient * uSky.rgb + light * (0.62 * direct + 0.12 * rim));
    col += vec3(0.14, 0.17, 0.23) * uDirect.y * max(0.0, dot(n, uMoon));
    under = max(0.0, -n.y);
  } else {
    // A continuous deck uses the same volume, stretched into banks.
    vec3 p = vLocal * vec3(1.0, 0.5, 1.0);
    vec4 bank = billows(p, 16000.0, pixel);
    vec4 wave = billows(p + 460.0 * bank.a, 4000.0, pixel);
    vec4 detail = billows(p - 160.0 * wave.a, 1000.0, pixel);
    float density = bank.a + 0.52 * wave.a + 0.23 * detail.a;
    under = float(vLocal.y < 0.5 * uCloudTile.z);
    vec3 n = normalize(vec3(0.0, 1.0, 0.0) + bank.rgb + 0.75 * wave.rgb + 0.38 * detail.rgb);
    float brightness = 0.90 + 0.23 * dot(n, uSun) + 0.24 * density;
    col = uLight[0] * mix(vec3(brightness), vec3(0.74 - 0.60 * density) * uSky.rgb, under);
    if (under > 0.0) col = mix(col, ${glslRgb(CLOUD_SUN.RGB)}, cloudSunGlow(ray, uSun) * clamp(1.0 - density, 0.0, 1.0));
  }
  if (uCloudGlowCount > 0 && under > 0.0 && ray.y > 0.0)
    col += cloudGlow(uCamPos.xz + rel.xz, uCamPos.y + rel.y) * under;
  // Compress highlights before display so sunlit tops retain their relief.
  vec3 excess = max(col - 0.84, 0.0);
  col = col - excess + excess / (1.0 + 5.0 * excess);
  col = hazeMix(col, vHaze, fogAt(rel, uCamPos.y));
#ifdef REVERSED_Z
  gl_FragDepth = ${REVERSED_NEAR.toFixed(2)} / max(depth, ${REVERSED_NEAR.toFixed(2)});
#else
  gl_FragDepth = log2(1.0 + depth) / log2(1.0 + ${DEPTH_FAR.toFixed(1)});
#endif
  oColor = vec4(col * opacity, opacity);
}
`;

export const CLOUD_COMPOSE_FS = `#version 300 es
precision highp float;
uniform sampler2D uCloudColour;
uniform highp sampler2D uCloudDepth;
in vec2 vNdc;
out vec4 oColor;
void main() {
  vec2 uv = vNdc * 0.5 + 0.5;
  // Separable quadratic B-spline. Each pair of hardware-linear samples
  // folds the three weights into two equal contributions along one axis.
  vec2 size = vec2(textureSize(uCloudColour, 0));
  vec2 centre = floor(uv * size) + 0.5;
  vec2 t = uv * size - centre;
  vec2 left = (0.5 - t) * (0.5 - t);
  vec2 right = (0.5 + t) * (0.5 + t);
  vec2 lo = (centre - left) / size;
  vec2 hi = (centre + right) / size;
  vec4 cloud = 0.25 * (texture(uCloudColour, lo) + texture(uCloudColour, hi)
    + texture(uCloudColour, vec2(lo.x, hi.y)) + texture(uCloudColour, vec2(hi.x, lo.y)));
  if (cloud.a < 0.02) discard;

  // Interpolating depth across empty sky breaks occlusion. Keep the centre
  // depth where possible, borrowing a covered neighbour only on the fringe.
  float depth = texture(uCloudDepth, uv).r;
#ifdef REVERSED_Z
  const float clearDepth = 0.0;
#else
  const float clearDepth = 1.0;
#endif
  if (depth == clearDepth) {
    // Match the strongest occupied sample in the same 3x3 footprint.
    vec2 weights[3] = vec2[](left, 2.0 - left - right, right);
    float best = 0.0;
    for (int y = 0; y < 3; y++) for (int x = 0; x < 3; x++) {
      if (x == 1 && y == 1) continue;
      float weight = weights[x].x * weights[y].y;
      vec2 at = (centre + vec2(x - 1, y - 1)) / size;
      float d = textureLod(uCloudDepth, at, 0.0).r;
      if (d != clearDepth && weight > best) {
        depth = d;
        best = weight;
      }
    }
    if (depth == clearDepth) discard;
  }
  gl_FragDepth = depth;
  oColor = cloud;
}
`;
