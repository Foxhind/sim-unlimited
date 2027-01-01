import { LAND_PALETTE_6BIT } from './land-palette';

export type RGB = readonly [number, number, number];

/**
 * Material ramps: hand-made dark → light colour ramps kept in the LUT (lit, fogged and night-tinted
 * copies of each), for the generic surfaces, the sky, lights and the HUD. Ids, as LUT rows of 16 steps.
 */
export const MAT = {
  GRASS: 0,
  FOREST: 1,
  WATER: 2,
  CONCRETE: 3,
  BRICK: 4,
  ASPHALT: 5,
  SAND: 6,
  SNOW: 7,
  ROCK: 8,
  HULL_LIGHT: 9,
  HULL_DARK: 10,
  FIELD: 11,
  SKY: 12,
  EMISSIVE: 13,
  HUD_GREEN: 14,
  HUD_AMBER: 15,
  /** seas and oceans (terrain at or below sea level), apart from inland water (WATER): it freezes to another colour */
  SEA: 16,
  /** the sunset glow round a low sun (SKY_FS): zenith → skyLow (step 4) → sunGlow (step 8); the halo interpolates steps 4..8 */
  SKY_GLOW: 17,
  /** frozen inland water: light grey ice */
  ICE: 18,
  /** a frozen sea: steel grey */
  SEA_ICE: 19,
  /** no ramp: the sea's charted light colours (LIGHT.SEA_*), lighthouse-mesher */
  SEA_LIGHT: 20,
  TULIP_RED: 21,
  TULIP_PINK: 22,
  TULIP_YELLOW: 23,
  TULIP_ORANGE: 24,
  TULIP_LILAC: 25,
  TULIP_IVORY: 26,
  TULIP_MAGENTA: 27,
  TULIP_VIOLET: 28,
  GLACIER: 29,
  PISTE: 30,
  TRAIL: 31,
  /** Entries 32..47 are the tagged ground surfaces. */
  POOL: 48,
  AIRFIELD_ASPHALT: 49,
  AIRFIELD_CONCRETE: 50,
} as const;

/** Order used in the Dutch tulip field archive. */
export const TULIP_MATERIALS = [
  MAT.TULIP_RED, MAT.TULIP_PINK, MAT.TULIP_YELLOW, MAT.TULIP_ORANGE,
  MAT.TULIP_LILAC, MAT.TULIP_IVORY, MAT.TULIP_MAGENTA, MAT.TULIP_VIOLET,
] as const;
const TULIP_PETALS: readonly RGB[] = [
  [221, 48, 65], [249, 112, 154], [252, 218, 57], [235, 112, 55],
  [166, 99, 193], [246, 229, 203], [196, 54, 127], [107, 78, 165],
];

/** Typical tulip bloom in the Netherlands. The crop register does not record flowering dates. */
export function tulipBloomOf(date: Date): number {
  const year = date.getUTCFullYear();
  const day = date.getTime();
  const rise = (day - Date.UTC(year, 2, 30)) / (14 * 86_400_000);
  const fall = (Date.UTC(year, 4, 9) - day) / (12 * 86_400_000);
  return Math.max(0, Math.min(1, rise, fall));
}

/**
 * The climate every face is drawn in, by latitude φ, height h (m) and the day of the year d
 * (0 = 1 Jan): the mean daily temperature
 *   T = T_POLE + T_AMP·cos φ − LAPSE·h − SEASON_AMP·k·sin φ·cos(2π(d − COLDEST_DAY)/365),
 * k = 1 north, SEASON_SOUTH south (more ocean, milder seasons); sin φ turns the season over south of
 * the equator. Fitted by least squares to daily means at 55 points worldwide (tests/fixtures/
 * climate-normals.json, tools/fit-climate.py): RMSE 5.5 °C, 3.3 °C at the median point; what is left
 * is mostly continentality (Yakutsk, Lhasa) and the Antarctic plateau. The live weather does not enter.
 * Faces that snow can lie on are snow at SNOW_C and below, still water is ice at ICE_C and below (daily
 * means: water freezes later than snow settles). Shared by the terrain colours (climate-colour.ts,
 * annual mean) and the shaders (the sim date, renderer.season).
 */
export const CLIMATE = {
  T_POLE: -24,
  T_AMP: 53,
  LAPSE: 0.006,
  SEASON_AMP: 15,
  SEASON_SOUTH: 0.65,
  /** the coldest day of the northern year, days after 1 Jan */
  COLDEST_DAY: 17,
  SNOW_C: -3,
  /** Extra cooling needed for continuous cover under the canopy. */
  FOREST_SNOW_DELAY_C: 20,
  ICE_C: -6,
  /** Daily air temperature proxy for continuous river ice, including turbulent reaches. */
  FLOW_ICE_C: -12,
  /** slope-aspect temperature amplitude, °C: warmer on equator-facing 45° slopes, colder on pole-facing ones */
  ASPECT_C: 2.5,
} as const;

const YEAR_DAYS = 365.2425;

/** The season factor, 1 in the northern midwinter. A lag samples the same seasonal cycle earlier. */
export function seasonOf(date: Date, daysAgo = 0): number {
  const jan1 = Date.UTC(date.getUTCFullYear(), 0, 1);
  const d = (date.getTime() - jan1) / 86400000 - daysAgo;
  return Math.cos((2 * Math.PI * (d - CLIMATE.COLDEST_DAY)) / YEAR_DAYS);
}

/** Yellowing under the falling daily mean, with tree-to-tree variation in onset and hue. */
export const FOLIAGE_AUTUMN = {
  START_C: 10,
  ONSET_SPREAD_C: 1.3,
  TRANSITION_C: 4.5,
  COOLING_DAYS: 30,
  COOLING_C: 1.5,
  GOLD: [182, 148, 52] as RGB,
  OCHRE: [148, 96, 36] as RGB,
} as const;

/** Multiply by the local signed seasonal amplitude to get cooling over the past month in °C. */
export function seasonCoolingOf(date: Date): number {
  return seasonOf(date) - seasonOf(date, FOLIAGE_AUTUMN.COOLING_DAYS);
}

/** the middle of the northern autumn, day of the year (1 Nov), the days round it that are autumn in full, and the days it fades over on either side */
const AUTUMN = { DAY: 305, FULL: 36, FADE: 30, TROPIC_DEG: [12, 25] } as const;

/**
 * How much of an autumn a moment is at a latitude, 0..1: in full from late September to early
 * December in the north (from late March to early June in the south), fading over a month on either
 * side; none in the tropics, which have no such season.
 */
export function autumnOf(date: Date, latDeg: number): number {
  const jan1 = Date.UTC(date.getUTCFullYear(), 0, 1);
  const d = (date.getTime() - jan1) / 86400000;
  const mid = latDeg < 0 ? AUTUMN.DAY - YEAR_DAYS / 2 : AUTUMN.DAY;
  let off = Math.abs(d - mid) % YEAR_DAYS;
  if (off > YEAR_DAYS / 2) off = YEAR_DAYS - off;
  const season = Math.max(0, Math.min(1, 1 - (off - AUTUMN.FULL) / AUTUMN.FADE));
  const zone = Math.max(0, Math.min(1, (Math.abs(latDeg) - AUTUMN.TROPIC_DEG[0]) / (AUTUMN.TROPIC_DEG[1] - AUTUMN.TROPIC_DEG[0])));
  return season * zone;
}

/** winter by the season factor toward the pole (seasonOf × the hemisphere's sign) and by latitude, deg: none up to the first, in full from the second */
const WINTER = { SEASON: [0.3, 0.7], LAT_DEG: [40, 50] } as const;

/**
 * How much of a winter of the high latitudes a moment is at a latitude, 0..1: the cold months
 * (December to February in the north) from some 50° on, fading out toward 40° and toward spring
 * and autumn. There the sun sets at a shallow angle into cold clear air, and the dusk is the blue
 * hour (WINTER_DUSK) rather than the violet and pink of a warm evening.
 */
export function winterOf(date: Date, latDeg: number): number {
  const step = (v: number, [a, b]: readonly [number, number]) => Math.max(0, Math.min(1, (v - a) / (b - a)));
  return step(seasonOf(date) * (latDeg < 0 ? -1 : 1), WINTER.SEASON) * step(Math.abs(latDeg), WINTER.LAT_DEG);
}

/**
 * The roads of a winter in the high latitudes (winterOf 1): cleared and wet among the snow, near
 * black beside it — the share their ramps' colours move by (SEASON_GLSL uRampShift; 0: as they are)
 */
export const WINTER_ROAD: RGB = [-0.5, -0.5, -0.46];

/**
 * The ground under the cloud of an autumn day, matched to a photograph of Fethiye from a hill
 * (1 Dec, 11:18, broken overcast, after rain): how far the ground's own colours move, as a share of
 * each channel (0: as they are). GREEN darkens vegetation under cloud; autumn yellowing follows
 * the local climate separately. EARTH makes wet soil, paving and gravel darker and a little cooler.
 * Both in full at autumnOf 1 under overcast (seasonShift).
 */
export const AUTUMN_OVERCAST = {
  GREEN: [-0.12, -0.12, -0.12] as RGB,
  EARTH: [-0.15, -0.12, -0.1] as RGB,
} as const;

/** the shifts of the ground's colours (SEASON_GLSL uGreenShift, uEarthShift) for an autumn (autumnOf) and a sunniness */
export function seasonShift(autumn: number, sunny: number): { green: RGB; earth: RGB } {
  const k = Math.max(0, Math.min(1, autumn)) * (1 - Math.max(0, Math.min(1, sunny)));
  return { green: AUTUMN_OVERCAST.GREEN.map((v) => v * k) as unknown as RGB, earth: AUTUMN_OVERCAST.EARTH.map((v) => v * k) as unknown as RGB };
}

/**
 * The sun through an overcast deck seen from below (SUNLIGHT_GLSL cloudSunGlow): the cloud brightens
 * to RGB toward the sun, a bright core (CORE of the strength, exponent CORE_POW of the cosine: half
 * at some 10°) in a wide glow (WIDE_POW: half at some 27°). STRENGTH with the sun well up; none below
 * the horizon.
 */
export const CLOUD_SUN = { RGB: [255, 251, 240] as RGB, STRENGTH: 0.9, CORE: 0.7, CORE_POW: 48, WIDE_POW: 6, RISE: 0.1 } as const;

/** how strongly the sun shows through an overcast deck, 0..CLOUD_SUN.STRENGTH, for the sine of its elevation */
export function cloudSun(sinElev: number): number {
  return CLOUD_SUN.STRENGTH * Math.max(0, Math.min(1, sinElev / CLOUD_SUN.RISE));
}

/** mean daily temperature, °C, at latitude `latDeg`, `heightM` metres, season factor `season` (seasonOf; 0: the annual mean) */
export function climateTemperature(latDeg: number, heightM: number, season = 0): number {
  const phi = (latDeg * Math.PI) / 180;
  const k = latDeg < 0 ? CLIMATE.SEASON_SOUTH : 1;
  return CLIMATE.T_POLE + CLIMATE.T_AMP * Math.cos(phi) - CLIMATE.LAPSE * Math.max(0, heightM) - CLIMATE.SEASON_AMP * k * Math.sin(phi) * season;
}

/**
 * Slope-aspect temperature offset, °C, for a unit world normal (y up, z south):
 * equator-facing slopes are warmer, pole-facing slopes are colder, vanishing at the equator and flipping south of it.
 */
export function slopeTemperatureOffset(latDeg: number, normalY: number, normalZ: number): number {
  const phi = (latDeg * Math.PI) / 180;
  return CLIMATE.ASPECT_C * Math.sin(phi) * 2 * Math.max(0, normalY) * normalZ;
}

/** Signed DEM snow aspect (`-1` north .. `1` south). Terrain appends its smooth normal in yzw. */
export const SLOPE_ASPECT_ATTR = 12;

/**
 * Face colour of a mesh vertex, a packed uint32 (Uint32Array per vertex, `aRamp` in the shaders):
 *   bits 0..23   RGB colour 0xRRGGBB, or with MATERIAL_FLAG a material id, paving direction and PAVED_PARKING_FLAG;
 *   bits 24..26  night glow level (GLOW_SHIFT);
 *   bit 27       SNOW_FLAG;
 *   bit 28       MATERIAL_FLAG;
 *   bit 29       SELF_LIT_FLAG: an RGB colour that is a light source (aircraft lights), drawn at full
 *                strength whatever the sun or night, and only half as hazed by the fog;
 *   bit 30       WOOD_FLAG: a face of wooden boards (WORLD_FS draws them: BOARDS).
 *   bit 31       ELEVATED_SURFACE_FLAG: a raised road receives street light at its own height.
 *   bits 29+30   HARD_SURFACE_FLAGS: a sharp ground boundary, with ordinary lighting.
 * Any RGB colour is allowed: it is lit, fogged and tinted for the time of day in the shader by the
 * same stepped law as the material ramps (shadeColour), not snapped to a palette.
 */
export const PAYLOAD_MASK = 0xffffff;
/** Bit 23 of a material payload distinguishes paved parking from other ground of the same colour. */
export const PAVED_PARKING_FLAG = 1 << 23;
/** Bits 8–22 of a material carry a paving heading. Zero selects the default mapping. */
export const PAVING_DIRECTION_SHIFT = 8;
export const PAVING_DIRECTION_STEPS = 1 << (23 - PAVING_DIRECTION_SHIFT);
export const PAVING_DIRECTION_MASK = (PAVING_DIRECTION_STEPS - 1) << PAVING_DIRECTION_SHIFT;
export const GLOW_SHIFT = 24;
export const GLOW_LEVEL_MASK = 7;
export const SNOW_FLAG = 1 << 27;
export const MATERIAL_FLAG = 1 << 28;
export const SELF_LIT_FLAG = 1 << 29;
export const WOOD_FLAG = 1 << 30;
/** Combined only on ground covers, where the edge must follow the geometry even for literal RGB. */
export const HARD_SURFACE_FLAGS = SELF_LIT_FLAG | WOOD_FLAG;
/** An elevated road surface takes its light from lamps at the deck elevation. */
export const ELEVATED_SURFACE_FLAG = 0x80000000;
/**
 * Wooden boards on a face flagged WOOD_FLAG (building:material / roof:material wood, timber, log):
 * horizontal boards M high by the height over the wall's base, on walls and on roofs steeper than
 * MAX_UP (a normal's up share: not on a flat roof). The bottom SEAM of each board (a share of it, at
 * least a pixel) is the shadow under the overlap, SEAM_SHADE of the colour; each board's tone is
 * ±TONE off the face's. Where a board is under FADE_PX[1] pixels high the boards fade out, gone at
 * FADE_PX[0], so no moiré shows far away.
 */
export const BOARDS = { M: 0.2, SEAM: 0.14, SEAM_SHADE: 0.7, TONE: 0.06, MAX_UP: 0.97, FADE_PX: [3, 6] } as const;

/** Barrier textures, encoded as negative values in the last surface attribute. */
export const BARRIER_TEXTURE = { BRICK: 1, STONE: 2, CONCRETE: 3, METAL: 4 } as const;

/** Building surface types. ROOF_TILE through SHUTTER use projected surface coordinates. */
export const BUILDING_TEXTURE = {
  BRICK: BARRIER_TEXTURE.BRICK, PLASTER: 5, CEMENT_BLOCK: 6, ROOF_TILE: 7, ROOF_METAL: 8, ROOF_FELT: 9, SHUTTER: 10,
  GLASS: 11, ROOF_CAP: 12,
} as const;

/** Glazing bays in metres, with a thin vertical mullion and a wider horizontal rail. */
export const FACADE_GLASS = {
  WIDTH_M: 1.5, HEIGHT_M: 2.1, MULLION_M: 0.045, RAIL_M: 0.075,
  /** Start and end of the light filter, in rooms (or individual panes) per pixel. */
  LIGHT_FILTER: [0.65, 1.55],
} as const;

/** Interior lighting behind glazing, in pane rows and columns. */
export const FACADE_ROOMS = {
  BUILDING_SEEDS: 256, ROWS_PER_FLOOR: 2, MIN_PANES: 2, MAX_PANES: 5,
  DARK_FLOOR_SHARE: [0.2, 0.5], FLOOR_ACTIVITY: [0.6, 1.4],
} as const;

/** Dimensions of the cutout used by the fence's visible and shadow passes. */
export const FENCE_GRID = {
  POST_HALF_M: 0.065, PICKET_STEP_M: 0.18, PICKET_HALF_M: 0.018, RAIL_HALF_M: 0.027,
  RAIL_HEIGHTS: [0.1, 0.2, 0.9],
} as const;

/** Positive surface attribute for a wood fence: wide vertical planks on two cross-rails. */
export const WOOD_FENCE = { SURFACE: 1, PITCH_M: 0.16, BOARD_SHARE: 0.86, RAIL_HEIGHTS: [0.22, 0.78] as const } as const;

/** Timber bridge cutouts in metres, with post phase measured from the start of the way. */
export const TIMBER_RAILING = {
  SURFACE: 3, POST_M: 0.08, PITCH_M: 0.72, DEPTH_M: 0.12,
  RAIL_TOPS_M: [0.3, 0.6, 0.9], RAIL_HEIGHT_M: 0.06, HANDRAIL_HEIGHT_M: 0.08,
} as const;
/** A wood surface with UVs in metres along and across the deck. */
export const TIMBER_DECK_UV = 4;
/** Unmarked hard-surface roads: edge.y is the width and UVs follow the centreline in metres. */
export const ROAD_SURFACE_UV = 5;

/** Positive surface attribute for a chain-link fence: diagonal wire mesh between posts and tension wires. */
export const CHAIN_LINK_FENCE = {
  SURFACE: 2, POST_STEP_M: 2.8, POST_HALF_M: 0.032, CELL_M: 0.14, WIRE_HALF_M: 0.011,
  BOTTOM_WIRE: 0.06, TOP_WIRE: 0.95, WIRE_RAIL_HALF_M: 0.016,
} as const;

export const GATE_GRID = { POST_HALF_M: 0.08, RAIL_HALF_M: 0.045, BRACE_HALF_M: 0.035, LOW: 0.12, HIGH: 0.94 } as const;

/** an RGB face colour that shines by itself (a light source) */
export function selfLit(packed: number): number {
  return ((packed & PAYLOAD_MASK) | SELF_LIT_FLAG) >>> 0;
}

/** a material ramp as a face colour */
export function material(id: number): number {
  return (MATERIAL_FLAG | id) >>> 0;
}

/** an RGB colour (0..255 per channel, rounded and clamped) as a face colour */
export function colour(r: number, g: number, b: number): number {
  const q = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return ((q(r) << 16) | (q(g) << 8) | q(b)) >>> 0;
}

/** the face colour of an RGB triple */
export function colourOf(c: RGB): number {
  return colour(c[0], c[1], c[2]);
}

/** a face colour that names a material ramp */
export function isMaterial(packed: number): boolean {
  return (packed & MATERIAL_FLAG) !== 0;
}

export function withoutPavingDirection(ramp: number): number {
  return isMaterial(ramp) ? (ramp & ~PAVING_DIRECTION_MASK) >>> 0 : ramp;
}

/** the RGB of a face colour that is not a material (glow and snow bits ignored) */
export function rgbOf(packed: number): RGB {
  return [(packed >>> 16) & 255, (packed >>> 8) & 255, packed & 255];
}

/** the face colours of the material ramps */
export const RAMP = {
  GRASS: material(MAT.GRASS),
  FOREST: material(MAT.FOREST),
  WATER: material(MAT.WATER),
  POOL: material(MAT.POOL),
  AIRFIELD_ASPHALT: material(MAT.AIRFIELD_ASPHALT),
  AIRFIELD_CONCRETE: material(MAT.AIRFIELD_CONCRETE),
  CONCRETE: material(MAT.CONCRETE),
  BRICK: material(MAT.BRICK),
  ASPHALT: material(MAT.ASPHALT),
  SAND: material(MAT.SAND),
  SNOW: material(MAT.SNOW),
  ROCK: material(MAT.ROCK),
  HULL_LIGHT: material(MAT.HULL_LIGHT),
  HULL_DARK: material(MAT.HULL_DARK),
  FIELD: material(MAT.FIELD),
  SKY: material(MAT.SKY),
  EMISSIVE: material(MAT.EMISSIVE),
  HUD_GREEN: material(MAT.HUD_GREEN),
  HUD_AMBER: material(MAT.HUD_AMBER),
  SEA: material(MAT.SEA),
  GLACIER: material(MAT.GLACIER),
  PISTE: material(MAT.PISTE),
  TRAIL: material(MAT.TRAIL),
} as const;

/** Road paint overlays keep road UVs. Edge.x packs lane count and quarter-metre width.
 * Edge.yz are local metres, with the arrow's turn bits offsetting the lateral coordinate. */
export const ROAD_PAINT = { EDGE: 65536, LANE_STEP: 1024, TURN_STEP: 4 } as const;
export const CROSSWALK = { LENGTH_M: 4, WIDTH_M: 0.5 } as const;
/** a pedestrian crossing's stripes, white and yellow in turn (Russian GOST 52289 marking 1.14.1) */
export const ZEBRA_WHITE = colour(236, 236, 230);
export const ZEBRA_YELLOW = colour(236, 196, 44);

/** Tagged ground surfaces use their own ramps so the shader can identify the material. */
export const GROUND_SURFACE_RGB = {
  asphalt: [94, 94, 93],
  concrete: [178, 176, 163],
  'concrete:plates': [181, 179, 168],
  paving_stones: [178, 168, 150],
  sett: [166, 157, 143],
  cobblestone: [155, 150, 139],
  grass_paver: [136, 148, 111],
  earth: [132, 112, 86],
  gravel: [150, 138, 114],
  fine_gravel: [167, 156, 132],
  pebblestone: [162, 152, 137],
  compacted: [146, 130, 104],
  grass: [108, 142, 69],
  sand: [208, 185, 133],
  wood: [156, 126, 93],
  metal: [151, 160, 165],
} as const satisfies Record<string, RGB>;
export const GROUND_SURFACE_START = MAT.TRAIL + 1;
export const GROUND_SURFACE_NAMES = Object.keys(GROUND_SURFACE_RGB) as (keyof typeof GROUND_SURFACE_RGB)[];
export const PAVED_GROUND_SURFACES = ['asphalt', 'concrete', 'concrete:plates', 'paving_stones', 'sett', 'cobblestone'] as const;
/** Repeating units in metres across and along a way, shared by mesh builders and WORLD_FS. */
export const LAID_SURFACES = [
  ['concrete:plates', 5, 3],
  ['paving_stones', 0.4, 0.22],
  ['sett', 0.25, 0.16],
  ['cobblestone', 0.18, 0.19],
  ['grass_paver', 0.46, 0.44],
  ['wood', 2.8, 0.21],
  ['metal', 2, 0.5],
] as const satisfies ReadonlyArray<readonly [keyof typeof GROUND_SURFACE_RGB, number, number]>;
export const PAVING_STONES_ID = GROUND_SURFACE_START + GROUND_SURFACE_NAMES.indexOf('paving_stones');
export const PAVING_JOINT = { halfWidthM: 0.009, shade: 0.15 } as const;
export const RAMP_COUNT = MAT.AIRFIELD_CONCRETE + 1;
export const RAMP_STEPS = 16;
/** Explicit ice geometry is a crossing. Water uses the ice ramp only as a shader result. */
export const ICE_ROAD_RAMP = material(MAT.ICE);
export const ICE_ROAD_LINE_INDEX = MAT.ICE * RAMP_STEPS + 8;
/** LUT entries of one world palette: the material ramps, 16 steps each (256-wide rows) */
export const LUT_SIZE = Math.ceil(RAMP_COUNT * RAMP_STEPS / 256) * 256;
export const LIT_STEPS = 12; // steps 0..11: lighting range, 12..15: fog range toward haze

/**
 * Night glow: artificial light on the ground and on everything standing on it, in levels 1..7 by
 * how densely built the terrain triangle is (night-glow.ts). The level rides in bits 24..26 of a
 * face colour; the LUT holds one full copy of the material ramps per level, and the shader lights
 * RGB colours by that level's light (lightUniforms), warm street light instead of the night sky.
 */
export const GLOW_LEVELS = 7;
/** entries of the world palettes: the plain palette and one copy per glow level */
export const LUT_TOTAL = LUT_SIZE * (GLOW_LEVELS + 1);
/**
 * The 2D overlay (HUD, menu, maps) is an 8-bit index image looked up in one LUT row of its own
 * after the world palettes: row 0 with the material ramps in daylight, so maps stay readable at night.
 */
export const OVERLAY_LUT_BASE = LUT_TOTAL;
/** entries in the LUT texture (256 per row) */
export const LUT_ENTRIES = LUT_TOTAL + 256;
/** a glowing face is shaded at least at lighting step GLOW_STEP_BASE + level (sun from below the horizon gives ~3) */
export const GLOW_STEP_BASE = 4;
/**
 * brightness of artificial light at level 1 and at the top level (the night sky is 0.22, day 1.0);
 * the lowest levels fall under the sky and keep its palette, lit only by the step boost
 */
const GLOW_MUL_MIN = 0.17;
const GLOW_MUL_MAX = 0.425;
/** warm sodium / LED mix */
const GLOW_TINT: RGB = [1.0, 0.86, 0.66];

export function withGlow(packed: number, level: number): number {
  return ((packed & ~(GLOW_LEVEL_MASK << GLOW_SHIFT)) | (Math.max(0, Math.min(GLOW_LEVELS, level)) << GLOW_SHIFT)) >>> 0;
}

/**
 * A face that snow can lie on (open ground, trees, flat roofs) carries SNOW_FLAG; the shader draws
 * it in the snow ramp where the climate at the face is cold enough (CLIMATE.SNOW_C).
 */
export function snowy(packed: number): number {
  return (packed | SNOW_FLAG) >>> 0;
}

/** the night glow level of a face colour */
export function rampGlowLevel(packed: number): number {
  return (packed >>> GLOW_SHIFT) & GLOW_LEVEL_MASK;
}

interface MaterialRamp {
  dark: RGB;
  light: RGB;
}

const MATERIALS: MaterialRamp[] = [
  { dark: [20, 44, 18], light: [82, 120, 58] }, // grass
  { dark: [8, 22, 16], light: [46, 66, 52] }, // forest: the dark blue-green of pine as it looks from the air
  { dark: [4, 26, 44], light: [22, 90, 122] }, // water: the deep blue of the sea from the air (Fethiye bay on a clear morning: 30,97,121 to 42,119,151)
  { dark: [56, 56, 56], light: [172, 172, 172] }, // concrete
  { dark: [72, 28, 16], light: [168, 92, 56] }, // brick
  { dark: [34, 35, 37], light: GROUND_SURFACE_RGB.asphalt },
  { dark: [104, 92, 40], light: [208, 188, 120] }, // sand
  { dark: [69, 86, 119], light: [237, 245, 255] }, // snow
  { dark: [48, 40, 32], light: [148, 132, 112] }, // rock
  { dark: [56, 60, 64], light: [188, 192, 196] }, // hull light
  { dark: [20, 24, 28], light: [88, 96, 104] }, // hull dark
  { dark: [52, 64, 28], light: [150, 160, 96] }, // field
];

/** frozen inland water: light grey ice */
const ICE: MaterialRamp = { dark: [92, 96, 104], light: [200, 204, 210] };
/** a frozen sea: steel grey instead of blue */
const SEA_STEEL: MaterialRamp = { dark: [36, 44, 54], light: [104, 118, 132] };
/** glacial blue-ice, visible year-round */
const GLACIER: MaterialRamp = { dark: [74, 112, 148], light: [198, 228, 248] };
/** crisp groomed packed snow for ski pistes */
const PISTE: MaterialRamp = { dark: [94, 120, 146], light: [222, 236, 248] };
/** unpaved trails: beaten earth in summer, cool trodden snow in winter */
export const TRAIL_SUMMER_RGB: RGB = [166, 148, 116];
const TRAIL_SNOW: MaterialRamp = { dark: [86, 98, 114], light: [208, 214, 222] };
const WATER_INDEX = 2;

const EMISSIVE: MaterialRamp = { dark: [0, 0, 0], light: [255, 252, 216] };
const HUD_GREEN: MaterialRamp = { dark: [0, 40, 0], light: [64, 255, 64] };
const HUD_AMBER: MaterialRamp = { dark: [48, 32, 0], light: [255, 200, 72] };

export interface PaletteParams {
  zenith: RGB;
  /** the haze at the horizon: what fog runs into (and sky ramp step 15) */
  horizon: RGB;
  /** sky colour half-way down (band 4 of the 9 drawn sky bands) */
  skyMid: RGB;
  /** sky colour of the lowest drawn band, just above the horizon (band 8) */
  skyLow: RGB;
  /** colour of the sky right above a low sun (the lowest band of the SKY_GLOW ramp) */
  sunGlow: RGB;
  /** how strongly the sky glows toward the sun, 0..1 (0: no glow, the plain sky ramp all round) */
  glow: number;
  /** how much water mirrors the sky instead of its own blue, 0..1 */
  waterSky: number;
  /**
   * the day's aureole round the sun, 0..1 (shaders.ts aureoleAt): the sky, and the haze toward the
   * sun, paling to white with the light the haze scatters forward; none at dusk and at night
   */
  aureole: number;
  lightMul: number;
  tint: RGB;
  /** colour saturation of lit surfaces (1 = as they are), applied before the light */
  saturation: number;
  /** strength of the clear winter low sun, 0..1 */
  winterSun?: number;
  /** Blend of clear evening light outside the high-latitude winter. */
  clearDusk?: number;
  /** Strength of spring bloom on the registered Dutch tulip fields. */
  tulipBloom?: number;
}

/**
 * A plain two-colour sky (day, night): the drawn bands run a straight line from the zenith toward
 * the horizon haze (band b at b/15 of the way, as the sky ramp always did), no glow toward the sun.
 * sunGlow is not drawn there (glow 0); it is the warm white of plain sunlight, which the rim light
 * (rim.ts) takes its colour from by day.
 */
function plainSky(zenith: RGB, horizon: RGB): Pick<PaletteParams, 'zenith' | 'horizon' | 'skyMid' | 'skyLow' | 'sunGlow' | 'glow' | 'waterSky' | 'aureole'> {
  const low = lerpRGB(zenith, horizon, 8 / 15);
  return { zenith, horizon, skyMid: lerpRGB(zenith, horizon, 4 / 15), skyLow: low, sunGlow: DAYLIGHT_GLOW, glow: 0, waterSky: 0, aureole: 0 };
}
/** plain sunlight's colour (plainSky sunGlow) */
const DAYLIGHT_GLOW: RGB = [255, 246, 224];

const NIGHT: PaletteParams = {
  ...plainSky([4, 6, 16], [12, 18, 36]),
  lightMul: 0.22,
  tint: [0.55, 0.65, 1.0],
  saturation: 1,
};
/**
 * Base dusk under cloud cover and in deep twilight: a violet zenith, dusty rose half-way down, coral
 * orange above the horizon, warm pink light on the ground, water mirroring the
 * violet and pink sky. The base haze is a dusky mauve, which the shader warms toward the sun.
 */
const DUSK: PaletteParams = {
  zenith: [90, 76, 131],
  skyMid: [188, 128, 166],
  skyLow: [255, 164, 111],
  sunGlow: [255, 168, 72],
  horizon: [161, 111, 133],
  glow: 1,
  waterSky: 0.75,
  aureole: 0,
  lightMul: 0.58,
  tint: [1.0, 0.76, 0.78],
  saturation: 1.07,
};
/**
 * Clear sunset, calibrated against coastal views looking across and away from
 * the sun. Only the narrow horizon band stays warm. The street is in skylight.
 */
const CLEAR_DUSK: PaletteParams = {
  ...DUSK,
  zenith: [111, 131, 180],
  skyMid: [184, 206, 230],
  skyLow: [255, 230, 186],
  horizon: [192, 156, 156],
  lightMul: 0.64,
  tint: [0.90, 0.94, 1.02],
  saturation: 1.03,
};
/**
 * Sunrise (sun on the horizon, rising): the same glow as the sunset in the cool colours of a
 * morning — a deep blue zenith, azure half-way down, pale cyan above the horizon, peach round
 * the sun; cool light on the ground, water mirroring the blue sky. The haze is a dusky steel blue,
 * darker than the sky above the horizon, as DUSK's is.
 */
const DAWN: PaletteParams = {
  zenith: [20, 40, 128],
  skyMid: [48, 132, 220],
  skyLow: [150, 214, 240],
  sunGlow: [255, 220, 150],
  horizon: [84, 120, 168],
  glow: 1,
  waterSky: 0.75,
  aureole: 0,
  lightMul: 0.62,
  tint: [0.82, 0.92, 1.06],
  saturation: 1.1,
};
/**
 * The dusk of a winter in the high latitudes (winterOf 1), the blue hour over snow, matched to a
 * photograph of Moscow from an upper floor (6 Jan, 16:48, the sun 5° under the horizon, a clear
 * sky): a blue zenith, a pale blue half-way down, near white above the horizon and cream where the
 * sun went; the light left is the sky's, strong and blue, so the snow is the brightest thing on the
 * ground and as blue as the sky over it. The haze is a dusky blue, darker than the sky over the
 * horizon, as DUSK's is.
 */
const WINTER_DUSK: PaletteParams = {
  zenith: [44, 110, 200],
  skyMid: [110, 180, 235],
  skyLow: [214, 226, 236],
  sunGlow: [255, 228, 180],
  horizon: [120, 140, 180],
  glow: 0.5,
  waterSky: 0.75,
  aureole: 0,
  lightMul: 0.95,
  tint: [0.62, 0.86, 1.22],
  saturation: 1.05,
};
/** how the winter's dusk holds on under the horizon: the share of the dusk left is raised to this (1: as any dusk) */
const WINTER_DUSK_HOLD = 0.5;

/** Clear winter sky with the sun still above the horizon, over snow. */
const WINTER_LOW_SUN: PaletteParams = {
  zenith: [42, 83, 143],
  skyMid: [54, 116, 180],
  skyLow: [165, 173, 176],
  sunGlow: [255, 208, 149],
  horizon: [104, 110, 128],
  glow: 0.5,
  waterSky: 0.5,
  aureole: 0,
  lightMul: 0.835,
  tint: [0.94, 0.95, 0.98],
  saturation: 1,
};

/** daylight under a cloudy sky: the plain, even light; a faint bright patch round the sun */
const DAY: PaletteParams = {
  ...plainSky([32, 72, 192], [168, 200, 232]),
  aureole: 0.3,
  lightMul: 1.0,
  tint: [1, 1, 1],
  saturation: 1,
};
/**
 * Daylight in good weather (sunniness 1), matched to an aerial panorama of a clear summer
 * afternoon (Fethiye, 1 Jul 2023, sun 29° up, from 540 m): a cyan-blue sky, deepest some 30-50°
 * up, paling into grey-blue haze at the horizon. The air and the aureole round the sun give
 * the scene its tint (shaders.ts AIR_HAZE, AUREOLE) over white sunlight and natural ground colours.
 */
const SUNNY_DAY: PaletteParams = {
  zenith: [54, 122, 193],
  skyMid: [101, 160, 212],
  skyLow: [193, 219, 237],
  // the haze: far ranges, far sea and fully hazed ground, a sky blue darker than the sky just above
  // them (a clear morning over Fethiye: 104,180,232 over the far sea; the afternoon's ranges greyer)
  horizon: [151, 182, 208],
  sunGlow: DAYLIGHT_GLOW,
  glow: 0,
  // from the air water takes a little of the blue of the sky above it
  waterSky: 0.2,
  aureole: 1,
  lightMul: 1.0,
  tint: [1.0, 0.99, 0.96],
  saturation: 1.0,
};

/** Clear low daylight has a deeper blue than the high-sun aerial palette. */
const SUNNY_LOW_DAY: PaletteParams = {
  ...SUNNY_DAY,
  skyMid: [76, 162, 234],
  skyLow: [180, 231, 246],
};

// In clear air the upper sky stays blue through civil twilight. Scattered
// light survives above the darker ground, with the last warm light down low.
const BLUE_HOUR: PaletteParams = {
  zenith: [24, 48, 89],
  skyMid: [78, 132, 182],
  skyLow: [241, 204, 157],
  horizon: [92, 105, 128],
  sunGlow: [255, 128, 62],
  glow: 0.76,
  waterSky: 0.62,
  aureole: 0,
  lightMul: 0.39,
  tint: [0.71, 0.81, 1.04],
  saturation: 1,
};

// The shorter optical path under a high sun deepens the blue away from its halo.
const HIGH_SUN: PaletteParams = {
  ...SUNNY_DAY,
  zenith: [22, 60, 138],
  skyMid: [37, 86, 161],
  skyLow: [149, 193, 232],
  aureole: 0.55,
};

/** total cloud cover up to this is fully sunny weather, from SUNNY_OVERCAST_PCT on none */
const SUNNY_CLEAR_PCT = 30;
const SUNNY_OVERCAST_PCT = 90;

/**
 * How sunny the weather is, 0..1, from the total cloud cover in % (weather.ts): clear and few
 * clouds give 1, overcast 0. Unknown weather counts as clear (the same default the HUD shows).
 */
export function sunniness(cloudPct: number | undefined): number {
  if (cloudPct === undefined || !Number.isFinite(cloudPct)) return 1;
  return Math.max(0, Math.min(1, (SUNNY_OVERCAST_PCT - cloudPct) / (SUNNY_OVERCAST_PCT - SUNNY_CLEAR_PCT)));
}


/** the haze under a closed deck against the grey of its sky (a photograph of Fethiye under broken overcast: 121,131,140 at the horizon) */
const OVERCAST_HAZE = [0.8, 0.84, 0.9] as const;
/** a palette whose sky is the grey of a closed cloud deck by `under` (0..1), each colour at its own brightness */
export function overcastSky(p: PaletteParams, under: number): PaletteParams {
  const grey = (c: readonly [number, number, number]): [number, number, number] => {
    const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    return [c[0] + (0.98 * y - c[0]) * under, c[1] + (0.99 * y - c[1]) * under, c[2] + (1.03 * y - c[2]) * under];
  };
  // the haze under the deck: the far ground and the cloud's far edge, darker and bluer than the cloud overhead
  const haze = grey(p.horizon).map((v, i) => v * (1 + (OVERCAST_HAZE[i] - 1) * under)) as [number, number, number];
  const exposure = 1 - under;
  return {
    ...p, zenith: grey(p.zenith), skyMid: grey(p.skyMid), skyLow: grey(p.skyLow), horizon: haze, sunGlow: grey(p.sunGlow),
    clearDusk: (p.clearDusk ?? 0) * exposure,
    glow: p.glow * exposure, aureole: p.aureole * exposure, winterSun: (p.winterSun ?? 0) * exposure,
  };
}
/** a palette with its light and sky scaled by 1 + k (k < 0 darker) */
export function brighter(p: PaletteParams, k: number): PaletteParams {
  const m = (c: readonly [number, number, number]): [number, number, number] => [Math.min(255, c[0] * (1 + k)), Math.min(255, c[1] * (1 + k)), Math.min(255, c[2] * (1 + k))];
  return { ...p, lightMul: p.lightMul * (1 + k), zenith: m(p.zenith), skyMid: m(p.skyMid), skyLow: m(p.skyLow), horizon: m(p.horizon) };
}

/** the base ground's land (renderer drawSky): a muted green-olive, the common tone of Landsat land */
export const BASE_LAND = colour(88, 100, 64);

/** tree trunks: a bark brown */
export const TREE_TRUNK_RAMP = colour(96, 68, 44);

/**
 * The land palette in 8 bits per channel: the colours a Landsat-coloured terrain face is quantized
 * to (landsat-process.ts), so neighbouring tiles agree on colours at their seams. Not a hardware
 * limit: any colour may be drawn, this is only the terrain's own colour set.
 */
export const LAND_PALETTE_SIZE = 240;
export const LAND_PALETTE: RGB[] = LAND_PALETTE_6BIT.map(([r, g, b]) => [Math.round((r * 255) / 63), Math.round((g * 255) / 63), Math.round((b * 255) / 63)] as RGB);
if (LAND_PALETTE.length !== LAND_PALETTE_SIZE) throw new Error(`land palette: ${LAND_PALETTE.length} colours, expected ${LAND_PALETTE_SIZE}`);

/** nearest land palette entry */
export function nearestLand(r: number, g: number, b: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < LAND_PALETTE_SIZE; i++) {
    const [pr, pg, pb] = LAND_PALETTE[i];
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function hsv([r, g, b]: RGB): [number, number, number] {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx / 255];
}

/** a colour one would call green (hue 70°–170°, not grey, not black) */
export function isGreen(c: RGB): boolean {
  const [h, s, v] = hsv(c);
  return h >= 70 && h <= 170 && s >= 0.2 && v >= 0.12;
}

/** a colour that reads as open water in the imagery (clearly blue, not a bluish grey) */
export function isWater([r, g, b]: RGB): boolean {
  return b >= r + 40 && b >= g + 15;
}

/** a land palette colour that reads as open water */
export function isWaterLand(i: number): boolean {
  return isWater(LAND_PALETTE[i]);
}

/** a land palette colour one would call green */
export function isGreenLand(i: number): boolean {
  return isGreen(LAND_PALETTE[i]);
}
const GREEN_LAND = Array.from({ length: LAND_PALETTE_SIZE }, (_, i) => i).filter(isGreenLand);

/**
 * Foliage over the ground of a face colour: the colour itself when green, else the nearest green
 * land colour; glow and snow bits are kept. A material ramp stays as it is.
 */
export function greenColour(packed: number): number {
  if (isMaterial(packed)) return packed;
  const c = rgbOf(packed);
  if (isGreen(c)) return packed;
  let best = GREEN_LAND[0], bd = Infinity;
  for (const k of GREEN_LAND) {
    const [pr, pg, pb] = LAND_PALETTE[k];
    const d = (c[0] - pr) ** 2 + (c[1] - pg) ** 2 + (c[2] - pb) ** 2;
    if (d < bd) { bd = d; best = k; }
  }
  return ((packed & ~PAYLOAD_MASK) | colourOf(LAND_PALETTE[best])) >>> 0;
}

/**
 * Tree canopy from the air: darker and cooler than the open ground it grows on — shade inside the
 * crowns, and the blue-green of needles and leathery leaves. The aerial panorama of Fethiye has
 * its crowns at 46,62,48 from 0.6 km, whatever the dry ground between them.
 */
export const CANOPY = { RGB: [46, 64, 52] as RGB, SHARE: 0.6 } as const;

/** the canopy over a foliage face colour (greenColour): CANOPY.SHARE of the way to CANOPY.RGB; flags kept */
export function canopyColour(packed: number): number {
  if (isMaterial(packed)) return packed;
  const c = lerpRGB(rgbOf(packed), CANOPY.RGB, CANOPY.SHARE);
  return ((packed & ~PAYLOAD_MASK) | colourOf(c)) >>> 0;
}

/** Start and curvature of highlight compression for diffuse RGB paint. */
export const DIFFUSE_KNEE = 0.68;
export const DIFFUSE_ROLLOFF = 2.5;

/**
 * Shade of an RGB face colour at lighting step s (0..LIT_STEPS-1) before the time of day: the colour
 * is what the surface looks like under ordinary daylight, so it sits at ~3/4 of the lighting range;
 * full sun brightens it a little, the shadow side darkens it to about 40 %. The shader does the same.
 */
export function imageryShade(c: RGB, s: number): RGB {
  const k = 0.4 + (0.8 * s) / (LIT_STEPS - 1);
  const channel = (v: number) => {
    const excess = Math.max(0, v * k - 255 * DIFFUSE_KNEE);
    return v * k - excess + excess / (1 + DIFFUSE_ROLLOFF * excess / 255);
  };
  return [channel(c[0]), channel(c[1]), channel(c[2])];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRGB(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function lerpParams(a: PaletteParams, b: PaletteParams, t: number): PaletteParams {
  return {
    zenith: lerpRGB(a.zenith, b.zenith, t),
    horizon: lerpRGB(a.horizon, b.horizon, t),
    skyMid: lerpRGB(a.skyMid, b.skyMid, t),
    skyLow: lerpRGB(a.skyLow, b.skyLow, t),
    sunGlow: lerpRGB(a.sunGlow, b.sunGlow, t),
    glow: lerp(a.glow, b.glow, t),
    waterSky: lerp(a.waterSky, b.waterSky, t),
    aureole: lerp(a.aureole, b.aureole, t),
    lightMul: lerp(a.lightMul, b.lightMul, t),
    tint: lerpRGB(a.tint, b.tint, t),
    saturation: lerp(a.saturation, b.saturation, t),
  };
}

/** sun elevation from which the day palette is in full */
const DUSK_DAY_DEG = 12;
/** the haze's own dusk → day curve (the rest of the palette goes by k^1.5) */
const HAZE_EXP = 0.5;

/**
 * Palette keyframe for a sun elevation in degrees (Q7: day/dusk/night blend). `sunny` (0..1,
 * sunniness) blends both daylight and the evening sky toward their clear-weather colours.
 * `morning` (the sun rising): the low-sun keyframe is the cool DAWN instead of the violet DUSK.
 * `winter` (0..1, winterOf): the evening's low-sun keyframe moves to the blue hour of a winter in
 * the high latitudes (WINTER_DUSK), which also holds on longer under the horizon. In clear winter
 * weather the low sun warms the horizon and lights the snow at sunrise and sunset.
 */
export function paletteAt(sunElevationDeg: number, sunny = 0, morning = false, winter = 0): PaletteParams {
  if (sunElevationDeg <= -12 || (sunElevationDeg <= -8 && sunny <= 0)) return NIGHT;
  const clear = Math.max(0, Math.min(1, sunny));
  const winterAmount = Math.max(0, Math.min(1, winter));
  const high = smoothstep(45, 68, sunElevationDeg);
  const cold = winterAmount * (1 - smoothstep(18, 30, sunElevationDeg));
  const sunnyDay = lerpParams(SUNNY_LOW_DAY, SUNNY_DAY, smoothstep(14, 28, sunElevationDeg));
  const daylight = lerpParams(sunnyDay, HIGH_SUN, Math.max(high, 0.7 * cold));
  // Less yellow in winter highlights, while the shaded slopes still take the blue of the dome.
  daylight.tint = lerpRGB(daylight.tint, [0.95, 0.99, 1.07], cold);
  const day = clear > 0 ? lerpParams(DAY, daylight, clear) : DAY;
  const w = morning ? 0 : winterAmount;
  if (sunElevationDeg >= DUSK_DAY_DEG) return day;
  const evening = morning ? 0 : clear * smoothstep(-4, -1, sunElevationDeg);
  const dusk = evening > 0 ? lerpParams(DUSK, CLEAR_DUSK, evening) : DUSK;
  const low = morning ? DAWN : w > 0 ? lerpParams(dusk, WINTER_DUSK, w) : dusk;
  const clearDusk = evening * (1 - w) * (1 - smoothstep(0, DUSK_DAY_DEG, sunElevationDeg));
  if (sunElevationDeg < 0) {
    const k = Math.max(0, (sunElevationDeg + 8) / 8);
    const base = lerpParams(NIGHT, low, w > 0 ? lerp(k, k ** WINTER_DUSK_HOLD, w) : k);
    // A bright horizon can persist after direct sunlight has left the ground.
    // Separate its colour trajectory from the illumination of diffuse surfaces.
    const twilight = morning ? { ...BLUE_HOUR, skyLow: DAWN.skyLow } : BLUE_HOUR;
    const belt = lerpParams(NIGHT, twilight, smoothstep(-12, -6, sunElevationDeg));
    const sunset = morning ? DAWN : lerpParams(CLEAR_DUSK, WINTER_DUSK, w);
    const sky = lerpParams(belt, sunset, smoothstep(-6, 0, sunElevationDeg));
    const p = lerpParams(base, sky, clear * smoothstep(0.8, 2.5, -sunElevationDeg));
    const ground = sunElevationDeg < -6 ? belt.lightMul
      : lerp(BLUE_HOUR.lightMul, low.lightMul, (sunElevationDeg + 6) / 6);
    p.lightMul = lerp(base.lightMul, ground, clear * smoothstep(0.8, 3, -sunElevationDeg));
    return withLowSunSky(p, sunElevationDeg, clear, clearDusk);
  }
  // the low-sun colours hold while the sun is low and give way to the day faster as it climbs
  const k = sunElevationDeg / DUSK_DAY_DEG;
  const p = lerpParams(low, day, k ** 1.5);
  // Diffuse light on the ground builds faster than the zenith reaches its daytime colour.
  p.lightMul = lerp(p.lightMul, lerp(low.lightMul, day.lightMul, Math.sqrt(k)), clear * (1 - w) * smoothstep(0, 2, sunElevationDeg));
  // the haze turns to the day's earlier than the sky above it, so the two never meet in one
  // colour on the way (the dusk haze is darker than the sky band over it, the day's lighter)
  p.horizon = lerpRGB(low.horizon, day.horizon, k ** HAZE_EXP);
  const winterSun = clear * winterAmount
    * smoothstep(0, 3, sunElevationDeg) * (1 - smoothstep(6, DUSK_DAY_DEG, sunElevationDeg));
  const sky = winterSun > 0 ? { ...lerpParams(p, WINTER_LOW_SUN, winterSun), winterSun } : p;
  return withLowSunSky(sky, sunElevationDeg, clear, clearDusk);
}

/** saturation k about the colour's own luminance (k = 1: unchanged), clamped to 0..255 */
export function saturate(c: RGB, k: number): RGB {
  if (k === 1) return c;
  const y = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const f = (v: number) => Math.max(0, Math.min(255, y + (v - y) * k));
  return [f(c[0]), f(c[1]), f(c[2])];
}

/**
 * A filter colour over a base colour in soft-light mode (W3C compositing): each channel of the
 * filter above mid grey lightens the base, below it darkens, so the base keeps its own contrast.
 * `strength` 0..1 lerps from the base to the full blend.
 */
export function softLight(base: RGB, filter: RGB, strength = 1): RGB {
  const ch = (b255: number, s255: number): number => {
    const b = b255 / 255, s = s255 / 255;
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    const r = s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * (d - b);
    return (b + (r - b) * strength) * 255;
  };
  return [ch(base[0], filter[0]), ch(base[1], filter[1]), ch(base[2], filter[2])];
}

/** W3C compositing blend modes (CSS mix-blend-mode names) */
export const BLEND_MODES = [
  'normal', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light', 'darken', 'lighten',
  'color-dodge', 'color-burn', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

type Ch = (b: number, s: number) => number;
const screenCh: Ch = (b, s) => b + s - b * s;
const hardLightCh: Ch = (b, s) => (s <= 0.5 ? b * 2 * s : screenCh(b, 2 * s - 1));
const SEPARABLE: Partial<Record<BlendMode, Ch>> = {
  normal: (_b, s) => s,
  multiply: (b, s) => b * s,
  screen: screenCh,
  overlay: (b, s) => hardLightCh(s, b),
  'hard-light': hardLightCh,
  darken: Math.min,
  lighten: Math.max,
  'color-dodge': (b, s) => (b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
  'color-burn': (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
};

type V3 = [number, number, number];
const lum = (c: V3) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
const sat = (c: V3) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
function clipColour(c: V3): V3 {
  const l = lum(c), n = Math.min(c[0], c[1], c[2]), x = Math.max(c[0], c[1], c[2]);
  let o = c;
  if (n < 0) o = o.map((v) => l + ((v - l) * l) / (l - n)) as V3;
  if (x > 1) o = o.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as V3;
  return o;
}
const setLum = (c: V3, l: number): V3 => {
  const d = l - lum(c);
  return clipColour([c[0] + d, c[1] + d, c[2] + d]);
};
function setSat(c: V3, s: number): V3 {
  const x = Math.max(...c), n = Math.min(...c);
  return c.map((v) => (x > n ? ((v - n) * s) / (x - n) : 0)) as V3;
}

/**
 * A colour over a base colour in a W3C blend mode; `strength` 0..1 lerps from the base to the full
 * blend. 'soft-light' is softLight exactly.
 */
export function blend(base: RGB, top: RGB, mode: BlendMode, strength = 1): RGB {
  if (mode === 'soft-light') return softLight(base, top, strength);
  const b: V3 = [base[0] / 255, base[1] / 255, base[2] / 255];
  const s: V3 = [top[0] / 255, top[1] / 255, top[2] / 255];
  const ch = SEPARABLE[mode];
  let r: V3;
  if (ch) r = [ch(b[0], s[0]), ch(b[1], s[1]), ch(b[2], s[2])];
  else if (mode === 'hue') r = setLum(setSat(s, sat(b)), lum(b));
  else if (mode === 'saturation') r = setLum(setSat(b, sat(s)), lum(b));
  else if (mode === 'color') r = setLum(s, lum(b));
  else r = setLum(b, lum(s)); // luminosity
  const k = Math.max(0, Math.min(1, strength));
  return [0, 1, 2].map((i) => (b[i] + (r[i] - b[i]) * k) * 255) as unknown as RGB;
}

function scaleRGB(c: RGB, p: PaletteParams): RGB {
  const s = saturate(c, p.saturation);
  return [s[0] * p.lightMul * p.tint[0], s[1] * p.lightMul * p.tint[1], s[2] * p.lightMul * p.tint[2]];
}

function writeEntry(lut: Uint8Array, index: number, c: RGB): void {
  lut[index * 4 + 0] = Math.max(0, Math.min(255, Math.round(c[0])));
  lut[index * 4 + 1] = Math.max(0, Math.min(255, Math.round(c[1])));
  lut[index * 4 + 2] = Math.max(0, Math.min(255, Math.round(c[2])));
  lut[index * 4 + 3] = 255;
}

/**
 * Lighting of RGB face colours, as shader uniforms (renderer.beginFrame): per glow level 0..7 the
 * light multiplier (lightMul × tint of that level's palette), and the haze colour fog runs into.
 */
export interface LightUniforms {
  /** 8 × rgb */
  levels: Float32Array;
  /** rgb 0..1 */
  haze: Float32Array;
  /** colour saturation of lit surfaces (PaletteParams.saturation) */
  saturation: number;
  /** sky glow toward the sun, 0..1 (PaletteParams.glow, SKY_FS) */
  sunGlow: number;
  /** the day's aureole round the sun, 0..1 (PaletteParams.aureole, shaders.ts aureoleAt) */
  aureole: number;
  /** strength of the clear winter low sun (PaletteParams.winterSun) */
  winterSun: number;
  clearDusk: number;
  /**
   * the water surface (GLITTER_GLSL, WATER_GLSL): [0] the dusk look's strength 0..1 (the sky glow:
   * the glitter path and reflected sky), [1..3] rgb 0..1 of the glitter's core
   * (next to the sun's line, also the glints' colour) and [4..6] of its edges, [7] 1 open water,
   * 0 frozen (no waves, glints or dusk look)
   */
  glitter: Float32Array;
  /** skylight (SUNLIGHT_GLSL uSky): rgb its hue (luminance 1), a its share of a face's light 0..1 */
  sky: Float32Array;
  /**
   * direct light (SUNLIGHT_GLSL uDirect): x the sun's strength through the weather 0..1, y the
   * moon's (its elevation and phase, set per frame by the caller, 0 by default), z how much the
   * light's colour tints faces 0..1, w the gain on the sun's direct light (SUN_GAIN)
   */
  direct: Float32Array;
}

/** the skylight's share of a face's light under a clear sky and under overcast */
const AMBIENT_CLEAR = 0.3;
const AMBIENT_OVERCAST = 0.55;
const AMBIENT_WINTER_SUN = 0.2;
/** how far the light's colour tints faces (1: the full colour of the sun and the sky) */
const LIGHT_TINT = 0.7;
/** gain on the sun's direct light on faces (SUNLIGHT_GLSL uDirect.w): above 1 the lit sides come out brighter */
const SUN_GAIN = 1.35;
const WINTER_SUN_GAIN = 2.45;
const LUMA: RGB = [0.299, 0.587, 0.114];
const luma = (c: RGB): number => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
/**
 * how much of the sky's own hue the skylight keeps (the rest white): the drawn sky is far more
 * saturated than the light it sheds, which also bounces off the ground and the air
 */
export const SKYLIGHT_HUE = 0.3;
/** the cloud colour under an overcast sky (clouds.ts CLOUD_RGB), the skylight's source there */
const OVERCAST_RGB: RGB = [242, 244, 247];

/**
 * The skylight's hue (luminance 1): what lights a face in shade, turned away from the sun or in a
 * cast shadow. It comes from the sky over it — the drawn zenith and the band half-way down (the
 * part of the dome a shaded face sees), blue by day and at clear sunset — and, as the cover closes,
 * from the clouds: under overcast the shade takes the cloud deck's plain grey.
 * `overcast` 0..1 (1 − sunniness); `cloud` the clouds' colour.
 */
export function skylightHue(p: PaletteParams, overcast: number, cloud: RGB = OVERCAST_RGB): RGB {
  const dome: RGB = [0, 1, 2].map((i) => (2 * p.zenith[i] + p.skyMid[i]) / 3) as unknown as RGB;
  const k = Math.max(0, Math.min(1, overcast));
  const src = lerpRGB(dome, cloud, k);
  const y = Math.max(luma(src), 1e-3);
  return src.map((v) => 1 + SKYLIGHT_HUE * (v / y - 1)) as unknown as RGB;
}

/**
 * `sunny` (0..1, sunniness): a clear sky gives hard sunlight and dark shade, overcast soft even
 * light, mostly from the sky. `cloud`: the clouds' colour, the shade's hue under overcast.
 */
export function lightUniforms(p: PaletteParams, sunny = 1, cloud: RGB = OVERCAST_RGB): LightUniforms {
  const levels = new Float32Array((GLOW_LEVELS + 1) * 3);
  for (let k = 0; k <= GLOW_LEVELS; k++) {
    const q = k === 0 ? p : glowParams(p, k);
    for (let i = 0; i < 3; i++) levels[k * 3 + i] = q.lightMul * q.tint[i];
  }
  const clear = Math.max(0, Math.min(1, sunny));
  const winterSun = p.winterSun ?? 0;
  const hue = skylightHue(p, 1 - clear, cloud);
  const y = luma(hue);
  const ambient = lerp(lerp(AMBIENT_OVERCAST, AMBIENT_CLEAR, clear), AMBIENT_WINTER_SUN, winterSun);
  return {
    levels, haze: Float32Array.from(p.horizon, (v) => v / 255), saturation: p.saturation, sunGlow: p.glow, aureole: p.aureole, winterSun, clearDusk: p.clearDusk ?? 0, glitter: glitterOf(p),
    sky: Float32Array.from([hue[0] / y, hue[1] / y, hue[2] / y, ambient]),
    direct: Float32Array.from([clear, 0, LIGHT_TINT, lerp(SUN_GAIN, WINTER_SUN_GAIN, winterSun)]),
  };
}

/**
 * Optical depth of the clear air toward the zenith from sea level at red, green and blue
 * (Rayleigh + a little haze): low sunlight crosses more air, loses its blue and green first and
 * turns yellow, orange, then red (SUNLIGHT_GLSL).
 */
export const SUN_TAU: RGB = [0.08, 0.14, 0.26];
/** scale height of the air, m: the air mass above a point falls off with its height */
const AIR_SCALE_H = 8000;
const EARTH_R = 6371000;

/**
 * Sunlight reaching a point `heightM` above sea level while the sun stands `sinElev` (sine of its
 * elevation over the sea-level horizon) — the CPU mirror of SUNLIGHT_GLSL sunlightAt. A raised
 * point sees over the curve of the Earth (the horizon dips by sqrt(2h/R)), so peaks and clouds
 * keep the low red sun a while after the ground below has lost it, and crosses less air.
 * rgb: its colour, 0..1, the strongest channel 1 (white with the sun high); strength 0..1.
 */
export function sunlight(sinElev: number, heightM = 0): { rgb: RGB; strength: number } {
  const h = Math.max(0, heightM);
  const e = Math.asin(Math.max(-1, Math.min(1, sinElev))) + Math.sqrt((2 * h) / EARTH_R);
  const vis = smoothstep(-0.01, 0.02, e);
  if (vis <= 0) return { rgb: [1, 1, 1], strength: 0 };
  const ed = Math.max((e * 180) / Math.PI, -0.5);
  // Kasten & Young (1989) air mass, thinned with the height
  const m = (1 / (Math.sin((ed * Math.PI) / 180) + 0.50572 * (ed + 6.07995) ** -1.6364)) * Math.exp(-h / AIR_SCALE_H);
  const t = SUN_TAU.map((tau) => Math.exp(-tau * Math.max(m - 1, 0))) as unknown as RGB;
  return { rgb: [1, t[1] / t[0], t[2] / t[0]], strength: vis * (0.8 + 0.2 * luma(t)) };
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** glitter colours: a pale gold core lit by the sun's glow, edges between the glow and the mid sky */
function glitterOf(p: PaletteParams): Float32Array {
  const core = lerpRGB(p.sunGlow, [255, 246, 176], 0.6);
  const edge = lerpRGB(p.sunGlow, p.skyMid, 0.5);
  return Float32Array.from([p.glow, ...core.map((v) => v / 255), ...edge.map((v) => v / 255), 1]);
}

/** the crash flash: everything white */
export const FLASH_LIGHT: LightUniforms = {
  levels: new Float32Array((GLOW_LEVELS + 1) * 3).fill(1000),
  haze: new Float32Array([1, 1, 1]),
  saturation: 1,
  sunGlow: 0,
  aureole: 0,
  winterSun: 0,
  clearDusk: 0,
  glitter: new Float32Array(8),
  sky: new Float32Array([1, 1, 1, 1]),
  direct: new Float32Array(4),
};

/**
 * Colour of an RGB face colour at step s (0..15: lighting 0..11, fog 12..15) and glow level k,
 * 0..255 per channel: the CPU mirror of shadeColour in the shaders.
 */
export function shadeColour(c: RGB, s: number, p: PaletteParams, k = 0): RGB {
  const q = k === 0 ? p : glowParams(p, k);
  const lit = (t: number) => scaleRGB(imageryShade(c, t), q);
  if (s <= LIT_STEPS - 1) return lit(s);
  return lerpRGB(lit(LIT_STEPS - 1), p.horizon, (s - LIT_STEPS + 1) / (RAMP_STEPS - LIT_STEPS));
}

/** The brick ramp is unused by overlay geometry. Its overlay slots hold the menu inks. */
const MENU_BASE = MAT.BRICK * RAMP_STEPS;
export const MENU = {
  paper: MENU_BASE, panel: MENU_BASE + 1, control: MENU_BASE + 2, line: MENU_BASE + 3,
  selected: MENU_BASE + 4, muted: MENU_BASE + 5, text: MENU_BASE + 6,
  peach: MENU_BASE + 7, lavender: MENU_BASE + 8,
  water: MENU_BASE + 9, shore: MENU_BASE + 10, plain: MENU_BASE + 11, forest: MENU_BASE + 12,
  hill: MENU_BASE + 13, ridge: MENU_BASE + 14, summit: MENU_BASE + 15,
} as const;
const MENU_INKS: Record<number, RGB> = {
  [MENU.paper]: [27, 22, 37], [MENU.panel]: [39, 31, 51], [MENU.control]: [51, 42, 63],
  [MENU.line]: [88, 71, 99], [MENU.selected]: [81, 61, 92], [MENU.muted]: [192, 173, 195],
  [MENU.text]: [255, 241, 220], [MENU.peach]: [255, 183, 136], [MENU.lavender]: [221, 195, 230],
  [MENU.water]: [58, 62, 97], [MENU.shore]: [83, 83, 116], [MENU.plain]: [91, 79, 104],
  [MENU.forest]: [72, 61, 84], [MENU.hill]: [128, 102, 122], [MENU.ridge]: [169, 134, 143],
  [MENU.summit]: [225, 193, 176],
};

/**
 * Builds the RGBA LUT: the plain palette (LUT_SIZE entries), then one street-lit copy per glow level.
 * Material ramps: steps 0..11 dark→light (lighting), 12..15 light→haze (fog).
 * The haze end equals the sky horizon color so fogged geometry meets the sky.
 */
export function buildLUT(p: PaletteParams): Uint8Array {
  const lut = new Uint8Array(LUT_ENTRIES * 4);
  buildPlainLUT(lut, p);
  for (let k = 1; k <= GLOW_LEVELS; k++) buildPlainLUT(lut.subarray(k * LUT_SIZE * 4, (k + 1) * LUT_SIZE * 4), glowParams(p, k));
  for (const [i, c] of LIGHT_COLORS) writeEntry(lut, i, c);
  // overlay row: row 0 as it is (sky-coloured panels, HUD), material ramps (map colours) by day
  const overlay = lut.subarray(OVERLAY_LUT_BASE * 4);
  overlay.set(lut.subarray(0, 256 * 4));
  const day = new Uint8Array(LUT_SIZE * 4);
  buildPlainLUT(day, DAY);
  overlay.set(day.subarray(0, MATERIALS.length * RAMP_STEPS * 4));
  for (const [index, rgb] of Object.entries(MENU_INKS)) writeEntry(overlay, Number(index), rgb);
  return lut;
}

/** palette of glow level k: the scene under street light, never darker than the sky gives */
export function glowParams(p: PaletteParams, k: number): PaletteParams {
  const mul = GLOW_MUL_MIN + ((GLOW_MUL_MAX - GLOW_MUL_MIN) * (k - 1)) / (GLOW_LEVELS - 1);
  if (p.lightMul >= mul) return p;
  return { ...p, lightMul: mul, tint: lerpRGB(GLOW_TINT, p.tint, p.lightMul / mul) };
}

function buildPlainLUT(lut: Uint8Array, p: PaletteParams): void {
  const haze = p.horizon;
  const writeMaterial = (ramp: number, m: MaterialRamp, mirror = 0): void => {
    let dark = scaleRGB(m.dark, p);
    let light = scaleRGB(m.light, p);
    if (mirror > 0) {
      // open water mirrors the sky: dark toward the zenith, light toward the pink half-way band
      dark = lerpRGB(dark, lerpRGB([0, 0, 0], p.zenith, WATER_MIRROR_DARK), mirror);
      light = lerpRGB(light, lerpRGB([0, 0, 0], p.skyMid, WATER_MIRROR_LIGHT), mirror);
    }
    for (let s = 0; s < RAMP_STEPS; s++) {
      const c =
        s < LIT_STEPS
          ? lerpRGB(dark, light, s / (LIT_STEPS - 1))
          : lerpRGB(light, haze, (s - LIT_STEPS + 1) / (RAMP_STEPS - LIT_STEPS));
      writeEntry(lut, ramp * RAMP_STEPS + s, c);
    }
  };

  for (let r = 0; r < MATERIALS.length; r++) writeMaterial(r, MATERIALS[r], r === WATER_INDEX ? p.waterSky : 0);

  for (let s = 0; s < RAMP_STEPS; s++) {
    writeEntry(lut, MAT.SKY * RAMP_STEPS + s, skyColour(p, s));
    writeEntry(lut, MAT.SKY_GLOW * RAMP_STEPS + s, skyGlowColour(p, s));
  }
  for (const [ramp, m] of [
    [MAT.EMISSIVE, EMISSIVE],
    [MAT.HUD_GREEN, HUD_GREEN],
    [MAT.HUD_AMBER, HUD_AMBER],
  ] as const) {
    for (let s = 0; s < RAMP_STEPS; s++) {
      writeEntry(lut, ramp * RAMP_STEPS + s, lerpRGB(m.dark, m.light, s / (RAMP_STEPS - 1)));
    }
  }
  writeMaterial(MAT.SEA, MATERIALS[WATER_INDEX], p.waterSky);
  writeMaterial(MAT.POOL, { dark: [14, 72, 94], light: [62, 196, 214] });
  // Weathered aggregate and pale cement retain diffuse skylight at grazing sun.
  writeMaterial(MAT.AIRFIELD_ASPHALT, { dark: [76, 73, 70], light: [132, 129, 125] });
  writeMaterial(MAT.AIRFIELD_CONCRETE, { dark: [144, 141, 133], light: [213, 210, 196] });
  writeMaterial(MAT.ICE, ICE);
  writeMaterial(MAT.SEA_ICE, SEA_STEEL);
  writeMaterial(MAT.GLACIER, GLACIER);
  writeMaterial(MAT.PISTE, PISTE);
  writeMaterial(MAT.TRAIL, TRAIL_SNOW);
  GROUND_SURFACE_NAMES.forEach((name, i) => {
    const [r, g, b] = GROUND_SURFACE_RGB[name];
    // Tagged and inferred asphalt meet on the same roads.
    writeMaterial(GROUND_SURFACE_START + i, name === 'asphalt' ? MATERIALS[MAT.ASPHALT]
      : { light: [r, g, b], dark: [r * 0.5, g * 0.5, b * 0.5] });
  });

  const bloom = p.tulipBloom ?? 1;
  TULIP_MATERIALS.forEach((id, i) => {
    const [r, g, b] = TULIP_PETALS[i];
    const light = lerpRGB([152, 140, 106], [r, g, b], bloom);
    const dark = lerpRGB([75, 72, 53], [r * 0.48, g * 0.50, b * 0.52], bloom);
    writeMaterial(id, { dark, light });
  });
}

/** water mirroring the sky: brightness of the mirrored zenith (dark end) and half-way band (light end) */
const WATER_MIRROR_DARK = 0.5;
const WATER_MIRROR_LIGHT = 0.85;

/** the sky gradient interpolates steps 0..SKY_BANDS-1 of the sky ramps */
export const SKY_BANDS = 9;

/**
 * Sky ramp step s: the drawn bands 0..8 run zenith → skyMid (band 4) → skyLow (band 8); further
 * steps toward the horizon haze, which step 15 is (fog runs into it). Steps 9..14 are overwritten
 * by the fixed light colours (LIGHT).
 */
export function skyColour(p: PaletteParams, s: number): RGB {
  const mid = (SKY_BANDS - 1) / 2;
  if (s <= mid) return lerpRGB(p.zenith, p.skyMid, s / mid);
  if (s <= SKY_BANDS - 1) return lerpRGB(p.skyMid, p.skyLow, (s - mid) / mid);
  return lerpRGB(p.skyLow, p.horizon, (s - SKY_BANDS + 1) / (RAMP_STEPS - SKY_BANDS));
}

/** the sky toward a low sun, step s: zenith → skyLow (band 4) → sunGlow (band 8) */
export function skyGlowColour(p: PaletteParams, s: number): RGB {
  const mid = (SKY_BANDS - 1) / 2;
  if (s <= mid) return lerpRGB(p.zenith, p.skyLow, s / mid);
  // Bias the outer rings toward peach before they blend with a blue sky. Mixing
  // the cyan horizon into orange twice would leave a grey-green band.
  const t = Math.min(1, (s - mid) / mid);
  const cool = smoothstep(0, 65, p.skyLow[2] - p.skyLow[0]);
  const edge = lerpRGB(p.skyLow, [255, 190, 170], cool);
  return lerpRGB(edge, p.sunGlow, t);
}

/**
 * Fixed light colours kept in the tail of the sky ramp (the sky shader uses steps 0..8 only).
 * They are written unscaled, so they glow the same by day and by night.
 */
export const LIGHT = {
  WINDOW_YELLOW: MAT.SKY * RAMP_STEPS + 10,
  WINDOW_WHITE: MAT.SKY * RAMP_STEPS + 11,
  RED: MAT.SKY * RAMP_STEPS + 12,
  WINDOW_FIXED: MAT.SKY * RAMP_STEPS + 13,
  /** The visible disc stays nearly white even at the horizon (applySunColors). */
  SUN: MAT.SKY * RAMP_STEPS + 14,
  /** blue taxiway edge lights (kept apart from the water ramp, which turns to ice in frost) */
  TAXI_BLUE: MAT.SKY * RAMP_STEPS + 9,
  /** street lighting: lamp heads and far lit roads at night (sodium orange); a free step of the HUD amber ramp (3, 11, 13 are used) */
  STREET: MAT.HUD_AMBER * RAMP_STEPS + 14,
  /** the charted colours of lighthouses and the sea's lights (lighthouse-mesher), SEA_WHITE … SEA_ORANGE */
  SEA_WHITE: MAT.SEA_LIGHT * RAMP_STEPS,
  SEA_RED: MAT.SEA_LIGHT * RAMP_STEPS + 1,
  SEA_GREEN: MAT.SEA_LIGHT * RAMP_STEPS + 2,
  SEA_YELLOW: MAT.SEA_LIGHT * RAMP_STEPS + 3,
  SEA_BLUE: MAT.SEA_LIGHT * RAMP_STEPS + 4,
  SEA_ORANGE: MAT.SEA_LIGHT * RAMP_STEPS + 5,
} as const;
/**
 * Windows of the near buildings (building-mesher wall attributes, drawn in WORLD_FS): a slot every
 * SPACING_M along each wall on every FLOOR_M floor; at night litShare(hour) of them lit (LIT_SHARE at
 * the evening peak), in the WINDOW_LIGHT colours (YELLOW_SHARE picks the far dot's LUT colour; the dots follow the
 * same share). Hospitals and supermarkets (FACADE_ALL_NIGHT) keep ALL_NIGHT_SHARE lit.
 */
export const WINDOWS = {
  SPACING_M: 4,
  FLOOR_M: 3,
  /** a wall lower than this, or an edge shorter, has no windows */
  MIN_WALL_M: 2.5,
  MIN_EDGE_M: 2.5,
  LIT_SHARE: 0.45,
  YELLOW_SHARE: 0.7,
  ALL_NIGHT_SHARE: 0.6,
  /** the windows are half on as the sun crosses this, degrees (main.ts lightsOn: the street lamps) */
  ON_ELEVATION_DEG: 2,
  /** and come on over this many hours either side of it (windowsOn) */
  ON_RAMP_H: 1,
  /** the sun's climb or fall is taken as at least this, degrees an hour (a polar sun skims the horizon) */
  ON_MIN_RATE_DEG_H: 1,
} as const;
/**
 * Colours of lit windows (sRGB), shared by the near facades (WORLD_FS) and the far building dots
 * (POINTS_VS). Most lit windows are lamps of a random colour temperature between KELVIN_MIN and
 * KELVIN_MAX (kelvinRgb); a few are rare colours, RARE_SHARE each: saturated yellow, orange, pale
 * blue and pale green. GROW_SHARE of all windows (1 in 2000) hold grow lamps: red-violet, lit all
 * night whatever the hour. Known non-residential uses share a warm-white tint at several intensities.
 * Lit windows dim with distance from the eye: FADE_MIN + (1 − FADE_MIN) / (1 + d / FADE_HALF_M).
 */
export const WINDOW_LIGHT = {
  KELVIN_MIN: 2700,
  KELVIN_MAX: 5000,
  KELVIN_COOL_MIN: 4000,
  FIXED: [246, 241, 229] as RGB,
  FIXED_INTENSITIES: [0.24, 0.44, 0.7, 1],
  /** Keep the levels distinct on HDR displays with modest headroom. */
  FIXED_HDR_GAIN: 3,
  YELLOW: [255, 204, 72] as RGB,
  ORANGE: [255, 146, 52] as RGB,
  BLUE: [178, 200, 238] as RGB,
  GREEN: [190, 228, 192] as RGB,
  GROW: [222, 44, 200] as RGB,
  RARE_SHARE: 0.04,
  GROW_SHARE: 0.0005,
  FADE_HALF_M: 2500,
  FADE_MIN: 0.3,
} as const;
/** rare window colours in the order windowLightColour picks them */
const RARE_WINDOW_COLOURS = [WINDOW_LIGHT.YELLOW, WINDOW_LIGHT.ORANGE, WINDOW_LIGHT.BLUE, WINDOW_LIGHT.GREEN];
/**
 * sRGB 0..255 of a black body at `k` kelvin, 1000-6600 K (the usual fit of Mitchell Charity's table):
 * 2700 K a warm incandescent (255, 167, 87), 5000 K near white (255, 228, 206). Mirrored in GLSL.
 */
export function kelvinRgb(k: number): RGB {
  const t = k / 100;
  const g = 99.4708025861 * Math.log(t) - 161.1195681661;
  const b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = (v: number) => Math.max(0, Math.min(255, v));
  return [255, c(g), c(b)];
}
/**
 * Far lit windows (building-mesher buildingNightLights, POINTS_VS): beyond the buildings' radius (the
 * detailed tiles' far buildings, and the far OSM ring) a building's windows are dots, one per facade cell CELL_M wide and CELL_M × CELL_ASPECT high (8 × 6 m:
 * two window slots by two floors; FAR_RING_SCALE times that in the far OSM ring). The dot is sized
 * like a pane at either LOD. Its chance of lighting accounts for the area of its cell, so a coarser
 * grid carries the same mean light. Far-side dots can land on the same pixels as near-side dots.
 */
export const FAR_WINDOWS = {
  CELL_M: 8,
  CELL_ASPECT: 0.75,
  FAR_RING_SCALE: 2,
  PANE_FILL: 0.72,
  /** The screen footprint represents a pane, independently of the facade cell it samples. */
  PANE_M: 2,
  /** the dot sits this far out of its wall */
  OUT_M: 0.3,
  /** A dot is never drawn larger than this (framebuffer pixels). */
  MAX_PX: 32,
  /**
   * No walls hide the far dots, so a dot is lit less the more buildings likely stand in front of
   * it: × 1 / (1 + L / FREE_PATH_M), L the run of its view ray through the CANOPY_M of buildings
   * round it — about one visible cell per pixel, as on the near facades, however low the view.
   */
  CANOPY_M: 25,
  FREE_PATH_M: 100,
} as const;
export const FAR_WINDOW_LIT_FACTOR = FAR_WINDOWS.PANE_FILL / 2;
/**
 * Far street lamps, where the buildings are dots and hide nothing (OsmManager.draw): a lamp is seen
 * with the chance 1 / (1 + L / FAR_LAMP_FREE_PATH_M), L the run of its view ray through the
 * FAR_WINDOWS.CANOPY_M of buildings round it — as the far window dots, over a longer free path: a
 * lamp stands in the street's gap, not on a wall. Fitted to the light the same ring had with the
 * buildings' bodies drawn (central Moscow from 600 m by night).
 */
export const FAR_LAMP_FREE_PATH_M = 250;
/** brightness of a lit window seen from `d` metres (WINDOW_LIGHT.FADE_*), 1 at the eye */
export function windowFade(d: number): number {
  return WINDOW_LIGHT.FADE_MIN + (1 - WINDOW_LIGHT.FADE_MIN) / (1 + Math.max(0, d) / WINDOW_LIGHT.FADE_HALF_M);
}
/**
 * The colour of a lit window from its hash `t` (0..1): the rare colours first (RARE_SHARE each), the
 * rest a colour temperature from `kMin` to KELVIN_MAX along the remaining hash.
 */
export function windowLightColour(t: number, kMin: number = WINDOW_LIGHT.KELVIN_MIN): RGB {
  const rare = WINDOW_LIGHT.RARE_SHARE;
  const i = Math.floor(t / rare);
  if (i < RARE_WINDOW_COLOURS.length) return RARE_WINDOW_COLOURS[i];
  const u = (t - rare * RARE_WINDOW_COLOURS.length) / (1 - rare * RARE_WINDOW_COLOURS.length);
  return kelvinRgb(kMin + u * (WINDOW_LIGHT.KELVIN_MAX - kMin));
}
/**
 * Street lamps (osm-mesher placeLamps): a row of lamps shares one colour temperature, KELVIN_MIN to
 * KELVIN_MAX of WINDOW_LIGHT by the last byte of a hash of its row's key (streetLampKey: the
 * street's name), so the lamps of a street match in every tile it crosses. A lamp's point value is
 * BASE + that byte (above every LUT index; POINTS_VS turns it into kelvinRgb and lets it shine).
 */
export const STREET_LAMP = { BASE: 1 << 20, LEVELS: 256, ELEVATED: 1 << 8, WHITE: 1 << 9, FADE_START_SHARE: 0.35 } as const;
/** FNV-1a of a string's UTF-16 code units, its last byte */
export function lastHashByte(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return h & 255;
}
/** the point value of a street lamp in the row of `key` */
export function streetLampValue(key: string): number {
  return STREET_LAMP.BASE + lastHashByte(key);
}
/** the colour of a street lamp of point value `value` (streetLampValue), as POINTS_VS draws it */
export function streetLampRgb(value: number): RGB {
  const u = (value & (STREET_LAMP.LEVELS - 1)) / (STREET_LAMP.LEVELS - 1);
  return kelvinRgb(WINDOW_LIGHT.KELVIN_MIN + u * (WINDOW_LIGHT.KELVIN_MAX - WINDOW_LIGHT.KELVIN_MIN));
}
/**
 * The share of windows lit by the local solar hour: [hour, share] keys, eased between them and round
 * midnight: the evening peak 19-21 h, a few left at 1 h, the fewest before dawn, people up at 7-8 h.
 */
const LIT_KEYS: [number, number][] = [
  [1, 0.12], [4.5, 0.03], [6.5, 0.08], [8, 0.3], [12, 0.15], [17, 0.3], [19, WINDOWS.LIT_SHARE], [21, WINDOWS.LIT_SHARE],
];
export function litShare(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  const n = LIT_KEYS.length;
  for (let i = 0; i < n; i++) {
    const [h0, s0] = LIT_KEYS[i];
    const [h1raw, s1] = LIT_KEYS[(i + 1) % n];
    const h1 = h1raw <= h0 ? h1raw + 24 : h1raw;
    const t = h >= h0 ? h : h + 24;
    if (t >= h0 && t <= h1) {
      const x = (t - h0) / (h1 - h0);
      return s0 + (s1 - s0) * x * x * (3 - 2 * x);
    }
  }
  return WINDOWS.LIT_SHARE;
}
/**
 * How far the windows are on, 0..1: none an ON_RAMP_H before the sun crosses ON_ELEVATION_DEG, half
 * as it does, all an ON_RAMP_H after (eased), at dusk and, the other way round, at dawn. The hours
 * from the crossing are its elevation's distance from ON_ELEVATION_DEG over its rate now
 * (`rateDegH`, degrees an hour: < 0 setting), so the ramp lasts about as long at any latitude.
 * Multiplies litShare(hour); the hospitals' ALL_NIGHT_SHARE and the grow lamps follow it too.
 */
export function windowsOn(elevationDeg: number, rateDegH: number): number {
  const hoursIn = (WINDOWS.ON_ELEVATION_DEG - elevationDeg) / Math.max(Math.abs(rateDegH), WINDOWS.ON_MIN_RATE_DEG_H);
  const x = Math.max(0, Math.min(1, (hoursIn + WINDOWS.ON_RAMP_H) / (2 * WINDOWS.ON_RAMP_H)));
  return x * x * (3 - 2 * x);
}
/** the local solar hour at a longitude (no time zones: noon is when the sun is due south) */
export function solarHour(time: Date, lonDeg: number): number {
  const utc = time.getUTCHours() + time.getUTCMinutes() / 60 + time.getUTCSeconds() / 3600;
  return (((utc + lonDeg / 15) % 24) + 24) % 24;
}
/** facade styles of a wall edge (WORLD_FS windowAt): plain windows, glazed or open balconies */
export const FACADE = { WINDOWS: 0, GLAZED_BALCONIES: 1, OPEN_BALCONIES: 2, OPEN_DECKS: 3 } as const;
/**
 * The open decks of a multi-storey car park (FACADE.OPEN_DECKS, WORLD_FS deckAt): a floor's slab edge and
 * parapet up to SILL of its height, the dark deck (SHADE of the wall) behind the opening up to SLAB_M
 * under the next floor, posts SPACING_M apart at most, POST_M wide. At night its ceiling lamps light every
 * opening alike, LAMP of a window's glow under the ceiling, LAMP_LOW of that at the parapet, in LAMP_RGB (cool LED).
 */
export const DECKS = { SILL: 0.36, SLAB_M: 0.35, SHADE: 0.2, SPACING_M: 7.5, POST_M: 0.45, LAMP: 0.6, LAMP_LOW: 0.4 } as const;
/**
 * A wall edge's code (building-mesher BuildingMeshData.windows), an integer below 2^24 (exact in a
 * float): FACADE_SEED_BITS of seed, the FACADE style in the next two bits, then the flags.
 */
export const FACADE_SEED_BITS = 16;
/**
 * a building of two floors: every window alike (one style for the whole building, the ground floor's
 * windows as the upper floor's unless FACADE_SHOPS), the seed the building's own (building-mesher edgeCode)
 */
export const FACADE_UNIFORM = 1 << 18;
/**
 * the ground floor has shop windows on every wall, also on a building of one floor (building-mesher
 * hasStorefronts) and with FACADE_UNIFORM (two floors of retail or office)
 */
export const FACADE_SHOPS = 1 << 19;
/** panoramic windows instead of the plain ones: nearly the floor's height and the slot's width */
export const FACADE_PANORAMIC = 1 << 20;
/** the edge is on a residential building (balconies above, rare pastel signs on the ground floor) */
export const FACADE_RESIDENTIAL = 1 << 21;
/** a blind patch (the wall round a door): the ground floor's tint, no openings or signs */
export const FACADE_BLIND = 1 << 22;
/**
 * A facade vertex's wall height (aWinEdge.y) carries the building's architectural style above it:
 * wall height + profile × FACADE_PROFILE_M (arch-styles ARCH_PROFILES; 0: no style). For glazed
 * office lighting the same field carries a building seed instead. Walls stay below the stride.
 */
export const FACADE_PROFILE_M = 1024;
/**
 * Road paint, WORLD_FS roadMarkAt (aWinEdge.z of a road vertex): the lane count in bits 0..3, ONEWAY,
 * EDGES (solid lines along both edges), DOUBLE (a double solid centre line). Two-way roads have a
 * dashed centre line and dashed lines between the lanes of each direction, one-way roads dashed lines
 * between their lanes. Town streets, service roads and tracks have none.
 */
export const ROAD_MARK = { LANES: 15, ONEWAY: 16, EDGES: 32, DOUBLE: 64 } as const;
/**
 * Bits of the same code above the end gaps (bits 7..18): no edge line on the road's left (v = 0) or
 * right side — a junction's surface carries the paint of the road through it but for the edge line
 * where other roads join (junctions.ts)
 */
export const ROAD_EDGE_OFF = { LEFT: 1 << 19, RIGHT: 1 << 20 } as const;
/** aWinEdge.x of a painted road vertex (WORLD_FS roadMarkAt, osm-mesher roadMarks) */
export const ROAD_EDGE = -2;
/** Below every packed road taper. The distance below this value is the actual asphalt width in metres. */
export const ROAD_FORK_WIDTH = -4098;
/** In a shared mouth's width word, the selected end clips paint on the trunk's transverse cut. */
export const ROAD_SHARED_CUT = 256;
/** Measure lane dividers from the right edge of a right-hand fork branch. */
export const ROAD_FORK_FROM_RIGHT = 512;
/** On the selected end, bring the median-side edge stripe onto the trunk centre marking. */
export const ROAD_FORK_MARK = { LEFT: 1 << 21, RIGHT: 1 << 22, DOUBLE: 1 << 23 } as const;
/** at a junction a yielding road's paint stops this far short of the widest road it meets (osm-mesher junctionGap) */
export const ROAD_MARK_END_M = 1;
/** a painted road's u is offset by this (sign: which end it counts from; osm-mesher paintedRibbon) */
export const ROAD_U_BASE = 50000;
/** a road narrows to the narrower way that continues it over this many metres (at most half its length) */
export const ROAD_TAPER_M = 60;
/** a one-way branch of a fork eases from the two-way road's side onto its own line over this many metres */
export const FORK_TAPER_M = 50;
/** aWinEdge.x of a railway track vertex (WORLD_FS trackAt; facades have the edge length there, > 0) */
export const TRACK_EDGE = -1;
/** Vertex attributes for apron service-road paint (FAP No. 262, 4.38). */
export const APRON_ROAD_PAINT = { EDGE: -1.25, WIDTH_M: 0.1, DASH_STEP_M: 1, DASH_M: 0.5 } as const;
/** Neutral Multiply blend colour for ground along railways, as a fraction of white. */
export const RAIL_GROUND_MULTIPLIER = 0.76;
/** the edge is on a building lit all night (hospital, supermarket): its windows ignore litShare */
export const FACADE_ALL_NIGHT = 1 << 23;
/** Non-residential window colour uses the sign; the existing 24 low bits stay exact in a float. */
export const FACADE_FIXED_LIGHT = -(1 << 24);
const LIGHT_COLORS: [number, RGB][] = [
  [LIGHT.TAXI_BLUE, [64, 128, 255]],
  [LIGHT.WINDOW_YELLOW, [255, 204, 72]],
  [LIGHT.WINDOW_WHITE, WINDOW_LIGHT.FIXED],
  [LIGHT.WINDOW_FIXED, WINDOW_LIGHT.FIXED],
  [LIGHT.RED, [255, 24, 16]],
  [LIGHT.STREET, [255, 176, 80]],
  [LIGHT.SEA_WHITE, [255, 250, 232]],
  [LIGHT.SEA_RED, [255, 32, 24]],
  [LIGHT.SEA_GREEN, [40, 255, 96]],
  [LIGHT.SEA_YELLOW, [255, 214, 40]],
  [LIGHT.SEA_BLUE, [64, 128, 255]],
  [LIGHT.SEA_ORANGE, [255, 144, 32]],
];

const SUN_DAY: RGB = [255, 255, 255];
/** Solar tint for the halo and rim light, before the disc's highlights saturate.
 * Hold the last warm colour while the upper limb still shows after the centre sets.
 */
export function sunColour(sunElevationDeg: number): RGB {
  if (sunElevationDeg >= DUSK_DAY_DEG) return SUN_DAY;
  const { rgb } = sunlight(Math.sin(Math.max(-0.5, sunElevationDeg) * Math.PI / 180));
  const tint: RGB = [255, 255 * Math.sqrt(rgb[1]), 255 * Math.sqrt(rgb[2])];
  return lerpRGB(tint, SUN_DAY, smoothstep(4, DUSK_DAY_DEG, sunElevationDeg));
}

/**
 * Scattering dilutes the solar tint across the horizon, then gives way to the
 * blue dome through a rose band. Preserve the blue hour once the sun has set.
 */
function withLowSunSky(p: PaletteParams, elevation: number, clear: number, clearDusk: number): PaletteParams {
  if (clearDusk > 0) {
    // Scattered light holds on just after sunset, especially near the horizon.
    const linger = clearDusk * smoothstep(0, 1, -elevation);
    p = { ...p, clearDusk, skyLow: lerpRGB(p.skyLow, CLEAR_DUSK.skyLow, linger) };
  }
  const amount = smoothstep(-4, -0.5, elevation) * (1 - smoothstep(2, 7, elevation));
  if (!amount) return p;
  const halo = lerpRGB(sunColour(elevation), [255, 187, 128], 0.18);
  const evening = lerpRGB([255, 186, 91], [255, 168, 64], smoothstep(0, 1.5, elevation));
  const sunGlow = lerpRGB(p.sunGlow, lerpRGB(halo, evening, clearDusk), amount);
  // Only the cool dawn and winter palettes need extra warmth near the horizon.
  const warm = amount * clear * smoothstep(-30, 15, p.skyLow[2] - p.skyLow[0]);
  const low = lerpRGB(halo, [255, 224, 208], 0.70);
  return {
    ...p, sunGlow,
    skyLow: lerpRGB(p.skyLow, low, warm),
    skyMid: lerpRGB(p.skyMid, [165, 131, 191], 0.48 * warm),
    horizon: lerpRGB(p.horizon, [205, 137, 150], 0.58 * warm),
  };
}

export function applySunColors(lut: Uint8Array, sunElevationDeg: number): void {
  // Only the disc is bright enough to wash out almost all of the atmospheric tint.
  writeEntry(lut, LIGHT.SUN, lerpRGB(SUN_DAY, sunColour(sunElevationDeg), 0.06));
}

/**
 * The moon's light on faces, 0..1: by its elevation and phase, once the sun (fading out from +2° to
 * −4°) no longer lights them (LightUniforms.direct y)
 */
export function moonLightOn(sunElevationDeg: number, moonElevationDeg: number, moonIllumination: number): number {
  const sw = Math.max(0, Math.min(1, (sunElevationDeg + 4) / 6));
  return Math.max(0, Math.min(1, moonElevationDeg / 10)) * moonIllumination * (1 - sw);
}

/**
 * What a palette lights a frame with, as the simulator has it: the LUT with the sun disc's colour
 * for the sun's elevation, and the light uniforms for the weather's sunniness, the clouds' colour
 * and the moon's light (moonLightOn). Shared by the simulator and the relief inspector.
 */
export function frameLighting(p: PaletteParams, sunElevationDeg: number, sunny: number, cloud: RGB, moonLight: number): { lut: Uint8Array; light: LightUniforms } {
  const lut = buildLUT(p);
  applySunColors(lut, sunElevationDeg);
  const light = lightUniforms(p, sunny, cloud);
  light.direct[1] = moonLight;
  return { lut, light };
}

/** LUT index of a material ramp (MAT id, or its face colour RAMP.*) at a step */
export function rampIndex(ramp: number, step: number): number {
  return (ramp & PAYLOAD_MASK & ~(PAVED_PARKING_FLAG | PAVING_DIRECTION_MASK)) * RAMP_STEPS + Math.max(0, Math.min(RAMP_STEPS - 1, step));
}

/** RGB point colours (pointValue) are shaded at this lighting step, like a lit face */
export const POINT_STEP = 9;

/**
 * The colour value of a point or line vertex (props, dots: x, y, z, value): a LUT index (>= 0) as
 * it is; an RGB face colour as -(0xRRGGBB + 1), shaded at POINT_STEP by daylight. Floats hold both exactly.
 */
export function pointValue(packed: number, step = POINT_STEP): number {
  return isMaterial(packed) ? rampIndex(packed, step) : -((packed & PAYLOAD_MASK) + 1);
}

/** Quantize an arbitrary RGB to the closest material ramp (S3DB colours, Q4). */
export function nearestMaterialRamp(rgb: RGB): number {
  let best = 0;
  let bestD = Infinity;
  for (let r = 0; r < MATERIALS.length; r++) {
    const d0 = MATERIALS[r].dark;
    const l0 = MATERIALS[r].light;
    // compare against the ramp midpoint so mid-tone colours map sensibly
    const c = [(d0[0] + l0[0]) / 2, (d0[1] + l0[1]) / 2, (d0[2] + l0[2]) / 2];
    const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  return best;
}

const EGA_RED: RGB = [170, 0, 0];
const EGA_LIGHT_RED: RGB = [255, 85, 85];
const EGA_YELLOW: RGB = [255, 255, 85];
/** Flame ramp steps: outer plume (HUD_AMBER) and core (EMISSIVE); step 11 is unused elsewhere. */
export const FLAME_STEP = 11;
const FLAME_OUTER: RGB[] = [EGA_YELLOW, EGA_RED, EGA_YELLOW, EGA_LIGHT_RED];
const FLAME_CORE: RGB[] = [EGA_RED, EGA_YELLOW, EGA_LIGHT_RED, EGA_YELLOW];

/** Exhaust flicker: the plume and its core swap EGA red/yellow ~20 times a second. */
export function applyFlameColors(lut: Uint8Array, timeSec: number): void {
  const tick = Math.floor(timeSec * 20) & 3;
  writeEntry(lut, MAT.HUD_AMBER * RAMP_STEPS + FLAME_STEP, FLAME_OUTER[tick]);
  writeEntry(lut, MAT.EMISSIVE * RAMP_STEPS + FLAME_STEP, FLAME_CORE[tick]);
}
