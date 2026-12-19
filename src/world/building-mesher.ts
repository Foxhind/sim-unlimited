import { FUEL_SITE_TAG } from './building-amenities';
import { joinMeshes, packMesh, type PackedMesh } from './mesh-buffers';
import earcut from 'earcut';
import { climateTemperature, colour, colourOf, WOOD_FLAG, FACADE, FACADE_ALL_NIGHT, FACADE_BLIND, FACADE_PANORAMIC, FACADE_PROFILE_M, FACADE_RESIDENTIAL, FACADE_SEED_BITS, FACADE_SHOPS, FACADE_UNIFORM, FAR_WINDOWS, isMaterial, LIGHT, rgbOf, snowy, WINDOWS, type RGB } from '../engine/palette';
import { enuToLatLon, latLonToEnu, tileCenter, type Tile } from './geodesy';
import { outlineKey, PAD_BASE_TAG, STYLE_AT_TAG, STYLE_TYPE_TAG, type LonLat, type OsmBuilding, type OsmLine, type OsmPoint } from './osm-types';
import type { Pad } from './aerodrome';
import type { HeightSampler } from './terrain-source';
import type { TerrainMeshData } from './terrain-mesher';
import { AC_SIZE, INSTANCE, pushInstance } from './props-mesher';
import { crossings, evalPlane, isPitchedRoof, meshCrossings, roundProfile, roofBreaks, roofCreases, roofField, roofFrame, roofModel, roofRun, roofShape, roofSkeleton, skeletonRoof, splitConvex, type PlanarRoof, type Plane, type RoofFrame, type RoofModel, type XZ } from './roof-shapes';
import { KindRuns, structureKind } from './structure-kinds';
import { ARCH_INFERRED_TAG, archProfile, BELT, FRAME, inferArchitecture, paneHalfHeight, type ArchProfile } from './arch-styles';
import { FINIAL, FINIAL_TAG, finialTris, FOOTING_TAG, qiblaAxis, type FinialKind } from './temples';
import { BUILDING_TEXTURE, FACADE_FIXED_LIGHT, FACADE_ROOMS } from '../engine/palette';
import { pushBuildingSilhouette } from './building-silhouettes';
import { parseLength } from './osm-length';
import { isTollBooth } from './barrier-tags';
import { clipPassageCeiling, facadeSpans, footprintSpans, isCoveredRoad, lineInside, passageRibbon, type BuildingPassage } from './building-passages';
import { classifyLine, isTunnel } from './way-styles';
import { BUILDING_LIGHT_STEP_M, indexBuildingLights, type BuildingLightVolume } from './building-light';
import { buildBoardingBridge } from './boarding-bridge-mesher';

export { parseLength } from './osm-length';
export { lineInside } from './building-passages';

/** floats per vertex of BuildingMeshData.windows */
export const WINDOW_ATTR_FLOATS = 5;

/**
 * The building mesh, and per vertex where it is on a windowed facade (WORLD_VS aWinUV, aWinEdge):
 * u metres along the wall edge from its start, v metres above the wall base, the edge's length,
 * the wall height (0: no windows on this face) and the edge's code: a 16-bit seed (which windows are
 * lit, which slots carry balconies) plus the FACADE style and flags (palette.ts FACADE_SEED_BITS).
 * A face of a building with no windows (roof, plain wall) has all of them 0 but v: its height over
 * the ground the building stands on, where WORLD_VS takes the climate that snows on the roof.
 */
export interface BuildingMeshData extends TerrainMeshData {
  windows: Float32Array;
  /** Per-vertex material texture, or an empty array if none of the surfaces uses one. */
  textures: Float32Array;
  /** Per-vertex position in the shading band under an eave. Zero or negative leaves the colour alone. */
  eaveShade: Float32Array;
  /** Packed ordinary and all-night window spill per vertex, empty on unlit tiles. */
  windowLight: Uint32Array;
  /**
   * the vertices from 0 to here are the buildings without their small parts (parapets, roof plant,
   * doors), which come after: what a far LOD draws (osm-manager BUILDING_DETAIL_M)
   */
  coreVertexCount: number;
  /** the structure kind of each vertex (structure-kinds KindRuns pairs: first vertex, kind) */
  kinds: Uint32Array;
  /**
   * which building each vertex belongs to, as triples (first vertex, x, z): from that vertex on, the
   * faces are of the building whose footprint's area centroid is at x, z (tile-centre ENU, z south);
   * the core's runs, then the small parts'. The night glow lights a building as one (night-glow applyGlowByRuns).
   */
  footprints: Float32Array;
  /** air-conditioner units on the walls: instances of INSTANCE.AC (props-mesher TREE_STRIDE), drawn with the trees */
  acs: Float32Array;
  /** see-through faces (greenhouse walls and roofs, GREENHOUSE): pos+normal with face colours, drawn blended */
  glass: TerrainMeshData;
  /** Optional daytime silhouettes, emitted with the same footing and roof as the mesh. */
  silhouettes: Float32Array;
}

/** building values whose walls carry air-conditioner units */
const AC_TYPES = new Set([
  'yes', 'house', 'detached', 'semidetached_house', 'terrace', 'residential', 'apartments', 'dormitory',
  'hotel', 'commercial', 'office', 'retail',
]);
/**
 * Air conditioners: on the window grid of a facade (WORLD_FS windowAt: slots every WINDOWS.SPACING_M,
 * floors every WINDOWS.FLOOR_M, both stretched to fit), under a window pane GAP_M below its sill, not
 * on the ground floor of a building of two floors or more; each window taken with PROBABILITY
 * (deterministic by its position).
 */
export const AC = { PROBABILITY: 0.05, GAP_M: 0.1 } as const;
const AC_RGB: RGB = [222, 222, 216];

/**
 * Mini structures on a large flat roof (stair and lift sheds, machine rooms, vents, plant): on a roof
 * surface of at least MIN_AREA_M2, one per AREA_PER_UNIT_M2 (at least one, at most MAX), kept MARGIN_M
 * off the parapet and each other. UNITS: four kinds, [length along the building, width, height, colour].
 */
export const ROOFTOP = {
  MIN_AREA_M2: 400, AREA_PER_UNIT_M2: 600, MAX: 6, MARGIN_M: 0.6,
  UNITS: [
    [4, 3, 2.6, [150, 150, 150]],
    [6, 4.5, 3, [118, 120, 123]],
    [1.4, 1.4, 1.2, [178, 178, 175]],
    [4.5, 2, 1.4, [96, 98, 102]],
  ] as [number, number, number, RGB][],
} as const;

/** Horizontal overhang from the wall, with a thin fascia at its outer edge. */
const EAVES = { STEEP_SLOPE: Math.tan(Math.PI / 6), STEEP_M: 0.5, SHALLOW_M: 0.8, FASCIA_M: 0.08 } as const;
/** Vertical fade below the underside where the roof meets the wall. */
const EAVE_SHADE_M = 0.35;

export interface BuildingMeshOptions {
  tile: Tile;
  buildings: OsmBuilding[];
  /** The whole fetch, including existing supports owned by an adjacent tile. */
  nearbyBuildings?: readonly OsmBuilding[];
  bakeWindowLight?: boolean;
  sampleHeight: HeightSampler;
  /** The surface colour sampled at each plinth wall, with earth as the fallback. */
  groundColour?: (lon: number, lat: number) => number | undefined;
  /** OSM points: those tagged `entrance` on a building's outline become doors in its wall */
  points?: OsmPoint[];
  /** the roads with a carriageway (road-net isCarriageway): a garage's doors face the nearest (garageDoors) */
  roads?: LonLat[][];
  /** Whole covered ways, including those extending into a neighbouring tile. */
  coveredRoads?: readonly OsmLine[];
  /** aprons' outlines and taxiways: a hangar's doors face them (hangarDoor) */
  aprons?: LonLat[][];
  taxiways?: LonLat[][];
  includeSilhouettes?: boolean;
}

/** a wall edge at least this long may carry balconies (one slot of WINDOWS.SPACING_M) */
const BALCONY_MIN_EDGE_M = 4;
/** building types whose walls may carry balconies; an untagged `yes` from this many metres of facade */
const BALCONY_TYPES = new Set(['apartments', 'residential', 'dormitory', 'hotel']);
const BALCONY_YES_MIN_WALL_M = 12;
/** shares of the balconied edges of such a building: glazed, then open (the rest plain windows) */
const GLAZED_SHARE = 0.3;
const OPEN_SHARE = 0.25;

export function hasBalconies(tags: Record<string, string>, wall: number): boolean {
  const type = tags['building:part'] || tags.building || 'yes';
  return BALCONY_TYPES.has(type) || (type === 'yes' && wall >= BALCONY_YES_MIN_WALL_M);
}

/** an entrance node this close to a wall edge (it is usually a vertex of the outline) is on it */
const ENTRANCE_SNAP_M = 1.5;
/**
 * Parapet along the edges of a flat roof, inside the building's height (the roof is HEIGHT_M under the
 * wall top): width inward from the wall face, height; only on a footprint whose sides are at least
 * MIN_SIDE_M and a facade at least MIN_WALL_M tall, and over ONE_STOREY_M: a one-storey shed, garage
 * or outbuilding (SHED, GARAGES, OUTBUILDING) has its roof straight on the walls.
 */
export const PARAPET = { WIDTH_M: 0.2, HEIGHT_M: 0.5, MIN_SIDE_M: 2, MIN_WALL_M: 2.5, ONE_STOREY_M: 3 } as const;
/**
 * A chimney (man_made=chimney, building=chimney) is open at the top: a rim WALL_M thick like a
 * parapet, the shaft inside it soot-black (SOOT) and its floor sunk DEPTH (a share of the wall) below
 * the top, with no rooftop structures.
 */
export const CHIMNEY = { WALL_M: 0.5, DEPTH: 0.8, SOOT: [22, 22, 24] as RGB } as const;
export function isChimney(tags: Record<string, string>): boolean {
  return tags.man_made === 'chimney' || (tags['building:part'] || tags.building) === 'chimney';
}
/** doors: width × height by the entrance tag, and the leaf colours (picked per door by its hash) */
const DOOR_SIZE: Record<string, [number, number]> = { main: [1.9, 2.4], garage: [2.6, 2.3], default: [1.1, 2.1] };
const DOOR_FRAME_RGB: RGB = [58, 56, 54];
const DOOR_LEAF_RGB: RGB[] = [[104, 70, 44], [70, 74, 80], [48, 82, 60], [96, 44, 40]];
const GARAGE_DOOR_RGB: RGB = [150, 152, 150];
/**
 * building=garage | garages: one storey of WALL_M without `height` or `building:levels` (not the
 * default two floors), and, unless OSM marks entrances on it, a row of doors on the wall facing the
 * road (garageDoors): a door DOOR_W × DOOR_H in the middle of each box BOX_M wide. A row of garages
 * (garages) takes one of its long walls (at least LONG_SHARE of the longest); the road counts within
 * ROAD_REACH_M of the wall's middle, outside it. No road that near: the longest wall.
 */
export const GARAGES = { WALL_M: 2.8, BOX_M: 3.3, DOOR_W: 2.5, DOOR_H: 2.2, LONG_SHARE: 0.6, ROAD_REACH_M: 50 } as const;
const GARAGE_TYPES = new Set(['garage', 'garages']);
/** a garage door's paint, picked per door by its hash: grey, green, brown, blue-grey, rust */
const GARAGE_LEAF_RGB: RGB[] = [GARAGE_DOOR_RGB, [74, 96, 72], [104, 78, 58], [92, 104, 116], [126, 74, 52]];
const TANK_WALL_M = 9;
const SILO_WALL_M = 13.5;
const WAREHOUSE = {
  WALL_M: 6, ROOF_PITCH_DEG: 10, ROOF_MAX_M: 4, DOOR_W: 3.2, DOOR_H: 3.6, BAY_M: 8, FRAME_M: 0.12,
  DOOR_RGB: [103, 115, 123] as RGB,
} as const;

function isWarehouse(tags: Record<string, string>): boolean {
  const type = tags['building:part'] || tags.building;
  return type === 'warehouse' || (type === 'industrial' && tags.industrial === 'warehouse');
}
/**
 * building=hangar (not a part): Simple 3D Buildings as tagged when OSM gives its roof:shape, or both
 * its height and roof:height; else an arch from the ground (ARCHED_TAG): roof:shape round over a wall
 * of nothing, as high as its height or roof:height, without either half its narrow side but at most
 * ARCH_MAX_M (a half circle, flattened over a wide one: a hangar for two aircraft).
 * Its door (hangarDoorEdge) is on the wall that faces the apron or a taxiway (APRON_REACH_M), else a
 * road (GARAGES.ROAD_REACH_M) — the longest of those that do; an arch turns so that wall is its end
 * (its span along it). Facing nothing: an arch's door is in an end, a box's on its longest wall.
 * The door: ARCH_DOOR_W of the end's width and ARCH_DOOR_H of the arch's height, but under the
 * arch's chords (roof-shapes roundProfile) above its frame's outer edge, ARCH_GAP_M below them
 * (archDoorHeight); BOX_DOOR of a box's wall length and height; a frame DOOR_FRAME_M wide round
 * sliding panels PANEL_M wide.
 */
export const HANGAR = {
  ARCH_MAX_M: 16, APRON_REACH_M: 150, APRON_PROBE_M: 5, ARCH_DOOR_W: 0.6, ARCH_DOOR_H: 0.7, ARCH_GAP_M: 0.2,
  BOX_DOOR_W: 0.8, BOX_DOOR_H: 0.85, DOOR_FRAME_M: 0.25, MIN_EDGE_M: 8, PANEL_M: 5,
} as const;

/**
 * The height of a door `width` wide in the middle of an arch's end `span` wide and `arch` high
 * (HANGAR): ARCH_DOOR_H of the arch, lowered so its frame stays ARCH_GAP_M under the chords.
 */
export function archDoorHeight(span: number, arch: number, width: number): number {
  const half = span / 2;
  const edge = (width / 2 + HANGAR.DOOR_FRAME_M) / half;
  const room = arch * roundProfile(edge) - HANGAR.DOOR_FRAME_M - HANGAR.ARCH_GAP_M;
  return Math.max(0, Math.min(arch * HANGAR.ARCH_DOOR_H, room));
}
/** internal tag (not OSM): the hangar is an arch from the ground (HANGAR) */
export const ARCHED_TAG = 'sim:arched';
const HANGAR_DOOR_RGB: RGB = [132, 136, 140];
const HANGAR_SEAM_RGB: RGB = [92, 96, 100];
/** standoff of the door layers from the wall (window cover, frame, leaf), so the depth test keeps the order */
const DOOR_LAYERS_M = [0.03, 0.06, 0.09];


/** the CSS colour names OSM colour tags may use (the real CSS values: muting happens later) */
const CSS_COLORS: Record<string, RGB> = Object.fromEntries(
  (
    'aliceblue f0f8ff,antiquewhite faebd7,aqua 00ffff,aquamarine 7fffd4,azure f0ffff,beige f5f5dc,bisque ffe4c4,black 000000,blanchedalmond ffebcd,blue 0000ff,blueviolet 8a2be2,brown a52a2a,burlywood deb887,cadetblue 5f9ea0,chartreuse 7fff00,chocolate d2691e,coral ff7f50,cornflowerblue 6495ed,cornsilk fff8dc,crimson dc143c,cyan 00ffff,darkblue 00008b,darkcyan 008b8b,darkgoldenrod b8860b,darkgray a9a9a9,darkgreen 006400,darkgrey a9a9a9,darkkhaki bdb76b,darkmagenta 8b008b,darkolivegreen 556b2f,darkorange ff8c00,darkorchid 9932cc,darkred 8b0000,darksalmon e9967a,darkseagreen 8fbc8f,darkslateblue 483d8b,darkslategray 2f4f4f,darkslategrey 2f4f4f,darkturquoise 00ced1,darkviolet 9400d3,deeppink ff1493,deepskyblue 00bfff,dimgray 696969,dimgrey 696969,dodgerblue 1e90ff,firebrick b22222,floralwhite fffaf0,forestgreen 228b22,fuchsia ff00ff,gainsboro dcdcdc,ghostwhite f8f8ff,gold ffd700,goldenrod daa520,gray 808080,green 008000,greenyellow adff2f,grey 808080,honeydew f0fff0,hotpink ff69b4,indianred cd5c5c,indigo 4b0082,ivory fffff0,khaki f0e68c,lavender e6e6fa,lavenderblush fff0f5,lawngreen 7cfc00,lemonchiffon fffacd,lightblue add8e6,lightcoral f08080,lightcyan e0ffff,lightgoldenrodyellow fafad2,lightgray d3d3d3,lightgreen 90ee90,lightgrey d3d3d3,lightpink ffb6c1,lightsalmon ffa07a,lightseagreen 20b2aa,lightskyblue 87cefa,lightslategray 778899,lightslategrey 778899,lightsteelblue b0c4de,lightyellow ffffe0,lime 00ff00,limegreen 32cd32,linen faf0e6,magenta ff00ff,maroon 800000,mediumaquamarine 66cdaa,mediumblue 0000cd,mediumorchid ba55d3,mediumpurple 9370db,mediumseagreen 3cb371,mediumslateblue 7b68ee,mediumspringgreen 00fa9a,mediumturquoise 48d1cc,mediumvioletred c71585,midnightblue 191970,mintcream f5fffa,mistyrose ffe4e1,moccasin ffe4b5,navajowhite ffdead,navy 000080,oldlace fdf5e6,olive 808000,olivedrab 6b8e23,orange ffa500,orangered ff4500,orchid da70d6,palegoldenrod eee8aa,palegreen 98fb98,paleturquoise afeeee,palevioletred db7093,papayawhip ffefd5,peachpuff ffdab9,peru cd853f,pink ffc0cb,plum dda0dd,powderblue b0e0e6,purple 800080,rebeccapurple 663399,red ff0000,rosybrown bc8f8f,royalblue 4169e1,saddlebrown 8b4513,salmon fa8072,sandybrown f4a460,seagreen 2e8b57,seashell fff5ee,sienna a0522d,silver c0c0c0,skyblue 87ceeb,slateblue 6a5acd,slategray 708090,slategrey 708090,snow fffafa,springgreen 00ff7f,steelblue 4682b4,tan d2b48c,teal 008080,thistle d8bfd8,tomato ff6347,turquoise 40e0d0,violet ee82ee,wheat f5deb3,white ffffff,whitesmoke f5f5f5,yellow ffff00,yellowgreen 9acd32'
  ).split(',').map((e) => {
    const [name, hex] = e.split(' ');
    return [name, [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)] as RGB];
  }),
);

/** OSM colour value: CSS name, #rgb, #rrggbb or rgb(r,g,b); for a list ("red;white") the first one */
export function parseColor(v: string | undefined): RGB | undefined {
  if (!v) return undefined;
  const s = v.split(';')[0].trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (CSS_COLORS[s]) return CSS_COLORS[s];
  const fn = s.match(/^rgb\((\d{1,3}),(\d{1,3}),(\d{1,3})\)$/);
  if (fn) return [Math.min(255, +fn[1]), Math.min(255, +fn[2]), Math.min(255, +fn[3])];
  const hex = s.startsWith('#') ? s.slice(1) : s;
  if (/^[0-9a-f]{6}$/.test(hex)) {
    return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  }
  if (/^[0-9a-f]{3}$/.test(hex)) {
    return [parseInt(hex[0] + hex[0], 16), parseInt(hex[1] + hex[1], 16), parseInt(hex[2] + hex[2], 16)];
  }
  return undefined;
}

/**
 * Facade zones of a building with windows (isLitBuilding, not a booth): a windowless plinth PLINTH_M
 * high on the ground, then the floors with windows, then a windowless technical floor under a
 * flat roof or a pitched roof with eaves. A booth (footprint under BOOTH_MAX_AREA_M2) has no windows.
 * Without a technical floor, a style's crowning cornice (arch-styles) takes a windowless frieze of its
 * own height under the wall top (friezeHeight), so it does not cover the top floor's windows, and
 * the top windows of a style keep TOP_GAP_M of plain wall over their surrounds (the ceiling is about
 * at the eaves: a lintel and the wall plate lie between it and the opening).
 */
export const FACADE_ZONES = { PLINTH_M: 1, TECH_FLOOR_M: 1.5, PITCHED_TECH_FLOOR_M: 0.5, BOOTH_MAX_AREA_M2: 20, TOP_GAP_M: 0.3 } as const;
/** internal tag (not OSM): the footprint is a booth's (FACADE_ZONES.BOOTH_MAX_AREA_M2) */
export const BOOTH_TAG = 'sim:booth';

/** the building has the facade zones (plinth, floors with windows, technical floor) */
export function hasFacadeZones(tags: Record<string, string>): boolean {
  return isLitBuilding(tags) && tags[BOOTH_TAG] !== 'yes';
}

/** a building:part area (not the outline of a building made of parts) */
export function isBuildingPart(tags: Record<string, string>): boolean {
  return tags['building:part'] !== undefined && tags['building:part'] !== 'no';
}

/** A mapped part with room for a technical floor above its last occupied level. */
export const EXPOSED_PART_TAG = 'sim:exposed_part';
/** Heights of shared storey boundaries, measured from the building's common footing. */
export const JOINED_BASE_TAG = 'sim:joined_base';
export const JOINED_TOP_TAG = 'sim:joined_top';
/** The roof surface is below the parapet, so only the space below that surface counts. */
export const FLAT_ROOF_BAND_M = FACADE_ZONES.TECH_FLOOR_M + PARAPET.HEIGHT_M;

function roofBandHeight(tags: Record<string, string>, shape: string, eaves: boolean): number {
  if (tags[JOINED_TOP_TAG] !== undefined || isCarPark(tags) || (isBuildingPart(tags) && tags[EXPOSED_PART_TAG] !== 'yes')) return 0;
  if (shape === 'flat') return hasFacadeZones(tags) && SMALL_WALL_M[tags.building] === undefined ? FLAT_ROOF_BAND_M : 0;
  // A mapped height fixes the ridge. Only lift roofs whose total height is inferred.
  return eaves && parseLength(tags.height) === undefined ? FACADE_ZONES.PITCHED_TECH_FLOOR_M : 0;
}

/** a multi-storey car park: open decks (FACADE.OPEN_DECKS) from the ground up, no plinth nor technical floor */
export function isCarPark(tags: Record<string, string>): boolean {
  const type = tags['building:part'] || tags.building;
  return type === 'parking' || (type !== undefined && type !== 'no' && tags.parking === 'multi-storey');
}

/**
 * Small buildings of one storey, their walls without height or levels told (instead of DEFAULT_LEVELS
 * with a plinth and a technical floor): a kiosk, a pavilion, a shipping container, a boathouse, a
 * covered footbridge, public toilets.
 */
export const SMALL_WALL_M: Record<string, number> = { kiosk: 2.8, pavilion: 3.5, container: 2.6, boathouse: 4, bridge: 3.5, toilets: 3 };

/**
 * The frieze a style's crowning cornice sits on, on top of the floors with windows: the cornice's
 * height, and what the top windows lack of TOP_GAP_M of wall over them (headroomLack), on a zoned building with no technical floor above its windows (that floor holds the cornice)
 * and not a building:part, else 0.
 */
function friezeHeight(tags: Record<string, string>): number {
  if (!hasFacadeZones(tags) || isBuildingPart(tags)) return 0;
  const arch = archProfile(tags);
  return arch ? (arch.cornice?.h ?? 0) + headroomLack(arch, LEVEL_M) : 0;
}

/** facade levels of a building with no height, no building:levels and no footprint rule (withDefaultTags) */
export const DEFAULT_LEVELS = 2;

/** S3DB: a level without height tags is 3 m */
export const LEVEL_M = 3;
/** pitch of a ridged roof with no roof:height, roof:angle or roof:levels */
const DEFAULT_PITCH_DEG = 30;

/**
 * S3DB heights of a building or part: min_height (else building:min_level), the facade, and the roof.
 * `height` runs from the ground to the roof top; the facade is height − roof:height. The roof height is
 * roof:height, else from roof:angle over `run` (the horizontal run of a slope: roofRun), else
 * positive roof:levels × 3 m, else a default for the shape (30° pitch, a hemisphere for a dome).
 * A roof:levels count at least as large as building:levels is treated as a total storey count.
 * With zero roof levels, the default is capped at one storey's height. Without
 * `height`: building:levels × 3 m plus that roof; without levels either, the facade from the footprint
 * (FOOTPRINT_WALL_TAG, set by withDefaultTags for building=residential) plus that roof; else
 * DEFAULT_LEVELS (2) × 3 m plus that roof. Levels counted from tags (building:levels, the default) get
 * the facade zones added (hasFacadeZones): the plinth on the ground and the technical floor under
 * a flat roof or pitched roof with eaves, otherwise a styled building's frieze. A building:part counts its levels from the ground
 * like the parts around it, so every part lifts its levels by the plinth (its top always, its bottom
 * when building:min_level is above the ground). Only exposed parts add the roof band.
 * Pass 'mapped' to compare building volumes before adding facade zones.
 */
export function computeHeights(tags: Record<string, string>, run?: number, eaves?: boolean, basis: 'rendered' | 'mapped' = 'rendered'): { min: number; wall: number; roof: number } {
  const shape = roofShape(tags);
  const levels = parseLength(tags['building:levels']);
  let roofLevels = parseLength(tags['roof:levels']);
  if (roofLevels !== undefined && levels !== undefined && roofLevels >= levels) roofLevels -= levels;

  let roof = 0;
  if (shape !== 'flat') {
    const angle = parseFloat(tags['roof:angle']);
    roof = parseLength(tags['roof:height'])
      ?? (Number.isFinite(angle) && angle > 0 && angle < 89 && run ? Math.tan((angle * Math.PI) / 180) * run : undefined)
      ?? (roofLevels ? roofLevels * LEVEL_M : undefined)
      ?? Math.min(defaultRoofHeight(shape, run), roofLevels === 0 ? LEVEL_M : Infinity);
  }

  const part = isBuildingPart(tags);
  const addFacadeZones = basis === 'rendered';
  const joinedBase = addFacadeZones ? parseLength(tags[JOINED_BASE_TAG]) : undefined;
  const joinedTop = addFacadeZones ? parseLength(tags[JOINED_TOP_TAG]) : undefined;
  let min = parseLength(tags.min_height) ?? 0;
  const minLevel = parseLength(tags['building:min_level']);
  if (min === 0 && minLevel !== undefined) min = minLevel * LEVEL_M + (addFacadeZones && part && minLevel > 0 ? FACADE_ZONES.PLINTH_M : 0);

  let height = parseLength(tags.height);
  if (height === undefined) {
    // roof levels under a flat roof are still storeys on top of the facade levels
    const flatRoofLevels = shape === 'flat' ? (roofLevels ?? 0) * LEVEL_M : 0;
    const footprintWall = parseLength(tags[FOOTPRINT_WALL_TAG]);
    const band = addFacadeZones ? roofBandHeight(tags, shape, roof >= 0.01 && (eaves ?? supportsEaves(tags, shape))) : 0;
    if (footprintWall !== undefined && levels === undefined) {
      height = footprintWall + roof + flatRoofLevels + (shape === 'flat' ? 0 : band);
    } else {
      const plinth = addFacadeZones && (part || (hasFacadeZones(tags) && min < 0.5)) ? FACADE_ZONES.PLINTH_M : 0;
      const crown = band || (addFacadeZones && joinedTop === undefined ? friezeHeight(tags) : 0);
      const zones = isCarPark(tags) ? 0 : plinth + crown;
      height = (levels ?? DEFAULT_LEVELS) * LEVEL_M + zones + roof + flatRoofLevels;
    }
    if (joinedBase !== undefined && min > 0) height += joinedBase - min;
  }

  min = joinedBase ?? min;
  height = Math.max(joinedTop ?? height, min + 0.3);
  roof = Math.min(roof, Math.max(0, height - min));
  const wall = Math.max(0, height - roof - min);
  return { min, wall, roof };
}

function defaultRoofHeight(shape: string, run: number | undefined): number {
  if (!run) return LEVEL_M;
  if (shape === 'dome' || shape === 'round') return run;
  if (shape === 'onion') return run * 2.4;
  if (shape === 'cone') return run * 2;
  if (shape === 'skillion') return Math.min(Math.max(Math.tan((15 * Math.PI) / 180) * run, 1), 6);
  return Math.min(Math.max(Math.tan((DEFAULT_PITCH_DEG * Math.PI) / 180) * run, 1.5), 8);
}

/** a footprint in metres about its first vertex (x east, z south), for the roof frame outside a tile mesh */
function localXZ(ring: LonLat[]): XZ[] {
  const [lon0, lat0] = ring[0];
  const k = 111320, c = Math.cos((lat0 * Math.PI) / 180);
  return ring.map(([lo, la]) => [(lo - lon0) * k * c, -(la - lat0) * k]);
}

/** a facade with neither height nor building:levels is at least this tall */
export const MIN_FOOTPRINT_HEIGHT_M = 2.5;
/** internal tag (not OSM): the facade height from the footprint, the roof goes on top of it */
export const FOOTPRINT_WALL_TAG = 'sim:footprint_wall';
/** a building up to this height (facade, without the roof) is low-rise: a hipped roof when OSM gives none */
export const LOW_RISE_FACADE_M = 12;

/**
 * Facade height (without the roof) of a building with neither `height` nor `building:levels`: the mean
 * of the width and length of the footprint's bounding rectangle in the local axes (x east, z south),
 * but at least 2.5 m.
 */
export function footprintHeight(outer: XZ[]): number {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of outer) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  if (!Number.isFinite(minX)) return MIN_FOOTPRINT_HEIGHT_M;
  return Math.max(MIN_FOOTPRINT_HEIGHT_M, (maxX - minX + (maxZ - minZ)) / 2);
}

/**
 * A building=yes or building=residential with neither `height` nor `building:levels` and a footprint
 * under MAX_AREA_M2 is an outbuilding (a shed, a summer kitchen, a garage): one storey, WALL_M of
 * facade, under a flat roof — not two floors under a hipped roof, nor the mean bbox side (footprintHeight).
 */
export const OUTBUILDING = { MAX_AREA_M2: 60, WALL_M: LEVEL_M } as const;

/** building values that get a hipped roof by default when low-rise */
const HIPPED_DEFAULT_TYPES = new Set(['yes', 'residential']);
/**
 * Houses get a pitched roof by default when low-rise, like HIPPED_DEFAULT_TYPES, but are never an
 * outbuilding however small: hipped, a terrace's row gabled (its houses' gables meet their neighbours').
 * A bungalow is one storey (its plinth and one level) without height or levels.
 */
const HOUSE_ROOFS: Record<string, string> = {
  house: 'hipped', detached: 'hipped', semidetached_house: 'hipped', bungalow: 'hipped', terrace: 'gabled',
  farm: 'hipped', cabin: 'gabled', boathouse: 'gabled',
};
/**
 * Farm buildings (FARM_TYPES): without height or levels one storey — a barn BARN_WALL_M of blank wall,
 * the others their plinth and one level of windows — under a gabled roof whatever their size (the
 * roof's default height is capped: computeHeights defaultRoofHeight); without building:material,
 * WOOD_SHARE of them are wooden (by the building's seed: withDefaultTags). A cabin is one storey, a
 * static caravan CARAVAN_WALL_M under a flat roof.
 */
export const FARM = { BARN_WALL_M: 4.5, WOOD_SHARE: 0.5, CARAVAN_WALL_M: 2.6 } as const;
const FARM_TYPES = new Set(['barn', 'farm_auxiliary', 'cowshed', 'stable', 'sty']);
/** a shed or hut without height or levels: one low storey, WALL_M of wall under a flat roof */
export const SHED = { WALL_M: 2.5 } as const;
const SHED_TYPES = new Set(['shed', 'hut']);
/**
 * A canopy: a roof on posts, no walls (building=roof: a petrol station's, a platform's; carport: over
 * parked cars, CARPORT_M high without height or levels).
 */
const CANOPY_TYPES = new Set(['roof', 'carport']);
const ROOF_PYLON = { SPACING_M: 5, WIDTH_M: 0.4 } as const;
export const CARPORT_M = 2.4;
export function isCanopy(tags: Record<string, string>): boolean {
  return CANOPY_TYPES.has(tags.building);
}

export function isColumnPart(tags: Record<string, string>): boolean {
  const part = tags['building:part'];
  return part === 'column' || part === 'pillar';
}
/** a footprint larger than this (m²) keeps the flat default roof: a hipped roof over it would tower over the walls */
export const HIPPED_DEFAULT_MAX_AREA_M2 = 1000;

/**
 * The tags a building is drawn with: OSM tags plus the defaults it lacks. A building=residential
 * without `height` and `building:levels` has the footprint height as its facade (FOOTPRINT_WALL_TAG;
 * the roof goes on top); a small one of either (OUTBUILDING) is a one-storey outbuilding under a flat
 * roof; others get DEFAULT_LEVELS in computeHeights. Without `roof:shape`, a low-rise
 * building=yes or building=residential (facade from height, else building:levels × 3 m, else the
 * default, up to 12 m) with a footprint up to HIPPED_DEFAULT_MAX_AREA_M2 gets a `hipped` roof; larger
 * footprints, every other type and building:part areas stay flat.
 */
export function withDefaultTags(tags: Record<string, string>, outer: XZ[] | undefined, seed?: number): Record<string, string> {
  const out = { ...tags };
  const levels = parseLength(tags['building:levels']);
  const area = outer && outer.length >= 3 ? Math.abs(ringAreaXZ(outer)) : undefined;
  const isPart = isBuildingPart(tags);
  const untold = parseLength(tags.height) === undefined && levels === undefined;
  if (untold && !isPart && area !== undefined && area < OUTBUILDING.MAX_AREA_M2 && HIPPED_DEFAULT_TYPES.has(tags.building)) {
    out[FOOTPRINT_WALL_TAG] = String(OUTBUILDING.WALL_M);
    if (tags['roof:shape'] === undefined) out['roof:shape'] = 'flat';
  } else if (tags.building === 'residential' && untold && outer && outer.length >= 3) {
    out[FOOTPRINT_WALL_TAG] = String(footprintHeight(outer));
  }
  if (area !== undefined && area < FACADE_ZONES.BOOTH_MAX_AREA_M2) out[BOOTH_TAG] = 'yes';
  if (untold && !isPart) {
    if (tags.building === 'bungalow') out[FOOTPRINT_WALL_TAG] = String(FACADE_ZONES.PLINTH_M + LEVEL_M);
    else if (SHED_TYPES.has(tags.building)) out[FOOTPRINT_WALL_TAG] = String(SHED.WALL_M);
    else if (tags.building === 'carport') out[FOOTPRINT_WALL_TAG] = String(CARPORT_M);
    else if (tags.building === 'barn') out[FOOTPRINT_WALL_TAG] = String(FARM.BARN_WALL_M);
    else if (FARM_TYPES.has(tags.building)) out[FOOTPRINT_WALL_TAG] = String(FACADE_ZONES.PLINTH_M + LEVEL_M);
    else if (tags.building === 'cabin') out[FOOTPRINT_WALL_TAG] = String(LEVEL_M);
    else if (tags.building === 'static_caravan') out[FOOTPRINT_WALL_TAG] = String(FARM.CARAVAN_WALL_M);
    else if (SMALL_WALL_M[tags.building] !== undefined) out[FOOTPRINT_WALL_TAG] = String(SMALL_WALL_M[tags.building]);
  }
  // half the farm buildings of no told material are wooden (a draw decorrelated from the colour's: wallRamp)
  const type = tags['building:part'] || tags.building;
  const vessel = tags.man_made === 'silo' || tags.man_made === 'storage_tank' ? tags.man_made : type;
  if (!isPart && (vessel === 'storage_tank' || vessel === 'silo')) {
    if (untold) out[FOOTPRINT_WALL_TAG] = String(vessel === 'silo' ? SILO_WALL_M : TANK_WALL_M);
    if (vessel === 'silo' && tags['roof:shape'] === undefined) {
      out['roof:shape'] = 'cone';
      if (tags['roof:height'] === undefined && tags['roof:angle'] === undefined && tags['roof:levels'] === undefined) {
        const radius = area !== undefined ? Math.sqrt(area / Math.PI) : 3.5;
        out['roof:height'] = String(Math.min(Math.max(radius * 0.55, 0.45), 3, (parseLength(tags.height) ?? Infinity) * 0.3));
      }
    }
  }
  if (FARM_TYPES.has(type) && tags['building:material'] === undefined && seed !== undefined && (seed * 7907 + 0.31) % 1 < FARM.WOOD_SHARE) {
    out['building:material'] = 'wood';
  }
  // a farm building is gabled at any size; the rest only up to HIPPED_DEFAULT_MAX_AREA_M2
  const farm = FARM_TYPES.has(tags.building);
  const small = farm || area === undefined || area <= HIPPED_DEFAULT_MAX_AREA_M2;
  const pitched = farm ? 'gabled' : HIPPED_DEFAULT_TYPES.has(tags.building) ? 'hipped' : HOUSE_ROOFS[tags.building];
  if (out['roof:shape'] === undefined && out[JOINED_TOP_TAG] === undefined && !isPart && small && pitched) {
    const facade = parseLength(tags.height) ?? (levels !== undefined ? levels * LEVEL_M : undefined)
      ?? parseLength(out[FOOTPRINT_WALL_TAG]) ?? DEFAULT_LEVELS * LEVEL_M;
    if (facade <= LOW_RISE_FACADE_M) out['roof:shape'] = pitched;
  }
  if (tags.building === 'greenhouse' && !isPart) greenhouseDefaults(tags, out, levels);
  if (GARAGE_TYPES.has(tags.building) && untold && !isPart) out[FOOTPRINT_WALL_TAG] = String(GARAGES.WALL_M);
  if (isWarehouse(tags) && !isPart) {
    if (untold) out[FOOTPRINT_WALL_TAG] = String(WAREHOUSE.WALL_M);
    if (tags['roof:shape'] === undefined) out['roof:shape'] = 'gabled';
    if (tags['roof:material'] === undefined && roofShape(out) === 'gabled') out['roof:material'] = 'metal';
    if (roofShape(out) === 'gabled' && tags['roof:height'] === undefined && tags['roof:angle'] === undefined && tags['roof:levels'] === undefined) {
      const run = outer && outer.length >= 3 ? roofRun('gabled', roofFrame(outer, out)) : WAREHOUSE.WALL_M;
      const height = parseLength(tags.height) ?? Infinity;
      out['roof:height'] = String(Math.min(Math.tan(WAREHOUSE.ROOF_PITCH_DEG * Math.PI / 180) * run, WAREHOUSE.ROOF_MAX_M, height / 4));
    }
  }
  if (tags.building === 'hangar' && !isPart && isArchedHangar(tags)) {
    // the arch is the building: no wall under it, its levels mean nothing to its shape
    const min = parseLength(tags.min_height) ?? 0;
    const height = parseLength(tags.height);
    const told = height !== undefined ? height - min : parseLength(tags['roof:height']);
    for (const k of ['height', 'building:levels', 'roof:levels', 'roof:height', 'roof:angle']) delete out[k];
    out['roof:shape'] = 'round';
    out[FOOTPRINT_WALL_TAG] = '0';
    out[ARCHED_TAG] = 'yes';
    // without a height: half the narrow side, at most ARCH_MAX_M (whichever way the arch turns: hangarDoorEdge)
    const half = outer && outer.length >= 3 ? roofFrame(outer, tags).halfV : undefined;
    const arch = told !== undefined && told > 0 ? told : half !== undefined ? Math.min(HANGAR.ARCH_MAX_M, half) : undefined;
    if (arch !== undefined) out['roof:height'] = String(arch);
  }
  return out;
}

/** the aprons' outlines and the taxiways of OSM data, for hangarDoor (BuildingMeshOptions aprons, taxiways) */
export function hangarTargets(areas: { rings: LonLat[][]; tags: Record<string, string> }[], lines: { points: LonLat[]; tags: Record<string, string> }[]): { aprons: LonLat[][]; taxiways: LonLat[][] } {
  const aprons = areas.filter((a) => a.tags.aeroway === 'apron' && a.rings[0]?.length).map((a) => a.rings[0]);
  for (const l of lines) if (l.tags.aeroway === 'apron' && l.points.length >= 4) aprons.push(l.points);
  const taxiways = lines.filter((l) => l.tags.aeroway === 'taxiway' || l.tags.aeroway === 'taxilane').map((l) => l.points);
  return { aprons, taxiways };
}

/** a hangar drawn as an arch: OSM gives neither its roof:shape nor both its height and roof:height (HANGAR) */
export function isArchedHangar(tags: Record<string, string>): boolean {
  if (tags['roof:shape'] !== undefined) return false;
  return parseLength(tags.height) === undefined || parseLength(tags['roof:height']) === undefined;
}

/**
 * The wall edge of `outer` (ccw: (dz, -dx) outward) among those `ok` takes that faces the targets:
 * a probe PROBE_M out of its middle inside an area (an apron), else the nearest line (a taxiway, a
 * road) within `reach` in front of it. Undefined when nothing faces any edge.
 */
function facingEdge(outer: XZ[], ok: (i: number, len: number) => boolean, areas: XZ[][], lines: XZ[][], reach: number, probe = HANGAR.APRON_PROBE_M): number | undefined {
  let best: { edge: number; d: number; len: number } | undefined;
  for (let i = 0; i < outer.length; i++) {
    const p = outer[i], q = outer[(i + 1) % outer.length];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!ok(i, len)) continue;
    const m: XZ = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const n: XZ = [(q[1] - p[1]) / len, -(q[0] - p[0]) / len];
    const out: XZ = [m[0] + n[0] * probe, m[1] + n[1] * probe];
    if (areas.some((r) => inRing(out, r))) {
      // onto the area: the longest such wall (a hangar for two aircraft opens its long side)
      if (!best || best.d > 0 || len > best.len) best = { edge: i, d: 0, len };
      continue;
    }
    for (const line of lines) {
      for (let k = 0; k + 1 < line.length; k++) {
        const c = closestOnSegment(m, line[k], line[k + 1]);
        const d = Math.hypot(c[0] - m[0], c[1] - m[1]);
        // outside the wall: in front of it, not behind the building
        if (d > reach || (c[0] - m[0]) * n[0] + (c[1] - m[1]) * n[1] <= 0.5) continue;
        if (!best || d < best.d) best = { edge: i, d, len };
      }
    }
  }
  return best?.edge;
}

function inRing(p: XZ, ring: XZ[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The wall of a hangar's door (HANGAR): of MIN_EDGE_M or more, facing the apron or a taxiway, else a
 * road; facing nothing, an arch's first end (an edge across `ridge`, the untold ridge), a box's
 * longest wall. Undefined when no wall is long enough.
 */
export function hangarDoorEdge(outer: XZ[], ridge: XZ, arched: boolean, aprons: XZ[][], taxiways: XZ[][], roads: XZ[][]): number | undefined {
  const lens = outer.map((p, i) => {
    const q = outer[(i + 1) % outer.length];
    return Math.hypot(q[0] - p[0], q[1] - p[1]);
  });
  const ok = (_: number, len: number): boolean => len >= HANGAR.MIN_EDGE_M;
  const facing = facingEdge(outer, ok, aprons, taxiways, HANGAR.APRON_REACH_M) ?? facingEdge(outer, ok, [], roads, GARAGES.ROAD_REACH_M);
  if (facing !== undefined) return facing;
  let edge: number | undefined;
  for (let i = 0; i < outer.length; i++) {
    if (!ok(i, lens[i])) continue;
    const p = outer[i], q = outer[(i + 1) % outer.length];
    const end = Math.abs(((q[0] - p[0]) * ridge[0] + (q[1] - p[1]) * ridge[1]) / lens[i]) < 0.3;
    if (arched ? end && edge === undefined : edge === undefined || lens[i] > lens[edge]) edge = i;
  }
  return edge;
}

/** roof:direction (degrees) that turns an arch's ridge square to edge `i` of `outer` (its span along it) */
export function archDirection(outer: XZ[], i: number): string {
  const p = outer[i], q = outer[(i + 1) % outer.length];
  // roof-shapes roofDirection: [sin r, -cos r], the ridge square to it; the edge's own direction
  const deg = (Math.atan2(q[0] - p[0], -(q[1] - p[1])) * 180) / Math.PI;
  return String(((deg % 360) + 360) % 360);
}

/**
 * Where a garage (building=garage | garages, GARAGES) has its doors: the wall edge of `outer` (ccw:
 * (dz, -dx) is outward) and the doors' centres along it, from its first vertex. The edge is the one
 * whose middle is nearest a road (polylines in the same metres) lying outside it; a row of garages
 * looks only at its long walls. Undefined when no wall takes a door.
 */
export function garageDoors(outer: XZ[], roads: XZ[][], row: boolean): { edge: number; us: number[]; width: number } | undefined {
  const lens = outer.map((p, i) => {
    const q = outer[(i + 1) % outer.length];
    return Math.hypot(q[0] - p[0], q[1] - p[1]);
  });
  const longest = Math.max(0, ...lens);
  const minLen = Math.max(GARAGES.DOOR_W + 0.6, row ? longest * GARAGES.LONG_SHARE : 0);
  let fallback: number | undefined;
  for (let i = 0; i < outer.length; i++) if (lens[i] >= minLen && (fallback === undefined || lens[i] > lens[fallback])) fallback = i;
  const edge = facingEdge(outer, (_, len) => len >= minLen, [], roads, GARAGES.ROAD_REACH_M) ?? fallback;
  if (edge === undefined) return undefined;
  const len = lens[edge];
  const boxes = Math.max(1, Math.floor(len / GARAGES.BOX_M));
  const cw = len / boxes;
  return { edge, us: Array.from({ length: boxes }, (_, k) => (k + 0.5) * cw), width: Math.min(GARAGES.DOOR_W, cw - 0.6) };
}

function closestOnSegment(p: XZ, a: XZ, b: XZ): XZ {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2)) : 0;
  return [a[0] + dx * t, a[1] + dz * t];
}

/**
 * A greenhouse (building=greenhouse): Fethiye's plain is thousands of them, low glass sheds spanning
 * up to hectares. Without a shape or size in OSM: a shallow ridge whatever the footprint (a default
 * pitch over a 50 m span would raise an 8 m roof). Drawn as see-through glass (its walls and roof go to
 * BuildingMeshData.glass, drawn blended with the sun's glints, osm-manager) on a thin frame: posts
 * along the walls, a beam on top of them, rafters across the roof and purlins along it.
 */
export const GREENHOUSE = {
  /** top of the roof above the ground, without height and building:levels */
  HEIGHT_M: 3.8,
  /** the ridge above the eaves, without roof:height, roof:angle and roof:levels */
  ROOF_M: 1.2,
  /** the glass's tint without a colour or material in OSM */
  GLASS: [196, 222, 226] as const,
  /** how much of what is behind the glass it hides (renderer.opacity) */
  OPACITY: 0.35,
  /** the frame: galvanised steel */
  FRAME: [206, 209, 210] as const,
  /** posts along the walls and rafters across the roof this far apart, at most */
  BAY_M: 4,
  /** purlins along the roof (one on the ridge line) this far apart */
  PURLIN_M: 6,
  /** width of a bar of the frame */
  BAR_M: 0.15,
  /** the frame lies this far outside the glass, so no depth fight */
  LIFT_M: 0.04,
};

/** a greenhouse, drawn as glass on a frame */
export function isGlasshouse(tags: Record<string, string>): boolean {
  return (tags['building:part'] || tags.building) === 'greenhouse';
}

function greenhouseDefaults(tags: Record<string, string>, out: Record<string, string>, levels: number | undefined): void {
  if (tags['roof:shape'] === undefined) out['roof:shape'] = 'gabled';
  if (tags['roof:height'] === undefined && tags['roof:angle'] === undefined && tags['roof:levels'] === undefined) {
    out['roof:height'] = String(GREENHOUSE.ROOF_M);
  }
  if (parseLength(tags.height) === undefined && levels === undefined) out.height = String(GREENHOUSE.HEIGHT_M);
}

const defaultTagsCache = new WeakMap<OsmBuilding, Record<string, string>>();
/**
 * withDefaultTags of a building, its footprint in metres about its first vertex (stable across tiles),
 * and without building:architecture the style its start_date and place suggest (ARCH_INFERRED_TAG,
 * inferArchitecture; drawn by styleSeed, so the parts of a building agree)
 */
export function buildingTags(b: OsmBuilding): Record<string, string> {
  let t = defaultTagsCache.get(b);
  if (!t) {
    const ring = b.rings[0];
    t = withDefaultTags(b.tags, ring && ring.length >= 3 ? localXZ(ring) : undefined, styleSeed(b));
    const style = ring?.length ? inferArchitecture(b.tags, ring[0][0], ring[0][1], styleSeed(b)) : undefined;
    if (style) t[ARCH_INFERRED_TAG] = style;
    defaultTagsCache.set(b, t);
  }
  return t;
}

/** Heights and window band shared by silhouettes, collision and night lights. */
type HeightLayout = { h: Readonly<ReturnType<typeof computeHeights>>; band: number };
const heightsCache = new WeakMap<OsmBuilding, HeightLayout>();

function heightsOf(b: OsmBuilding): HeightLayout {
  const cached = heightsCache.get(b);
  if (cached) return cached;
  const tags = buildingTags(b);
  const ring = b.rings[0];
  const shape = roofShape(tags);
  const raw = ring && ring.length >= 3 && shape !== 'flat' ? dedupe(localXZ(ring)) : [];
  let layout: HeightLayout;
  if (raw.length >= 3) {
    const outer = normalizeRing(raw, true);
    const holes = b.rings.slice(1).map((r) => normalizeRing(dedupe(localXZ(r)), false)).filter((r) => r.length >= 3);
    const frame = roofFrame(outer, tags);
    const run = roofSkeleton(shape, frame, outer, holes)?.tMax ?? roofRun(shape, frame);
    const { h, band } = roofLayout(tags, shape, run, frame, outer, holes, firstEdgeOutward(raw));
    layout = { h, band };
  } else {
    layout = { h: computeHeights(tags, undefined, false), band: roofBandHeight(tags, shape, false) };
  }
  Object.freeze(layout.h);
  heightsCache.set(b, layout);
  return layout;
}
export function buildingHeights(b: OsmBuilding): HeightLayout['h'] {
  return heightsOf(b).h;
}

/**
 * Wood (building:material / roof:material, WOOD_FLAG: boards in WORLD_FS): one of these shades per
 * building by its seed — fresh pine, brown, dark stain, weathered, silvered grey; logs darker.
 */
const WOOD_SHADES: Record<string, RGB[]> = {
  wood: [[176, 132, 84], [150, 110, 70], [118, 84, 54], [134, 118, 98], [150, 146, 136]],
  timber: [[176, 132, 84], [150, 110, 70], [118, 84, 54], [134, 118, 98], [150, 146, 136]],
  log: [[150, 106, 64], [130, 92, 56], [104, 72, 46], [120, 106, 88]],
};

const GLAZING_MATERIALS = new Set(['glass', 'glass_block', 'glass_blocks', 'acrylic_glass', 'plexiglass', 'polycarbonate']);
const GLAZING_RGB: RGB = [150, 190, 210];

/** typical colour of an OSM material value (building:material / roof:material) */
const MATERIAL_RGB: Record<string, RGB> = {
  brick: [156, 88, 64], concrete: [150, 150, 150], cement: [150, 150, 150], cement_block: [150, 150, 150],
  concrete_block: [150, 150, 150], cinder_block: [150, 150, 150],
  metal: [128, 132, 138], steel: [128, 132, 138], metal_sheet: [128, 132, 138],
  tin: [150, 154, 158], aluminium: [170, 174, 178], zinc: [140, 146, 152], copper: [96, 160, 140],
  tile: [168, 104, 80], tiles: [168, 104, 80], roof_tiles: [168, 104, 80], clay: [168, 104, 80],
  slate: [72, 76, 84], stone: [150, 140, 125], sandstone: [190, 165, 120], limestone: [200, 190, 165],
  granite: [130, 126, 124], marble: [215, 212, 206],
  timber_framing: [200, 185, 150],
  plaster: [210, 195, 160], plastered: [210, 195, 160], stucco: [210, 195, 160], render: [210, 195, 160], mud: [150, 120, 90],
  thatch: [160, 130, 80], reed: [160, 130, 80], bitumen: [60, 62, 66], tar_paper: [60, 62, 66],
  asphalt: [70, 72, 76], eternit: [140, 140, 140], asbestos: [140, 140, 140], plastic: [180, 180, 180],
  grass: [70, 140, 60], gravel: [140, 136, 130], roofing_felt: [60, 62, 66],
};

const WALL_TEXTURES = new Map<string, number>([
  ['brick', BUILDING_TEXTURE.BRICK],
  ['plaster', BUILDING_TEXTURE.PLASTER], ['plastered', BUILDING_TEXTURE.PLASTER],
  ['stucco', BUILDING_TEXTURE.PLASTER], ['render', BUILDING_TEXTURE.PLASTER],
  ['cement_block', BUILDING_TEXTURE.CEMENT_BLOCK], ['concrete_block', BUILDING_TEXTURE.CEMENT_BLOCK],
  ['cinder_block', BUILDING_TEXTURE.CEMENT_BLOCK],
]);
const ROOF_TEXTURES = new Map<string, number>([
  ['roof_tiles', BUILDING_TEXTURE.ROOF_TILE], ['tile', BUILDING_TEXTURE.ROOF_TILE], ['tiles', BUILDING_TEXTURE.ROOF_TILE],
  ['metal', BUILDING_TEXTURE.ROOF_METAL], ['metal_sheet', BUILDING_TEXTURE.ROOF_METAL],
  ['steel', BUILDING_TEXTURE.ROOF_METAL], ['tin', BUILDING_TEXTURE.ROOF_METAL], ['aluminium', BUILDING_TEXTURE.ROOF_METAL],
  ['zinc', BUILDING_TEXTURE.ROOF_METAL], ['copper', BUILDING_TEXTURE.ROOF_METAL],
  ['tar_paper', BUILDING_TEXTURE.ROOF_FELT], ['roofing_felt', BUILDING_TEXTURE.ROOF_FELT], ['bitumen', BUILDING_TEXTURE.ROOF_FELT],
]);

const materialValue = (tag: string | undefined): string => tag?.split(';')[0].trim().toLowerCase().replace(/[\s-]+/g, '_') ?? '';

export function wallTextureOf(material: string | undefined): number {
  return WALL_TEXTURES.get(materialValue(material)) ?? 0;
}

/**
 * Wall colours of a building with no colour and no material in OSM: a palette per kind of building, each
 * entry [colour, weight], all of low saturation. Industrial: greys, whites, grey-blues. Residential:
 * warm (beige, sand, cream, brick), rarely grey or white. Commercial: anything but brick. Schools and
 * kindergartens: pale blue and white.
 */
type Palette = [RGB, number][];
const WALL_PALETTES: Record<string, Palette> = {
  residential: [
    [[222, 205, 175], 3], [[210, 195, 160], 3], [[235, 225, 200], 2], [[225, 190, 160], 2], [[220, 192, 140], 1],
    [[150, 96, 76], 3], [[128, 82, 66], 1], [[170, 170, 168], 1], [[236, 234, 228], 1],
  ],
  industrial: [
    [[175, 175, 175], 3], [[140, 142, 145], 3], [[112, 116, 122], 1], [[232, 232, 228], 2],
    [[150, 165, 180], 3], [[185, 198, 210], 2], [[120, 135, 150], 1],
  ],
  commercial: [
    [[238, 236, 230], 3], [[180, 180, 178], 2], [[222, 205, 175], 2], [[210, 195, 160], 1], [[170, 195, 210], 2],
    [[190, 210, 225], 1], [[190, 210, 185], 1], [[235, 222, 170], 1], [[225, 185, 165], 1], [[150, 165, 180], 1],
    [[100, 104, 110], 1],
  ],
  school: [[[185, 210, 230], 3], [[160, 195, 225], 2], [[234, 237, 240], 3], [[215, 225, 235], 2]],
  civic: [[[238, 236, 230], 3], [[200, 200, 198], 2], [[235, 225, 200], 2], [[210, 195, 160], 1], [[235, 222, 170], 1]],
  religious: [[[240, 238, 232], 3], [[210, 195, 160], 2], [[235, 222, 170], 2], [[235, 225, 200], 2]],
  agricultural: [[[130, 100, 75], 3], [[150, 96, 76], 2], [[160, 160, 158], 2], [[200, 185, 155], 1]],
  mixed: [
    [[222, 205, 175], 2], [[210, 195, 160], 2], [[236, 234, 228], 2], [[180, 180, 178], 2], [[150, 96, 76], 2],
    [[225, 190, 160], 1], [[150, 165, 180], 1], [[235, 225, 200], 1],
  ],
};
const PALETTE_OF_TYPE: Record<string, string> = {};
for (const [palette, types] of Object.entries({
  residential: 'house detached semidetached_house terrace residential apartments bungalow dormitory cabin hut farm static_caravan',
  industrial: 'industrial warehouse manufacture factory hangar storage_tank silo service transformer_tower garage garages shed roof carport bunker digester',
  commercial: 'commercial retail office supermarket kiosk hotel shop mall train_station transportation parking',
  school: 'school kindergarten',
  civic: 'hospital university college public civic government townhall fire_station sports_hall',
  religious: 'church cathedral chapel mosque temple synagogue religious monastery',
  agricultural: 'barn farm_auxiliary stable cowshed sty',
})) for (const t of types.split(' ')) PALETTE_OF_TYPE[t] = palette;

/** the palette for a building type (unknown and `yes`: mixed) */
export function wallPalette(type: string): Palette {
  return WALL_PALETTES[PALETTE_OF_TYPE[type] ?? 'mixed'];
}

function pickWeighted(p: Palette, t: number): RGB {
  const total = p.reduce((s, [, w]) => s + w, 0);
  let x = t * total;
  for (const [c, w] of p) {
    if (x < w) return c;
    x -= w;
  }
  return p[p.length - 1][0];
}

/** any colour as it is: lit and fogged in the shader like the terrain (palette.ts) */
const rgbRamp = (c: RGB) => colourOf(c);

/** a colour tag written as a CSS name ("red", "light grey"), not as an exact hex or rgb() value */
function isNamedColor(v: string): boolean {
  return CSS_COLORS[colourName(v)] !== undefined;
}

/** hue in degrees, saturation and value 0..1 */
function hsv([r, g, b]: RGB): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, max ? d / max : 0, max / 255];
}

/** a named colour's saturation is kept up to this: a building shade, not a CSS swatch */
const MUTED_MAX_SATURATION = 0.45;
/** a named colour's lightness is kept to this range: no pure white or black buildings */
const MUTED_LIGHTNESS: [number, number] = [0.15, 0.85];

/** hue in degrees, saturation and value 0..1 → RGB 0..255 */
function fromHsv(h: number, s: number, v: number): RGB {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [f(5), f(3), f(1)];
}

/**
 * A CSS-named colour → a muted colour of its hue: lightness clamped to MUTED_LIGHTNESS, saturation
 * to MUTED_MAX_SATURATION, the hue kept. "red" on a wall reads as a red-brown facade, not a swatch.
 */
export function mutedColour(c: RGB): RGB {
  const max = Math.max(...c), min = Math.min(...c);
  const l = (max + min) / 510;
  const lc = Math.min(MUTED_LIGHTNESS[1], Math.max(MUTED_LIGHTNESS[0], l));
  const t = c.map((v) => Math.max(0, Math.min(255, v + (lc - l) * 255))) as unknown as RGB; // lightness clamped, hue kept
  const [h, s, v] = hsv(t);
  // a little under the cap, so rounding to 8 bits per channel stays within it
  return s <= MUTED_MAX_SATURATION ? t : fromHsv(h, MUTED_MAX_SATURATION - 0.005, v);
}

/**
 * What a colour name in OSM means on a building: a category, not a swatch. Mappers tag "red" for red
 * brick, "yellow" for ochre plaster, "green" for a painted metal roof (OSM, Moscow and Fethiye: almost
 * every building:colour / roof:colour is a CSS name), so a name gives the real-world shade it stands
 * for. An exact hex or rgb() value is someone's measurement and stays as tagged (a red #D2242B shop).
 * Keys: the CSS name normalised as in parseColor. Names not listed: mutedColour of the CSS value.
 */
const NAMED_WALL_RGB: Record<string, RGB> = {
  white: [232, 230, 224], snow: [232, 230, 224], ivory: [232, 230, 220], whitesmoke: [226, 226, 222],
  lightgrey: [196, 196, 192], lightgray: [196, 196, 192], gainsboro: [200, 200, 196], silver: [186, 188, 188],
  grey: [150, 150, 148], gray: [150, 150, 148], darkgrey: [122, 122, 120], darkgray: [122, 122, 120],
  dimgrey: [104, 104, 104], dimgray: [104, 104, 104], black: [62, 62, 64],
  beige: [218, 204, 174], tan: [196, 172, 136], wheat: [222, 204, 164],
  // ochre plaster, the "yellow" of Moscow's and Istanbul's old houses
  yellow: [222, 194, 122], lightyellow: [234, 222, 176], gold: [214, 180, 102], khaki: [196, 184, 136],
  // orange brick and terracotta plaster
  orange: [206, 136, 88], darkorange: [192, 118, 72], coral: [212, 140, 112], salmon: [214, 156, 132],
  // red brick
  red: [152, 76, 58], darkred: [120, 58, 48], firebrick: [140, 66, 52], crimson: [150, 64, 60],
  indianred: [168, 92, 78], maroon: [112, 58, 50], brown: [122, 88, 66], saddlebrown: [112, 76, 52],
  sienna: [140, 90, 64], chocolate: [150, 96, 64], peru: [176, 124, 82],
  pink: [222, 178, 166], lightpink: [228, 190, 180], hotpink: [212, 150, 150],
  green: [124, 150, 114], lightgreen: [180, 202, 162], darkgreen: [70, 98, 72], olive: [128, 128, 92],
  blue: [98, 126, 162], lightblue: [172, 196, 214], darkblue: [70, 86, 120], navy: [64, 78, 110],
  skyblue: [160, 192, 216], turquoise: [118, 176, 170], teal: [80, 128, 126], cyan: [150, 196, 200],
  violet: [168, 140, 168], purple: [122, 92, 122], lavender: [200, 196, 214], magenta: [168, 108, 148],
};
/** a roof's own reading of the names that differ from a wall's: painted sheet metal, tiles, felt */
const NAMED_ROOF_RGB: Record<string, RGB> = {
  red: [146, 70, 54], green: [74, 110, 82], lightgreen: [118, 150, 112], blue: [78, 102, 132],
  lightblue: [128, 152, 172], brown: [104, 74, 58], yellow: [196, 170, 110], orange: [176, 108, 74],
};

const colourName = (v: string): string => v.split(';')[0].trim().toLowerCase().replace(/[\s_-]+/g, '');

/**
 * The 16 CGA RGBI colours (#AA0000, #FFFF55, ...) plus unadjusted dark yellow (#AAAA00) and the 14
 * remaining basic 16-colour VGA/CSS1 swatches (#FF0000, #008000, #C0C0C0, ...) as the names they
 * stand for: a mapper picking one of a stock palette's swatches meant a category ("red", "yellow"),
 * not a measured shade, so these exact values read like CSS names (namedBuildingColour). Keys: `r,g,b`.
 */
const CGA_NAMES: Record<string, string> = {
  // 16 IBM CGA RGBI colours (plus unadjusted 170,170,0 dark yellow)
  '0,0,0': 'black', '0,0,170': 'blue', '0,170,0': 'green', '0,170,170': 'teal',
  '170,0,0': 'red', '170,0,170': 'magenta', '170,85,0': 'brown', '170,170,0': 'olive',
  '170,170,170': 'lightgrey', '85,85,85': 'darkgrey', '85,85,255': 'lightblue',
  '85,255,85': 'lightgreen', '85,255,255': 'cyan', '255,85,85': 'indianred',
  '255,85,255': 'violet', '255,255,85': 'yellow', '255,255,255': 'white',
  // 14 remaining basic 16-colour VGA/CSS1 swatches (black and white shared above)
  '128,0,0': 'maroon', '0,128,0': 'green', '128,128,0': 'olive', '0,0,128': 'navy',
  '128,0,128': 'purple', '0,128,128': 'teal', '192,192,192': 'silver', '128,128,128': 'grey',
  '255,0,0': 'red', '0,255,0': 'lime', '255,255,0': 'yellow', '0,0,255': 'blue',
  '255,0,255': 'magenta', '0,255,255': 'cyan',
};

/** the colour name a tag value stands for: a CSS name as written, a CGA/VGA swatch's name, else undefined */
function categoryName(v: string, c: RGB): string | undefined {
  return isNamedColor(v) ? v : CGA_NAMES[c.join(',')];
}

/** the shade a CSS colour name stands for on a wall or a roof (NAMED_WALL_RGB), else mutedColour */
export function namedBuildingColour(name: string, roof: boolean, css: RGB): RGB {
  const n = colourName(name);
  if (roof && Object.hasOwn(NAMED_ROOF_RGB, n)) return NAMED_ROOF_RGB[n];
  return Object.hasOwn(NAMED_WALL_RGB, n) ? NAMED_WALL_RGB[n] : mutedColour(css);
}

/**
 * Ramp of the first usable colour among the colour tags (a CSS name or a CGA / basic 16-colour
 * swatch: the shade it stands for, namedBuildingColour; any other hex or rgb() value as tagged),
 * else of the material's colour. The colour keys of a roof begin with roof:colour.
 */
export function taggedMaterialRamp(tags: Record<string, string>, colourKeys: readonly string[], material: string | undefined, t: number): number | undefined {
  const mat = materialValue(material);
  const wood = Object.hasOwn(WOOD_SHADES, mat) ? WOOD_SHADES[mat] : undefined;
  // boards whatever the colour: a painted wooden house is still boards
  const boards = (ramp: number) => (wood ? (ramp | WOOD_FLAG) >>> 0 : ramp);
  const roof = colourKeys[0]?.startsWith('roof:') ?? false;
  for (const k of colourKeys) {
    const c = parseColor(tags[k]);
    if (!c) continue;
    const name = categoryName(tags[k], c);
    return boards(rgbRamp(name !== undefined ? namedBuildingColour(name, roof, c) : c));
  }
  if (wood) return boards(rgbRamp(wood[Math.min(wood.length - 1, Math.floor(t * wood.length))]));
  if (GLAZING_MATERIALS.has(mat)) return rgbRamp(GLAZING_RGB);
  return Object.hasOwn(MATERIAL_RGB, mat) ? rgbRamp(MATERIAL_RGB[mat]) : undefined;
}

/**
 * Wall colour from OSM (Simple 3D Buildings: building:colour, then building:material), else one of
 * its architectural style's colours (arch-styles), else of the type's palette (wallPalette),
 * deterministic by the building seed. CSS colour names and CGA / basic 16-colour codes are read as
 * the building shade they stand for (namedBuildingColour); other hex or rgb() values stay as tagged.
 */
export function wallRamp(tags: Record<string, string>, seed = 0.5): number {
  const t = (seed * 104729 + 0.5) % 1; // a draw decorrelated from the roof's (roofRamp)
  const tagged = taggedMaterialRamp(tags, ['building:colour', 'building:color', 'colour', 'color'], tags['building:material'], t);
  if (tagged !== undefined) return tagged;
  // the parts of one building: one palette (overpass shareStyleInParts)
  const type = tags[STYLE_TYPE_TAG] || tags['building:part'] || tags.building || 'yes';
  if (type === 'greenhouse') return rgbRamp([...GREENHOUSE.GLASS]);
  // a building of an architectural style: that style's colours
  return rgbRamp(pickWeighted(archProfile(tags)?.walls ?? wallPalette(type), t));
}

/** a style's detail colour (cornices, belts): its trim, else the wall's a little lighter (a material wall: as it is) */
export function trimRamp(arch: ArchProfile, wRamp: number): number {
  if (arch.trim) return rgbRamp(arch.trim);
  if (isMaterial(wRamp)) return wRamp;
  const [r, g, b] = rgbOf(wRamp);
  return colour(r + (255 - r) * 0.25, g + (255 - g) * 0.25, b + (255 - b) * 0.25);
}

/** the pitched roof of a building up to this height (wall + roof, above its base) may be orange */
const LOW_RISE_MAX_M = 12;
// roof colours when OSM gives none: shares of the 0..1 seed
const ROOF_GREY: RGB[] = [[168, 168, 168], [144, 144, 144], [128, 128, 132]];
const ROOF_DARK_GREY: RGB[] = [[96, 96, 98], [80, 80, 84], [64, 64, 68]];
// terracotta as weathered tiles look from the air (aerial panorama of Fethiye: 171, 122, 103 lit)
const ROOF_ORANGE: RGB[] = [[164, 104, 82], [150, 94, 74], [178, 118, 92]];
/**
 * In a warm climate (a mean year at sea level of WARM_ROOF_C and up: the Mediterranean and warmer)
 * an untagged roof is terracotta or pale concrete, never the dark slate and felt of the north:
 * flat roofs whitewashed or bare concrete under solar water heaters, as over Fethiye.
 */
export const WARM_ROOFS = { MIN_C: 15, ORANGE_LOW_RISE: 0.6 } as const;
const ROOF_PALE: RGB[] = [[204, 202, 196], [186, 184, 178], [166, 164, 160]];

/** deterministic 0..1 seed of a building from its first footprint vertex (stable when a tile is rebuilt) */
export function buildingSeed(ring: LonLat[] | undefined): number {
  if (!ring?.length) return 0.5;
  return hash01(ring[0][0] * 1e5, ring[0][1] * 1e5, 0);
}

/**
 * The seed a building draws its untagged colours by: of the vertex the parts of its building share
 * (overpass STYLE_AT_TAG: they all look alike), else of its own first vertex.
 */
export function styleSeed(b: OsmBuilding): number {
  const at = b.tags[STYLE_AT_TAG]?.split(',').map(Number);
  return at?.length === 2 && at.every(Number.isFinite) ? buildingSeed([at as LonLat]) : buildingSeed(b.rings[0]);
}

/** the roof is drawn flat: no roof:shape (or `flat`), or no height left for a shaped roof */
export function isFlatRoof(tags: Record<string, string>): boolean {
  return roofShape(tags) === 'flat' || computeHeights(tags).roof < 0.01;
}

/** any colour → the pure grey of its luminance */
function greyRamp(c: RGB): number {
  const y = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  return colourOf([y, y, y]);
}

/**
 * Roof colour from OSM (roof:colour, then roof:material) — OSM wins over every default. Without either:
 * pseudo-random but deterministic by seed: grey or dark grey, and for low-rise pitched roofs also orange
 * (an untagged flat roof is always grey). At `latDeg` in a warm climate (WARM_ROOFS): terracotta for
 * more of the low-rise pitched roofs, pale concrete for the rest.
 */
export function roofRamp(tags: Record<string, string>, seed = 0.5, latDeg?: number): number {
  const tagged = taggedMaterialRamp(tags, ['roof:colour', 'roof:color'], tags['roof:material'], (seed * 7919) % 1);
  if (tagged !== undefined) return tagged;
  // an arched hangar's vault is its body: the walls' colour (wallRamp, same seed)
  if (tags[ARCHED_TAG] === 'yes') return wallRamp(tags, seed);
  if (isGlasshouse(tags)) return rgbRamp([...GREENHOUSE.GLASS]);
  const flat = isFlatRoof(tags);
  const h = computeHeights(tags);
  const lowRise = !flat && h.wall + h.roof <= LOW_RISE_MAX_M && tags.building !== 'industrial' && tags.building !== 'warehouse';
  const pick = (list: RGB[], t: number) => list[Math.min(list.length - 1, Math.floor(t * list.length))];
  const t = (seed * 7919) % 1; // second, decorrelated draw for the shade inside the group
  if (latDeg !== undefined && climateTemperature(latDeg, 0) >= WARM_ROOFS.MIN_C) {
    if (lowRise && seed < WARM_ROOFS.ORANGE_LOW_RISE) return rgbRamp(pick(ROOF_ORANGE, t));
    return greyRamp(pick(ROOF_PALE, t));
  }
  const [orange, grey] = lowRise ? [0.45, 0.8] : [0, 0.5];
  if (seed < orange) return rgbRamp(pick(ROOF_ORANGE, t));
  return greyRamp(pick(seed < grey ? ROOF_GREY : ROOF_DARK_GREY, t));
}

type V3 = [number, number, number];

/** drop repeated vertices and the closing duplicate of an OSM ring */
function dedupe(ring: XZ[]): XZ[] {
  const out: XZ[] = [];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4) out.push(p);
  }
  while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-4) out.pop();
  return out;
}

function bbox(ring: XZ[]): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of ring) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

/** area centroid of a ring (the vertex mean drifts toward densely noded curves) */
function areaCentroid(ring: XZ[]): XZ {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f;
    cx += (ring[j][0] + ring[i][0]) * f;
    cz += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [cx / (3 * a), cz / (3 * a)];
}

/** outward normal of the first edge of the ring as drawn in OSM: the low side of a skillion (OSM-4D) */
function firstEdgeOutward(ring: XZ[]): XZ | undefined {
  if (ring.length < 3) return undefined;
  const [p, q] = ring;
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
  if (len < 1e-9) return undefined;
  const n: XZ = [(q[1] - p[1]) / len, -(q[0] - p[0]) / len];
  // the interior lies on the side of positive signed area
  return ringAreaXZ(ring) > 0 ? n : [-n[0], -n[1]];
}

function ringAreaXZ(ring: XZ[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return a / 2;
}

/** a point inside a ring (even-odd) */
function insideXZ(p: XZ, ring: XZ[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function normalizeRing(ring: XZ[], ccw: boolean): XZ[] {
  const area = ringAreaXZ(ring);
  if ((area > 0) !== ccw) return [...ring].reverse();
  return ring;
}

function lerpXZ(p: XZ, q: XZ, t: number): XZ {
  return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
}

/** The outer ring is CCW and courtyard rings are CW, so the wall's exterior is to the right. */
function outwardNormal(p: XZ, q: XZ): XZ {
  const dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
  return [dz / len, -dx / len];
}

function offsetCorner(p: XZ, a: XZ, b: XZ, width: number): XZ {
  const denom = 1 + a[0] * b[0] + a[1] * b[1];
  // Cap the miter at near-reversal corners.
  if (denom < 0.2) return [p[0] + b[0] * width, p[1] + b[1] * width];
  const k = width / denom;
  return [p[0] + (a[0] + b[0]) * k, p[1] + (a[1] + b[1]) * k];
}

function segmentsMeet(a: XZ, b: XZ, c: XZ, d: XZ): boolean {
  for (const k of [0, 1] as const) {
    if (Math.max(a[k], b[k]) < Math.min(c[k], d[k]) || Math.max(c[k], d[k]) < Math.min(a[k], b[k])) return false;
  }
  const side = (p: XZ, q: XZ, r: XZ) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}

/** Skip a contour if the offset would fold over in a narrow courtyard or across a recess. */
function offsetEaves(ring: XZ[], width: number): XZ[] | undefined {
  const n = ring.length;
  const normals = ring.map((p, i) => outwardNormal(p, ring[(i + 1) % n]));
  const outline = ring.map((p, i) => offsetCorner(p, normals[(i + n - 1) % n], normals[i], width));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [a, b] = [outline[i], outline[j]];
    const [nx, nz] = normals[i];
    if ((b[0] - a[0]) * -nz + (b[1] - a[1]) * nx <= 0) return undefined;
    for (let k = 0; k < n; k++) {
      const next = (k + 1) % n;
      if (segmentsMeet(a, b, ring[k], ring[next])) return undefined;
      if (k >= i + 2 && next !== i && segmentsMeet(a, b, outline[k], outline[next])) return undefined;
    }
  }
  return outline;
}

function planarEaveSurface(roof: PlanarRoof, shape: string, rise: number): Pick<PlanarRoof, 'planes' | 'field'> {
  const planes = roof.planes.slice(0, -1);
  if (shape !== 'skillion' && shape !== 'butterfly') return { planes, field: roof.extendedField };
  // Preserve the mapped top height where a roof slopes up toward its edge.
  planes.push([0, 0, rise]);
  return { planes, field: (p) => Math.min(rise, roof.extendedField(p)) };
}

/** On a convex pyramid, each edge and the apex determine one of the roof planes. */
function pyramidSurface(ring: XZ[], apex: XZ, rise: number): Pick<PlanarRoof, 'planes' | 'field'> | undefined {
  const planes: Plane[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const [nx, nz] = outwardNormal(p, ring[(i + 1) % ring.length]);
    const c = nx * p[0] + nz * p[1];
    const run = c - nx * apex[0] - nz * apex[1];
    if (run <= 0.001 || ring.some(([x, z]) => nx * x + nz * z > c + 0.001)) return undefined;
    planes.push([-nx * rise / run, -nz * rise / run, c * rise / run]);
  }
  return { planes, field: (p) => Math.min(...planes.map((pl) => evalPlane(pl, p))) };
}

function supportsEaves(tags: Record<string, string>, shape: string): boolean {
  return isPitchedRoof(shape) && tags[BOOTH_TAG] !== 'yes' && !isGlasshouse(tags)
    && !isCanopy(tags) && tags['building:part'] !== 'roof' && !isRuin(tags);
}

type EavesLayout = {
  rings: { wall: XZ[]; outline: XZ[] }[];
  drop: number;
  pyramid?: ReturnType<typeof pyramidSurface>;
};

function eavesLayout(tags: Record<string, string>, shape: string, rise: number, run: number, frame: RoofFrame, outer: XZ[], holes: XZ[][], firstEdgeOut?: XZ): EavesLayout | undefined {
  let slope = rise / run;
  if (shape === 'skillion') {
    const roof = roofModel(shape, frame, rise, outer, tags, firstEdgeOut);
    if (roof.kind === 'planar') slope = Math.hypot(roof.planes[0][0], roof.planes[0][1]);
  }
  const pyramid = shape === 'pyramidal' ? pyramidSurface(outer, areaCentroid(outer), rise) : undefined;
  if (shape === 'pyramidal' && !pyramid) return undefined;

  const width = slope >= EAVES.STEEP_SLOPE - 1e-6 ? EAVES.STEEP_M : EAVES.SHALLOW_M;
  const rings: EavesLayout['rings'] = [];
  for (const wall of [outer, ...holes]) {
    const outline = offsetEaves(wall, width);
    if (outline) rings.push({ wall, outline });
  }
  return rings.length ? { rings, drop: width * slope, pyramid } : undefined;
}

/** Decide the band from the same outlines that will actually produce eaves. */
function roofLayout(tags: Record<string, string>, shape: string, run: number, frame: RoofFrame, outer: XZ[], holes: XZ[][], firstEdgeOut?: XZ) {
  const eligible = supportsEaves(tags, shape);
  let h = computeHeights(tags, run, eligible);
  const eaves = eligible && h.roof >= 0.01 ? eavesLayout(tags, shape, h.roof, run, frame, outer, holes, firstEdgeOut) : undefined;
  if (!eaves && eligible && roofBandHeight(tags, shape, true)) h = computeHeights(tags, run, false);
  return { h, band: roofBandHeight(tags, shape, eaves !== undefined), eaves };
}

/**
 * A house on a slope stands at the highest ground under its outline, on a plinth down to the lowest
 * (nothing of it buried in the hill), but never more than this over the lowest ground: on steeper
 * ground it is cut into the hill by the rest
 */
export const PLINTH_MAX_M = 6;
/** a plinth reaches this far into the ground under its lowest point: no gap where the ground dips between outline points */
const PLINTH_SINK_M = 0.5;
/** a plinth's colour without the terrain's: earth */
const PLINTH_EARTH = snowy(colour(112, 94, 70));

/**
 * Where a building stands: `base` the foot of its walls (the highest ground under its outline and
 * the midpoints of its edges, at most PLINTH_MAX_M over the lowest), `low` the lowest ground there
 * (both at least sea level)
 */
const footingCache = new WeakMap<HeightSampler, WeakMap<ReadonlyArray<LonLat>, { base: number; low: number }>>();
/** buildingFooting of a building's own outline, once per sampler (silhouettes and night lights) */
function outlineFooting(ring: ReadonlyArray<LonLat>, sampleHeight: HeightSampler): { base: number; low: number } {
  let of = footingCache.get(sampleHeight);
  if (!of) footingCache.set(sampleHeight, (of = new WeakMap()));
  let f = of.get(ring);
  if (!f) of.set(ring, (f = buildingFooting(ring, sampleHeight)));
  return f;
}
/** the footings told by FOOTING_TAG (the ground a building's parts share), once per sampler */
const toldCache = new WeakMap<HeightSampler, Map<string, { base: number; low: number }>>();

/** Buildings and their parts take the pad's absolute height even when another tile owns their meshes. */
export function applyBuildingFootings(buildings: OsmBuilding[], pads: ReadonlyArray<Pad>): OsmBuilding[] {
  const bases = new Map<string, number>();
  for (const p of pads) {
    if (p.arenaOutline !== undefined) bases.set(p.arenaOutline, p.h0);
    for (const outline of p.buildingOutlines ?? []) bases.set(outline, p.h0);
  }
  if (!bases.size) return buildings;
  return buildings.map((b) => {
    const own = b.rings[0] && bases.get(outlineKey(b.rings[0]));
    const base = own ?? bases.get(b.tags[FOOTING_TAG]);
    return base === undefined ? b : { ...b, tags: { ...b.tags, [PAD_BASE_TAG]: String(base) } };
  });
}

/**
 * Where a building or a part stands: its own outline's footing, or for a part with FOOTING_TAG the
 * base of the footing its building's parts share (overpass shareStyleInParts), `low` the lowest ground
 * under both (the plinth goes down to it).
 */
export function standingOf(tags: Record<string, string>, ownRing: ReadonlyArray<LonLat>, sampleHeight: HeightSampler, own = outlineFooting(ownRing, sampleHeight)): { base: number; low: number } {
  const padBase = Number(tags[PAD_BASE_TAG]);
  if (Number.isFinite(padBase)) return { base: padBase, low: Math.min(padBase, own.low) };
  const told = tags[FOOTING_TAG];
  if (told === undefined) return own;
  let tc = toldCache.get(sampleHeight);
  if (!tc) toldCache.set(sampleHeight, (tc = new Map()));
  let f = tc.get(told);
  if (!f) tc.set(told, (f = buildingFooting(told.split(' ').map((p) => p.split(',').map(Number) as LonLat), sampleHeight)));
  return { base: f.base, low: Math.min(f.low, own.low) };
}
export function buildingFooting(ring: ReadonlyArray<LonLat>, sampleHeight: HeightSampler): { base: number; low: number } {
  let lo = Infinity, hi = -Infinity;
  const at = (lon: number, lat: number) => {
    const h = sampleHeight(lon, lat);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  };
  for (let i = 0; i < ring.length; i++) {
    const [lon, lat] = ring[i], [lon2, lat2] = ring[(i + 1) % ring.length];
    at(lon, lat);
    at((lon + lon2) / 2, (lat + lat2) / 2);
  }
  if (!Number.isFinite(lo)) return { base: 0, low: 0 };
  const low = Math.max(lo, 0);
  return { base: Math.max(Math.min(hi, lo + PLINTH_MAX_M), 0), low };
}

function buildingLightVolumes(opts: BuildingMeshOptions, toXZ: (ll: LonLat) => XZ): BuildingLightVolume[] {
  // Owned buildings may have updated pad tags. Their original rings still identify the same footprint.
  const footprints = new Map((opts.nearbyBuildings ?? []).map((b) => [b.rings, b]));
  for (const b of opts.buildings) footprints.set(b.rings, b);
  const volumes: BuildingLightVolume[] = [];
  for (const b of footprints.values()) {
    if (b.boardingBridge) continue;
    const tags = buildingTags(b);
    const ring = b.rings[0];
    if ((ring?.length ?? 0) < 3 || isRuin(tags) || isCanopy(tags) || isGlasshouse(tags)) continue;
    const rings = b.rings.map((r, i) => normalizeRing(dedupe(r.map(toXZ)), i === 0));
    if (rings[0].length < 3) continue;
    const { h, band } = heightsOf(b);
    const { base, low } = standingOf(tags, ring, opts.sampleHeight);
    const bottom = base + h.min, top = bottom + h.wall;
    const glass = GLAZING_MATERIALS.has(materialValue(tags['building:material']));
    const carPark = isCarPark(tags);
    const windowBase = bottom + (h.min < 0.5 && !glass && !carPark ? FACADE_ZONES.PLINTH_M : 0);
    const windowTop = top - band;
    volumes.push({
      owner: b.rings, rings: rings.filter((r) => r.length >= 3),
      base: h.min < 0.5 ? Math.min(bottom, low) : bottom, top,
      windowBase, windowTop, allNight: isAllNight(tags),
      aperture: hasFacadeZones(tags) && windowTop - windowBase >= WINDOWS.MIN_WALL_M ? (glass ? 1.6 : carPark ? 0.65 : 1) : 0,
    });
  }
  return volumes;
}

export function buildBuildingMesh(opts: BuildingMeshOptions): BuildingMeshData {
  const { tile, buildings, sampleHeight } = opts;
  const center = tileCenter(tile);
  const silhouettes: number[] = [];
  // the small parts go to their own arrays, appended after the rest (coreVertexCount)
  const batch = () => ({
    verts: [] as number[], ramps: [] as number[], win: [] as number[], packed: [] as PackedMesh[], count: 0,
    spill: [] as number[], packedSpill: [] as Uint32Array[],
  });
  const core = batch(), small = batch(), glass = batch();
  // Keep doubles while a roof or footing still reads its own geometry. Pack completed
  // buildings in batches so the worker heap only holds a small part of the tile at once.
  const batchVertices = 8192;
  const pack = (buf: typeof core): void => {
    if (!buf.ramps.length) return;
    buf.packed.push(packMesh({ verts: buf.verts, ramps: buf.ramps, attrs: buf === glass ? undefined : buf.win }));
    if (buf.spill.length) buf.packedSpill.push(new Uint32Array(buf.spill));
    buf.count += buf.ramps.length;
    buf.verts.length = buf.ramps.length = buf.win.length = buf.spill.length = 0;
  };
  let verts = core.verts;
  let ramps = core.ramps;
  let win = core.win;
  const acs: number[] = [];
  const coreKinds = new KindRuns();
  const smallKinds = new KindRuns();
  const coreFeet: number[] = [];
  const smallFeet: number[] = [];
  type TextureRun = { first: number; end: number; id: number };
  const coreTextures: TextureRun[] = [], smallTextures: TextureRun[] = [];
  const eaveShades: { first: number; bottomA: number; bottomC: number; topA: number; topC: number }[] = [];
  const eaveShadeTop = 1 + EAVES.FASCIA_M / EAVE_SHADE_M;
  const markTexture = (runs: TextureRun[], first: number, end: number, id: number): void => {
    if (id && first < end) runs.push({ first, end, id });
  };
  /** a vertex from `from` on with no window attributes gets v = its height over `foot` (BuildingMeshData.windows) */
  const markFoot = (buf: typeof core, from: number, foot: number): void => {
    for (let v = from; v < buf.ramps.length; v++) {
      const w = v * WINDOW_ATTR_FLOATS;
      if (buf.win[w] === 0 && buf.win[w + 1] === 0 && buf.win[w + 2] === 0 && buf.win[w + 3] === 0 && buf.win[w + 4] === 0) {
        buf.win[w + 1] = buf.verts[v * 6 + 1] - foot;
      }
    }
  };
  const detail = <T>(make: () => T): T => {
    ({ verts, ramps, win } = small);
    try { return make(); } finally { ({ verts, ramps, win } = core); }
  };

  const toXZ = (ll: LonLat): XZ => {
    const [e, n] = latLonToEnu(center, ll[1], ll[0], 0);
    return [e, -n];
  };
  const lighting = opts.bakeWindowLight && buildings.length ? indexBuildingLights(buildingLightVolumes(opts, toXZ)) : undefined;
  let hasSpill = false;
  const spillSamples = new Map<number, number>();
  // Each cache is local to one building. The position wraps every 8 km.
  const spillCellCount = 16384;
  const spillCell = (m: number): number => Math.round(m * 2) & (spillCellCount - 1);
  const bakeSpill = (buf: typeof core, start: number, owner: object): void => {
    if (!lighting) return;
    const v = buf.verts;
    for (let i = start; i < buf.ramps.length; i++) {
      const j = i * 6;
      const x = v[j], y = v[j + 1], z = v[j + 2];
      const nx = v[j + 3], ny = v[j + 4], nz = v[j + 5];
      // Reuse samples at shared corners and on nearby trim with the same orientation.
      const normal = (Math.round(nx * 4) + 4) * 81 + (Math.round(ny * 4) + 4) * 9 + Math.round(nz * 4) + 4;
      const column = spillCell(x) * spillCellCount + spillCell(z);
      const key = (column * spillCellCount + spillCell(y)) * 1024 + normal;
      let light = spillSamples.get(key);
      if (light === undefined) {
        light = lighting.at(owner, x, y, z, nx, ny, nz);
        spillSamples.set(key, light);
      }
      buf.spill.push(light);
      hasSpill ||= light !== 0;
    }
  };
  const roofNeighbors = (opts.nearbyBuildings ?? buildings).filter(({ tags, rings }) =>
    tags.building !== 'roof' && tags['building:part'] !== 'roof' && !isCanopy(tags) && !isRuin(tags) && (rings[0]?.length ?? 0) >= 3);
  const supportFootprints = new WeakMap<OsmBuilding, { rings: XZ[][]; box: ReturnType<typeof bbox> }>();
  const supportFootprint = (b: OsmBuilding) => {
    let projected = supportFootprints.get(b);
    if (!projected) {
      const rings = b.rings.map((ring) => ring.map(toXZ));
      projected = { rings, box: bbox(rings[0]) };
      supportFootprints.set(b, projected);
    }
    return projected;
  };
  const entrances = entranceGrid((opts.points ?? []).filter(({ tags }) => tags.amenity === 'loading_dock' || (tags.entrance !== undefined && tags.entrance !== 'no')), toXZ, sampleHeight);
  const boxed = (lines: LonLat[][] | undefined) => (lines ?? []).map((r) => {
    const pts = r.map(toXZ);
    return { pts, box: bbox(pts) };
  });
  const coveredRoads = (opts.coveredRoads ?? []).filter(isCoveredRoad).flatMap((line) => {
    const points = dedupe(line.points.map(toXZ));
    return points.length < 2 ? [] : [{ line, points, box: bbox(points) }];
  });
  const tollSites = (opts.points ?? []).filter(({ tags }) => isTollBooth(tags)).map(({ at }) => toXZ(at));
  const tollRoads = tollSites.length ? (opts.coveredRoads ?? []).flatMap(({ points, tags }) => {
    const style = tags.highway && !isTunnel(tags) ? classifyLine(tags) : undefined;
    if (!style || style.path) return [];
    const pts = points.map(toXZ), half = style.width / 2;
    return pts.length >= 2 ? [{ pts, half, box: bbox(pts) }] : [];
  }) : [];
  const roadsXZ = boxed(opts.roads);
  const apronsXZ = boxed(opts.aprons);
  const taxiwaysXZ = boxed(opts.taxiways);
  const emitTri = (a: V3, b: V3, c: V3, ramp: number, up: boolean): void => {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) return; // a sliver (twice the area in m²)
    nx /= len; ny /= len; nz /= len;
    if (up ? ny < 0 : ny > 0) { nx = -nx; ny = -ny; nz = -nz; }
    for (const p of [a, b, c]) {
      verts.push(p[0], p[1], p[2], nx, ny, nz);
      ramps.push(ramp);
      win.push(0, 0, 0, 0, 0);
    }
  };

  for (const b of buildings) {
    // a ruin is its broken walls, no roof nor window (ruin-mesher.ts)
    if (isRuin(b.tags)) continue;
    if (b.boardingBridge) {
      const bridge = buildBoardingBridge(b.boardingBridge, b.tags, toXZ, sampleHeight);
      if (!bridge.ramps.length) continue;
      const start = core.ramps.length;
      const [x, z] = areaCentroid(normalizeRing(dedupe(b.rings[0].map(toXZ)), true));
      coreKinds.mark(core.count + start, structureKind(b.tags));
      coreFeet.push(core.count + start, x, z);
      core.verts.push(...bridge.verts);
      core.ramps.push(...bridge.ramps);
      for (let i = 0; i < bridge.ramps.length; i++) core.win.push(0, 0, 0, 0, 0);
      bakeSpill(core, start, b.rings);
      spillSamples.clear();
      if (core.ramps.length >= batchVertices) pack(core);
      continue;
    }
    const tags = buildingTags(b);
    const kind = structureKind(tags);
    coreKinds.mark(core.count + core.ramps.length, kind);
    smallKinds.mark(small.count + small.ramps.length, kind);
    if (!b.rings.length || !b.rings[0].length) continue;
    const outerLL = b.rings[0];
    const rawOuter = dedupe(outerLL.map(toXZ));
    const outer = normalizeRing(rawOuter, true);
    if (outer.length < 3) continue;
    const holes = b.rings.slice(1).map((r) => normalizeRing(dedupe(r.map(toXZ)), false)).filter((r) => r.length >= 3);

    // the walls stand at the highest ground under the footprint (a plinth below, see PLINTH_MAX_M)
    // (a temple's generated part: on the ground of the whole temple, temples.ts)
    // (the parts of a building: on the ground they share, overpass shareStyleInParts)
    const ownLL = outer.map(([x, z]) => { const ll = enuToLatLon(center, x, -z, 0); return [ll.lon, ll.lat] as LonLat; });
    const { base, low } = standingOf(tags, ownLL, sampleHeight, buildingFooting(ownLL, sampleHeight));
    const coreStart = core.ramps.length, smallStart = small.ramps.length;
    const shape = roofShape(tags);
    // a hangar's door wall (HANGAR), chosen first: an arch turns its end to it
    const hangar = tags.building === 'hangar' && !isBuildingPart(tags) && !entrances.near(bbox(outer), ENTRANCE_SNAP_M).some((e) => e.kind !== 'loading_dock');
    const archedHangar = hangar && tags[ARCHED_TAG] === 'yes';
    const doorEdge = hangar ? hangarDoorEdge(outer, roofFrame(outer, tags).u, archedHangar, ...hangarTargetsNear(bbox(outer))) : undefined;
    const frame = archedHangar && doorEdge !== undefined
      ? roofFrame(outer, { ...tags, 'roof:direction': archDirection(outer, doorEdge) })
      : roofFrame(outer, tags);
    // an L, a T or a courtyard: the roof follows the footprint's straight skeleton
    const skeleton = roofSkeleton(shape, frame, outer, holes);
    const run = skeleton?.tMax ?? roofRun(shape, frame);
    const firstEdgeOut = firstEdgeOutward(rawOuter);
    const { h, band, eaves } = roofLayout(tags, shape, run, frame, outer, holes, firstEdgeOut);
    const wallBase = base + h.min;
    const wallTop = wallBase + h.wall;
    const wRamp = wallRamp(tags, styleSeed(b));
    const rRamp = roofRamp(tags, styleSeed(b), outerLL[0][1]);
    const wallMaterial = tags['building:material'];
    const glazedFacade = GLAZING_MATERIALS.has(materialValue(wallMaterial));
    const wallTexture = glazedFacade ? BUILDING_TEXTURE.GLASS : wallTextureOf(wallMaterial);
    let roofTexture = ROOF_TEXTURES.get(materialValue(tags['roof:material'])) ?? 0;
    const canopy = isCanopy(tags);
    const glassy = isGlasshouse(tags);
    const roof = (skeleton && skeletonRoof(skeleton, shape, h.roof)) || roofModel(shape, frame, h.roof, outer, tags, firstEdgeOut);
    const creases = roof.kind === 'planar' ? roofCreases(roof, bbox(outer)) : [];
    const centroid = areaCentroid(outer);
    const rings = [outer, ...holes];
    const passages: BuildingPassage[] = [];
    if (!canopy && !glassy && h.min <= 0.01 && coveredRoads.length) {
      const box = bbox(outer);
      for (const road of coveredRoads) {
        const r = road.box;
        if (r.minX > box.maxX + 1 || r.maxX < box.minX - 1 || r.minZ > box.maxZ + 1 || r.maxZ < box.minZ - 1) continue;
        const ribbon = passageRibbon(road.line, road.points, rings, tags);
        if (!ribbon) continue;
        const ground = Math.max(...road.line.points.map(([lon, lat]) => sampleHeight(lon, lat)));
        const top = Math.min(wallTop - 0.25, ground + ribbon.clearance);
        if (top > ground + 0.5) passages.push({ ...ribbon, top });
      }
    }
    coreFeet.push(core.count + core.ramps.length, centroid[0], centroid[1]);
    smallFeet.push(small.count + small.ramps.length, centroid[0], centroid[1]);
    // windows on the facades of buildings people live or work in, below the roof (not in gables)
    // between the plinth and the technical floor where the roof has one (FACADE_ZONES)
    const zoned = hasFacadeZones(tags);
    const carPark = isCarPark(tags);
    const winBase = wallBase + (zoned && h.min < 0.5 && !carPark && !glazedFacade ? FACADE_ZONES.PLINTH_M : 0);
    // in steps a float32 keeps under a style's profile (FACADE_PROFILE_M): the shader counts the same floors
    let winH = Math.round((wallTop - winBase - band) * 1024) / 1024;
    // an architectural style: its windows and wall paint (the profile rides on the wall height), its cornice and belts
    const arch = glazedFacade ? undefined : archProfile(tags);
    const allNight = isAllNight(tags);
    const fixedLight = allNight || hasFixedWindowColour(tags);
    // Glazing has no architectural profile. Use that field for the seed shared by all parts and faces.
    const rooms = glazedFacade && !carPark && fixedLight && !allNight;
    const profile = rooms ? 1 + Math.floor(styleSeed(b) * FACADE_ROOMS.BUILDING_SEEDS) : arch?.id ?? 0;
    // a crowning cornice with no technical floor to sit on: a windowless frieze of its height under the
    // wall top (computeHeights adds it to counted levels); where that would cost a floor (a wall of a
    // told height, a building:part), the cornice shrinks to the wall left above the top windows
    let corniceMax = Infinity;
    if (arch && zoned && (!band || eaves) && winH >= WINDOWS.MIN_WALL_M) {
      const frieze = corniceHeight(arch, h.wall) + headroomLack(arch, LEVEL_M);
      if (!band && winH - frieze >= WINDOWS.MIN_WALL_M && facadeFloors(winH - frieze) === facadeFloors(winH)) winH = Math.round((winH - frieze) * 1024) / 1024;
      else corniceMax = Math.max(0, band + wallAboveWindows(arch, winH / facadeFloors(winH)) - FACADE_ZONES.TOP_GAP_M);
    }
    const windowed = zoned && winH >= WINDOWS.MIN_WALL_M;
    // residential: balconies on some edges (none on a pre-1900 style), rare signs on the ground floor
    const balconies = windowed && !carPark && hasBalconies(tags, winH) && (!arch || arch.balconies);
    // two floors: every window alike, one seed for the whole building (FACADE_UNIFORM)
    const uniform = windowed && !carPark && facadeFloors(winH) === 2;
    const uniformSeed = uniform && !rooms ? Math.floor(styleSeed(b) * (1 << FACADE_SEED_BITS)) : -1;
    // hospitals and supermarkets keep their lights on all night
    // a car park's decks: its edges' FACADE style (edgeCode leaves 0 there off a residential building)
    const flags = carPark ? FACADE.OPEN_DECKS * (1 << FACADE_SEED_BITS) : (allNight ? FACADE_ALL_NIGHT : 0)
      + (uniform ? FACADE_UNIFORM : 0)
      + ((uniform && hasShopFloor(tags)) || hasStorefronts(tags) ? FACADE_SHOPS : 0)
      + ((arch ? arch.panoramic : hasPanoramicWindows(tags, styleSeed(b))) ? FACADE_PANORAMIC : 0)
      + (fixedLight ? FACADE_FIXED_LIGHT : 0);

    // a plinth of the ground's colour from under the lowest ground up to the walls: a house on a slope
    const hasPlinth = !canopy && h.min < 0.5 && base - low > 0.05;
    if (hasPlinth) {
      for (const ring of [outer, ...holes]) {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], c = ring[(i + 1) % ring.length];
          const mid = enuToLatLon(center, (a[0] + c[0]) / 2, -(a[1] + c[1]) / 2, 0);
          const ramp = opts.groundColour?.(mid.lon, mid.lat) ?? PLINTH_EARTH;
          const y0 = low - PLINTH_SINK_M;
          for (const [from, to, clearance] of facadeSpans(a, c, passages)) {
            const bottom = Math.max(y0, clearance);
            if (bottom >= base) continue;
            const p = lerpXZ(a, c, from), q = lerpXZ(a, c, to);
            emitWallQuad([p[0], bottom, p[1]], [p[0], base, p[1]], [q[0], base, q[1]], [q[0], bottom, q[1]], ramp, centroid);
            for (let k = 0; k < 6; k++) win.push(0, 0, 0, 0, 0);
          }
        }
      }
    }

    // a greenhouse's walls and roof are glass (their own mesh), its frame opaque (after the roof)
    if (glassy) ({ verts, ramps, win } = glass);

    // walls up to the roof profile (gable ends close themselves); none under a canopy
    if (!canopy) {
      const firstWall = core.ramps.length;
      for (const ring of [outer, ...holes]) {
        const underEaves = eaves?.rings.some(({ wall }) => wall === ring) ?? false;
        for (let i = 0; i < ring.length; i++) {
          wallUnderRoof(ring[i], ring[(i + 1) % ring.length], wallBase, wallTop, roof, creases, wRamp, centroid, windowed ? winH : 0, winBase, balconies, flags, uniformSeed, profile, underEaves, passages, glassy ? undefined : b.rings);
        }
      }
      if (!glassy) markTexture(coreTextures, core.count + firstWall, core.count + core.ramps.length, wallTexture);
      // doors where OSM marks entrances on the outline, on walls standing on the ground
      if (h.min < 0.5 && h.wall >= 2.4 && !glassy) {
        const mapped = entrances.near(bbox(outer), ENTRANCE_SNAP_M).filter((e) => !passages.some(({ triangles }) =>
          triangles.some((tri) => insideXZ(e.at, tri))));
        const warehouse = isWarehouse(tags);
        let dock = false;
        for (const e of mapped) {
          if (warehouse && (e.kind === 'loading_dock' || e.kind === 'garage')) {
            const wall = doorWall(e.at, rings, e.width ?? WAREHOUSE.DOOR_W);
            if (wall) {
              detail(() => loadingDoor(wall, Math.max(wallBase, e.ground), wallTop, e.width, e.height));
              dock = true;
            }
          } else if (e.kind !== 'loading_dock') {
            detail(() => door(e, rings, wallBase, wallTop, wRamp, windowed && !glazedFacade ? winH : 0, winBase, balconies, flags, uniformSeed, profile, wallTexture));
          }
        }
        // a garage without mapped entrances: its row of doors on the wall facing the road
        if (GARAGE_TYPES.has(tags.building) && !isBuildingPart(tags) && !mapped.some((e) => e.kind !== 'loading_dock')) {
          detail(() => garageRow(outer, tags.building === 'garages', wallBase, wallTop));
        }
        if (warehouse && !isBuildingPart(tags) && !dock) {
          detail(() => warehouseBays(outer, mapped, wallBase, wallTop));
        }
      }
      // a hangar's door (an arch has no wall: it stands in its end)
      if (doorEdge !== undefined && h.min < 0.5 && (archedHangar || h.wall >= 2.4)) {
        // an arch's end spans the frame across its ridge (2 halfV), whatever the edge's own length
        const share = archedHangar ? HANGAR.ARCH_DOOR_W : HANGAR.BOX_DOOR_W;
        const p = outer[doorEdge], q = outer[(doorEdge + 1) % outer.length];
        const width = Math.hypot(q[0] - p[0], q[1] - p[1]) * share;
        const height = archedHangar ? archDoorHeight(2 * frame.halfV, h.roof, Math.min(width, 2 * frame.halfV * share)) : h.wall * HANGAR.BOX_DOOR_H;
        detail(() => hangarDoor(outer, doorEdge, wallBase, height, share));
      }
      if (windowed && !glazedFacade && AC_TYPES.has(tags.building)) airConditioners(outer, winBase, winH, arch, passages);
      if (arch && !glassy) detail(() => styleBands(arch, [outer, ...holes], wallTop, h.wall, windowed ? winH : 0, winBase, wRamp, corniceMax, passages));
    }

    if (passages.length) {
      const first = core.ramps.length;
      const floor = low - PLINTH_SINK_M;
      const { points, indices } = triangulateFootprint(outer, holes);
      for (const passage of passages) {
        for (let t = 0; t < indices.length; t += 3) for (const clip of passage.triangles) {
          const triangle = [points[indices[t]], points[indices[t + 1]], points[indices[t + 2]]];
          const poly = clipPassageCeiling(triangle, clip);
          for (let i = 1; i + 1 < poly.length; i++) {
            const [a, b, c] = [poly[0], poly[i], poly[i + 1]];
            emitTri([a[0], passage.top, a[1]], [b[0], passage.top, b[1]], [c[0], passage.top, c[1]], wRamp, false);
          }
        }
        for (const line of passage.outline) for (let i = 1; i < line.length; i++) {
          const a = line[i - 1], b = line[i];
          const mid = lerpXZ(a, b, 0.5), normal = outwardNormal(a, b);
          const probe: XZ = [mid[0] + normal[0] * 0.02, mid[1] + normal[1] * 0.02];
          const sign = passage.triangles.some((tri) => insideXZ(probe, tri)) ? 1 : -1;
          for (const [from, to] of footprintSpans(a, b, rings)) {
            const p = lerpXZ(a, b, from), q = lerpXZ(a, b, to);
            flatQuad([p[0], floor, p[1]], [q[0], floor, q[1]], [q[0], passage.top, q[1]], [p[0], passage.top, p[1]],
              [sign * normal[0], 0, sign * normal[1]], wRamp);
          }
        }
      }
      if (!glazedFacade) markTexture(coreTextures, core.count + first, core.count + core.ramps.length, wallTexture);
    }

    // ceiling under elevated parts (arches, bridges)
    if (h.min > 0.01 && !canopy) capRing(outer, holes, wallBase, wRamp, false);

    const roofStart = verts.length;
    if (roof.kind === 'flat') {
      // a flat roof holds snow in winter
      // a parapet along the edges, the roof sunk behind it (not on a canopy or a too small building)
      const bb = bbox(outer);
      const vessel = tags['building:part'] || tags.building;
      const tank = tags.man_made === 'storage_tank' || tags.man_made === 'silo' || vessel === 'storage_tank' || vessel === 'silo';
      const withParapet = tags[JOINED_TOP_TAG] === undefined && !tank && !canopy && !glassy && h.wall >= PARAPET.MIN_WALL_M && h.wall > PARAPET.ONE_STOREY_M + 0.01
        && Math.min(bb.maxX - bb.minX, bb.maxZ - bb.minZ) >= PARAPET.MIN_SIDE_M;
      if (withParapet && isChimney(tags)) {
        roofTexture = 0;
        const soot = rgbRamp(CHIMNEY.SOOT);
        const floorY = wallTop - CHIMNEY.DEPTH * h.wall;
        const inOuter = detail(() => parapet(outer, floorY, wallTop, wRamp, soot, CHIMNEY.WALL_M));
        const inHoles = detail(() => holes.map((r) => parapet(r, floorY, wallTop, wRamp, soot, CHIMNEY.WALL_M)));
        capRing(inOuter, inHoles, floorY, soot, true);
      } else if (withParapet) {
        const roofY = wallTop - PARAPET.HEIGHT_M;
        const inOuter = detail(() => parapet(outer, roofY, wallTop, wRamp));
        const inHoles = detail(() => holes.map((r) => parapet(r, roofY, wallTop, wRamp)));
        capRing(inOuter, inHoles, roofY, snowy(rRamp), true);
        detail(() => rooftop(inOuter, inHoles, roofY, buildingSeed(outerLL)));
      } else {
        capRing(outer, holes, wallTop, snowy(rRamp), true);
      }
    } else if (roof.kind === 'fan') {
      const apex: V3 = [centroid[0], wallTop + h.roof, centroid[1]];
      for (let i = 0; i < outer.length; i++) {
        const a = outer[i], c = outer[(i + 1) % outer.length];
        emitTri([a[0], wallTop, a[1]], [c[0], wallTop, c[1]], apex, rRamp, true);
      }
    } else if (roof.kind === 'radial') {
      radialRoof(outer, centroid, wallTop, h.roof, roof.profile, rRamp);
    } else if (roof.kind === 'mesh') {
      for (const t of roof.tris) emitTri([t[0][0], wallTop + t[0][1], t[0][2]], [t[1][0], wallTop + t[1][1], t[1][2]], [t[2][0], wallTop + t[2][1], t[2][2]], rRamp, true);
    } else {
      planarRoof(outer, holes, wallTop, roof.field, creases, rRamp);
    }
    if (opts.includeSilhouettes) {
      let top = wallTop;
      for (let i = roofStart + 1; i < verts.length; i += 6) top = Math.max(top, verts[i]);
      const bottom = hasPlinth ? low - PLINTH_SINK_M : wallBase;
      const code = windowed ? edgeCode(outer[0], winBase, frame.halfU * 2, balconies, uniformSeed) + flags : FACADE_BLIND;
      pushBuildingSilhouette(silhouettes, frame, bottom, top, canopy ? bottom : wallTop, wRamp, rRamp, rings,
        { code, base: winBase, height: winH });
    }
    if (!glassy) markTexture(coreTextures, core.count + roofStart / 6, core.count + core.ramps.length, roofTexture);

    const roofPart = tags['building:part'] === 'roof';
    if (eaves) {
      const surface = roof.kind === 'planar' ? planarEaveSurface(roof, shape, h.roof) : eaves.pyramid;
      const first = small.count + small.ramps.length;
      detail(() => {
        for (const { wall, outline } of eaves.rings) {
          if (surface) planarEaves(wall, outline, wallTop, surface, rRamp);
          else if (roof.kind === 'mesh') skeletonEaves(wall, outline, wallTop, roof, eaves.drop, rRamp);
        }
      });
      markTexture(smallTextures, first, small.count + small.ramps.length, roofTexture);
    }
    // A roof part's lower face is at min_height. A standalone canopy has only a roof surface.
    if (!glassy && (roofPart ? h.min > 0.01 : tags.building === 'roof')) {
      const field = roofField(roof);
      const roofEnd = verts.length;
      const underside = roofPart ? () => wallBase : roof.kind === 'fan' || roof.kind === 'radial'
        ? (p: XZ) => meshHeightAt(p, roofStart, roofEnd) ?? wallTop
        : (p: XZ) => wallTop + field(p);
      roofPylons(roofFrame(outer, {}), outer, holes, underside, wallTop + h.roof, wRamp);
    }

    // a cross or a crescent on a dome, a spire or a tent, or on the west gable of a church with neither (temples.ts)
    const fin = tags[FINIAL_TAG] as FinialKind | undefined;
    if (fin) {
      const r = Math.max(...outer.map((p) => Math.hypot(p[0] - centroid[0], p[1] - centroid[1])));
      const axis: XZ = fin === 'crescent' ? qiblaAxis(outerLL[0][0], outerLL[0][1]) : [0, 1];
      const size = (k: number, max: number) => Math.min(max, Math.max(FINIAL.MIN_M, k));
      if (roof.kind === 'radial' || (roof.kind === 'fan' && h.roof >= FINIAL.SPIRE_RISE * r)) {
        detail(() => finial(fin, [centroid[0], wallTop + h.roof, centroid[1]], size(FINIAL.SIZE * r, FINIAL.MAX_M), axis));
      } else if (shape === 'gabled' && !skeleton && !isBuildingPart(tags) && fin !== 'crescent') {
        // the ridge's west end, a little in from the gable
        const end = frame.u[0] <= 0 ? 1 : -1;
        const d = frame.halfU - FINIAL.INSET_M;
        const at: V3 = [frame.origin[0] + frame.u[0] * end * d, wallTop + h.roof, frame.origin[1] + frame.u[1] * end * d];
        detail(() => finial(fin, at, size(FINIAL.GABLE * frame.halfV, FINIAL.GABLE_MAX_M), frame.v));
      }
    }

    if (glassy) {
      ({ verts, ramps, win } = core);
      // the frame is a small part: the far LOD draws the glass alone
      detail(() => glassFrame(outer, wallBase, wallTop, roof, creases, frame, rgbRamp([...GREENHOUSE.FRAME]), centroid, canopy));
    }
    // the faces with no window attributes (roofs, rooftop plant, plain walls) carry their height over
    // the ground the walls stand on: snow on the roof as on that ground (WORLD_VS climate at the foot)
    markFoot(core, coreStart, base);
    markFoot(small, smallStart, base);
    bakeSpill(core, coreStart, b.rings);
    bakeSpill(small, smallStart, b.rings);
    spillSamples.clear();
    if (core.ramps.length >= batchVertices) pack(core);
    if (small.ramps.length >= batchVertices) pack(small);
    if (glass.ramps.length >= batchVertices) pack(glass);
  }

  function meshHeightAt([x, z]: XZ, start: number, end: number): number | undefined {
    for (let i = start; i < end; i += 18) {
      const dx = x - verts[i], dz = z - verts[i + 2];
      const bx = verts[i + 6] - verts[i], bz = verts[i + 8] - verts[i + 2];
      const cx = verts[i + 12] - verts[i], cz = verts[i + 14] - verts[i + 2];
      const det = bx * cz - bz * cx;
      if (Math.abs(det) < 1e-9) continue;
      const b = (dx * cz - dz * cx) / det, c = (bx * dz - bz * dx) / det;
      if (b >= 0 && c >= 0 && b + c <= 1) return (1 - b - c) * verts[i + 1] + b * verts[i + 7] + c * verts[i + 13];
    }
    return undefined;
  }

  function roofPylons(frame: RoofFrame, outer: XZ[], holes: XZ[][], underside: (p: XZ) => number, roofMax: number, ramp: number): void {
    const roofBox = bbox(outer);
    const inside = (p: XZ, rings: XZ[][]) => inRing(p, rings[0]) && !rings.some((ring, i) => i > 0 && inRing(p, ring));
    const roofRings = [outer, ...holes];
    // Keep the inferred support grid of mapped toll roofs outside the mapped carriageways.
    const approach = tollSites.some((p) => inside(p, roofRings)) ? tollRoads.filter(({ box, half }) =>
      box.minX - half <= roofBox.maxX && box.maxX + half >= roofBox.minX &&
      box.minZ - half <= roofBox.maxZ && box.maxZ + half >= roofBox.minZ) : [];
    const blocksLane = ([x, z]: XZ, pad: number): boolean => approach.some(({ pts, half }) => {
      const limit = (half + pad) ** 2;
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
        const dx = bx - ax, dz = bz - az, length2 = dx * dx + dz * dz;
        if (length2 < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length2));
        if ((x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2 < limit) return true;
      }
      return false;
    });
    const obstacles = [];
    for (const b of roofNeighbors) {
      const { rings, box } = supportFootprint(b);
      if (box.minX > roofBox.maxX || box.maxX < roofBox.minX || box.minZ > roofBox.maxZ || box.maxZ < roofBox.minZ) continue;
      const base = standingOf(b.tags, b.rings[0], sampleHeight).base;
      const h = buildingHeights(b);
      const bottom = base + h.min;
      if (bottom >= roofMax) continue;
      if (isColumnPart(b.tags)) {
        const p = areaCentroid(rings[0]);
        if (inside(p, roofRings) && bottom < underside(p)) return;
      }
      obstacles.push({ rings, bottom, top: bottom + h.wall + h.roof });
    }

    const { origin, u, v, halfU, halfV } = frame;
    const { SPACING_M, WIDTH_M } = ROOF_PYLON;
    const cols = Math.max(1, Math.floor(2 * halfU / SPACING_M));
    const rows = Math.max(1, Math.floor(2 * halfV / SPACING_M));
    const at = (a: number, b: number): XZ => [origin[0] + a * u[0] + b * v[0], origin[1] + a * u[1] + b * v[1]];
    const r = WIDTH_M / 2;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const a = (i - (cols - 1) / 2) * SPACING_M;
        const b = (j - (rows - 1) / 2) * SPACING_M;
        const p = at(a, b);
        if (!inside(p, roofRings)) continue;
        if (approach.length && blocksLane(p, Math.SQRT2 * r)) continue;
        const corners = [at(a - r, b - r), at(a + r, b - r), at(a + r, b + r), at(a - r, b + r)];
        if (!corners.every((c) => inside(c, roofRings))) continue;
        const { lon, lat } = enuToLatLon(center, p[0], -p[1], 0);
        const terrain = Math.max(0, sampleHeight(lon, lat));
        const top = underside(p);
        let foot = terrain;
        // A mapped platform can be below a freestanding roof. Start on its slab.
        for (const o of obstacles) {
          if (o.bottom < top && o.top > foot && inside(p, o.rings)) foot = o.top;
        }
        if (top - foot < 0.05) continue;
        const bottom = foot - (foot === terrain ? PLINTH_SINK_M : 0.02);
        for (let k = 0; k < corners.length; k++) {
          const s = corners[k], t = corners[(k + 1) % corners.length];
          emitWallQuad([s[0], bottom, s[1]], [s[0], underside(s), s[1]],
            [t[0], underside(t), t[1]], [t[0], bottom, t[1]], ramp, p);
          for (let n = 0; n < 6; n++) win.push(0, 0, 0, 0, 0);
        }
      }
    }
  }

  /**
   * A greenhouse's frame as flat bars just outside its glass (2 triangles a bar: thousands of
   * greenhouses to a tile): posts up the walls at most BAY_M apart, a beam along their tops (up the
   * gables), and on a pitched or flat roof rafters across the ridge every BAY_M and purlins along it
   * every PURLIN_M, one on the ridge line. Radial and fan roofs get the walls' bars only.
   */
  function glassFrame(outer: XZ[], yBase: number, yTop: number, roof: RoofModel, creases: Plane[], rf: RoofFrame, ramp: number, centroid: XZ, canopy: boolean): void {
    const field = roofField(roof);
    const top = (p: XZ): number => yTop + field(p);
    const W = GREENHOUSE.BAR_M / 2, L = GREENHOUSE.LIFT_M;
    if (!canopy) {
      for (let i = 0; i < outer.length; i++) {
        const p = outer[i], q = outer[(i + 1) % outer.length];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (len < 1e-3) continue;
        const ex = (q[0] - p[0]) / len, ez = (q[1] - p[1]) / len;
        // outward: away from the footprint's centroid, as emitWallQuad turns the face
        let ox = ez, oz = -ex;
        if (ox * ((p[0] + q[0]) / 2 - centroid[0]) + oz * ((p[1] + q[1]) / 2 - centroid[1]) < 0) { ox = -ox; oz = -oz; }
        const at = (t: number, s: number): XZ => [p[0] + ex * (t * len + s) + ox * L, p[1] + ez * (t * len + s) + oz * L];
        const n = Math.max(1, Math.ceil(len / GREENHOUSE.BAY_M));
        // a bar on the wall: a quad with no window attributes
        const wallBar = (a0: V3, a1: V3, c1: V3, c0: V3): void => {
          emitWallQuad(a0, a1, c1, c0, ramp, centroid);
          for (let j = 0; j < 6; j++) win.push(0, 0, 0, 0, 0);
        };
        for (let k = 0; k <= n; k++) {
          // posts, kept on the edge at its ends
          const s0 = k === 0 ? 0 : -W, s1 = k === n ? 0 : W;
          const a = at(k / n, s0), c = at(k / n, s1);
          wallBar([a[0], yBase, a[1]], [a[0], top(a), a[1]], [c[0], top(c), c[1]], [c[0], yBase, c[1]]);
        }
        // the beam along the top, broken where the roof bends over the edge
        const ts = [0, ...roofBreaks(roof, creases, p, q), 1];
        for (let k = 0; k + 1 < ts.length; k++) {
          const a = at(ts[k], 0), c = at(ts[k + 1], 0);
          const ya = top(a), yc = top(c);
          wallBar([a[0], ya - 2 * W, a[1]], [a[0], ya, a[1]], [c[0], yc, c[1]], [c[0], yc - 2 * W, c[1]]);
        }
      }
    }
    if (roof.kind !== 'planar' && roof.kind !== 'flat' && roof.kind !== 'mesh') return;
    // bars on the roof: along `dir` through `origin`, where the line is inside the footprint
    const bar = (origin: XZ, dir: XZ, side: XZ): void => {
      for (const [t0, t1] of lineInside(origin, dir, outer)) {
        const p: XZ = [origin[0] + dir[0] * t0, origin[1] + dir[1] * t0];
        const q: XZ = [origin[0] + dir[0] * t1, origin[1] + dir[1] * t1];
        const ts = [0, ...(roof.kind === 'mesh' ? meshCrossings(roof, p, q) : crossings(p, q, creases)), 1];
        for (let k = 0; k + 1 < ts.length; k++) {
          const a: XZ = [p[0] + (q[0] - p[0]) * ts[k], p[1] + (q[1] - p[1]) * ts[k]];
          const c: XZ = [p[0] + (q[0] - p[0]) * ts[k + 1], p[1] + (q[1] - p[1]) * ts[k + 1]];
          const v = (b: XZ, s: number): V3 => {
            const x: XZ = [b[0] + side[0] * s, b[1] + side[1] * s];
            return [x[0], top(b) + L, x[1]];
          };
          emitTri(v(a, -W), v(c, -W), v(c, W), ramp, true);
          emitTri(v(a, -W), v(c, W), v(a, W), ramp, true);
        }
      }
    };
    const { origin, u, v, halfU, halfV } = rf;
    const rafters = Math.max(1, Math.ceil((2 * halfU) / GREENHOUSE.BAY_M));
    for (let k = 1; k < rafters; k++) {
      const s = -halfU + (2 * halfU * k) / rafters;
      bar([origin[0] + u[0] * s, origin[1] + u[1] * s], v, u);
    }
    for (let k = 0; k * GREENHOUSE.PURLIN_M < halfV; k++) {
      for (const sign of k === 0 ? [1] : [1, -1]) {
        const s = sign * k * GREENHOUSE.PURLIN_M;
        bar([origin[0] + v[0] * s, origin[1] + v[1] * s], u, v);
      }
    }
  }

  /**
   * windowH: the height of the facade with windows (0: none), from winBase up (the facade's v is
   * measured from there: the plinth under it is negative, no windows); balconies: some edges may carry them;
   * uniformSeed: the building's seed for every edge (FACADE_UNIFORM), -1: each edge its own;
   * profile: the architectural style or the seed for glazed offices, carried above the wall height
   */
  function wallUnderRoof(
    p: XZ, q: XZ, yBase: number, yTop: number, roof: RoofModel, creases: Plane[], ramp: number, centroid: XZ, windowH: number, winBase: number, balconies: boolean, flags: number, uniformSeed: number, profile: number, underEaves: boolean, passages: BuildingPassage[], owner?: object,
  ): void {
    const field = roofField(roof);
    const breaks = roofBreaks(roof, creases, p, q);
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const wallH = len >= WINDOWS.MIN_EDGE_M ? windowH : 0;
    // Keep the edge seed and window grid across the opening.
    const seed = wallH > 0 ? edgeCode(p, yBase, len, balconies, uniformSeed) + flags : 0;
    const subdivide = owner && (len > BUILDING_LIGHT_STEP_M || yTop - yBase > BUILDING_LIGHT_STEP_M)
      && lighting?.facesLight(owner, p, q, yBase, yTop);
    for (const [from, to, clearance] of facadeSpans(p, q, passages)) {
      const ts = [from, ...breaks.filter((t) => t > from && t < to), to];
      const bottom = Math.max(yBase, clearance);
      for (let k = 0; k + 1 < ts.length; k++) {
        const t0 = ts[k], t1 = ts[k + 1];
        const a = lerpXZ(p, q, t0), c = lerpXZ(p, q, t1);
        const ya = yTop + field(a), yc = yTop + field(c);
        if (ya - bottom < 0.01 && yc - bottom < 0.01) continue;
        const cols = subdivide ? Math.min(16, Math.ceil((t1 - t0) * len / BUILDING_LIGHT_STEP_M)) : 1;
        const rows = subdivide ? Math.min(12, Math.ceil((Math.max(ya, yc) - bottom) / BUILDING_LIGHT_STEP_M)) : 1;
        for (let i = 0; i < cols; i++) {
          const l = i / cols, r = (i + 1) / cols;
          const left = i === 0 ? a : lerpXZ(a, c, l), right = i + 1 === cols ? c : lerpXZ(a, c, r);
          const yl = i === 0 ? ya : ya + (yc - ya) * l, yr = i + 1 === cols ? yc : ya + (yc - ya) * r;
          const ul = (i === 0 ? t0 : t0 + (t1 - t0) * l) * len;
          const ur = (i + 1 === cols ? t1 : t0 + (t1 - t0) * r) * len;
          for (let j = 0; j < rows; j++) {
            const b = j / rows, t = (j + 1) / rows;
            const lb = bottom + (yl - bottom) * b, rb = bottom + (yr - bottom) * b;
            const lt = j + 1 === rows ? yl : bottom + (yl - bottom) * t;
            const rt = j + 1 === rows ? yr : bottom + (yr - bottom) * t;
            if (underEaves) eaveShades.push({
              first: core.count + core.ramps.length,
              bottomA: eaveShadeTop - (yl - lb) / EAVE_SHADE_M, bottomC: eaveShadeTop - (yr - rb) / EAVE_SHADE_M,
              topA: eaveShadeTop - (yl - lt) / EAVE_SHADE_M, topC: eaveShadeTop - (yr - rt) / EAVE_SHADE_M,
            });
            emitWallQuad([left[0], lb, left[1]], [left[0], lt, left[1]], [right[0], rt, right[1]], [right[0], rb, right[1]], ramp, centroid);
            // emitWallQuad order: a0, c0, c1, a0, c1, a1
            const h = wallH > 0 ? wallH + profile * FACADE_PROFILE_M : 0;
            for (const [u, y] of [[ul, lb], [ur, rb], [ur, rt], [ul, lb], [ur, rt], [ul, lt]]) {
              win.push(u, y - winBase, len, h, seed);
            }
          }
        }
      }
    }
  }

  function planarRoof(outer: XZ[], holes: XZ[][], wallTop: number, field: (p: XZ) => number, creases: Plane[], ramp: number): void {
    const flat: number[] = [];
    const holeIdx: number[] = [];
    const pts: XZ[] = [];
    outer.forEach((p) => { flat.push(p[0], p[1]); pts.push(p); });
    for (const hole of holes) {
      holeIdx.push(pts.length);
      for (const p of hole) { flat.push(p[0], p[1]); pts.push(p); }
    }
    const tris = earcut(flat, holeIdx.length ? holeIdx : undefined, 2);
    for (let i = 0; i < tris.length; i += 3) {
      // cut each footprint triangle along the creases: every piece is one roof plane
      let cells: XZ[][] = [[pts[tris[i]], pts[tris[i + 1]], pts[tris[i + 2]]]];
      for (const line of creases) cells = cells.flatMap((c) => splitConvex(c, line));
      for (const cell of cells) {
        const lifted = cell.map((p): V3 => [p[0], wallTop + field(p), p[1]]);
        for (let k = 1; k + 1 < lifted.length; k++) emitTri(lifted[0], lifted[k], lifted[k + 1], ramp, true);
      }
    }
  }

  function eavePanel(points: V3[], ramp: number): void {
    const underside = points.map(lowerEave);
    for (let k = 1; k + 1 < points.length; k++) {
      emitTri(points[0], points[k], points[k + 1], ramp, true);
      emitTri(underside[0], underside[k], underside[k + 1], ramp, false);
    }
  }

  function lowerEave([x, y, z]: V3): V3 {
    return [x, y - EAVES.FASCIA_M, z];
  }

  function eaveFascia(a: V3, b: V3, nx: number, nz: number, ramp: number): void {
    flatQuad(a, b, lowerEave(b), lowerEave(a), [nx, 0, nz], ramp);
  }

  function along(a: XZ, b: XZ, t: number): XZ {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  function planarEaves(ring: XZ[], outline: XZ[], y: number, surface: Pick<PlanarRoof, 'planes' | 'field'>, ramp: number): void {
    const creases = roofCreases(surface, bbox([...ring, ...outline]));
    const lift = ([x, z]: XZ): V3 => [x, y + surface.field([x, z]), z];
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      const a = outline[i], b = outline[j];
      const [nx, nz] = outwardNormal(a, b);
      let cells = [[ring[i], ring[j], b, a]];
      for (const line of creases) cells = cells.flatMap((cell) => splitConvex(cell, line));
      for (const cell of cells) eavePanel(cell.map(lift), ramp);
      const outer = [0, ...crossings(a, b, creases), 1].map((t) => lift(along(a, b, t)));
      for (let k = 1; k < outer.length; k++) eaveFascia(outer[k - 1], outer[k], nx, nz, ramp);
    }
  }

  function skeletonEaves(ring: XZ[], outline: XZ[], y: number, roof: Extract<RoofModel, { kind: 'mesh' }>, drop: number, ramp: number): void {
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      const a = outline[i], b = outline[j];
      const [nx, nz] = outwardNormal(a, b);
      const ts = [0, ...roofBreaks(roof, [], ring[i], ring[j]), 1];
      const inner: V3[] = [], outer: V3[] = [];
      for (const t of ts) {
        const p = along(ring[i], ring[j], t);
        const q = along(a, b, t);
        const top = y + roof.field(p);
        inner.push([p[0], top, p[1]]);
        // Only the low corners descend along the slope. A gable's ridge carries out at its height.
        outer.push([q[0], t === 0 || t === 1 ? y - drop : top, q[1]]);
      }
      for (let k = 1; k < ts.length; k++) {
        eavePanel([inner[k - 1], inner[k], outer[k], outer[k - 1]], ramp);
        eaveFascia(outer[k - 1], outer[k], nx, nz, ramp);
      }
    }
  }

  /** a finial (temples.ts finialTris), gilded */
  function finial(kind: FinialKind, apex: V3, size: number, axis: XZ): void {
    const ramp = rgbRamp(FINIAL.RGB);
    for (const [a, b, c, n] of finialTris(kind, apex, size, axis)) {
      for (const p of [a, b, c]) {
        verts.push(p[0], p[1], p[2], n[0], n[1], n[2]);
        ramps.push(ramp);
        win.push(0, 0, 0, 0, 0);
      }
    }
  }

  function radialRoof(outer: XZ[], c: XZ, wallTop: number, roofH: number, profile: [number, number][], ramp: number): void {
    const ring = (s: number, f: number): V3[] => outer.map((p) => [c[0] + (p[0] - c[0]) * s, wallTop + roofH * f, c[1] + (p[1] - c[1]) * s]);
    for (let k = 0; k + 1 < profile.length; k++) {
      const lo = ring(...profile[k]);
      const hi = ring(...profile[k + 1]);
      const apex = profile[k + 1][0] === 0;
      for (let i = 0; i < outer.length; i++) {
        const j = (i + 1) % outer.length;
        if (apex) emitTri(lo[i], lo[j], hi[i], ramp, true);
        else {
          emitTri(lo[i], lo[j], hi[j], ramp, true);
          emitTri(lo[i], hi[j], hi[i], ramp, true);
        }
      }
    }
  }

  function emitWallQuad(a0: V3, a1: V3, c1: V3, c0: V3, ramp: number, centroid: XZ): void {
    // outward horizontal normal from edge midpoint away from centroid
    const mx = (a0[0] + c0[0]) / 2 - centroid[0];
    const mz = (a0[2] + c0[2]) / 2 - centroid[1];
    const ex = c0[0] - a0[0], ez = c0[2] - a0[2];
    let nx = ez, nz = -ex;
    const len = Math.hypot(nx, nz) || 1;
    nx /= len; nz /= len;
    if (nx * mx + nz * mz < 0) { nx = -nx; nz = -nz; }
    for (const p of [a0, c0, c1, a0, c1, a1]) {
      verts.push(p[0], p[1], p[2], nx, 0, nz);
      ramps.push(ramp);
    }
  }

  /** a vertical rectangle on the wall: u0..u1 along p→q, y0..y1, `off` metres out along the outward normal n */
  /**
   * facade: [edge length, wall height, code, wall base] to carry the facade attributes (u along the
   * edge, v above the wall base) as the wall under it does; without, no windows on the rectangle
   */
  function wallRect(
    p: XZ, dir: XZ, n: XZ, u0: number, u1: number, y0: number, y1: number, off: number, ramp: number, facade?: [number, number, number, number],
  ): void {
    const at = (u: number, y: number): [number, number] => [u, y];
    for (const [u, y] of [at(u0, y0), at(u1, y0), at(u1, y1), at(u0, y0), at(u1, y1), at(u0, y1)]) {
      verts.push(p[0] + dir[0] * u + n[0] * off, y, p[1] + dir[1] * u + n[1] * off, n[0], 0, n[1]);
      ramps.push(ramp);
      if (facade) win.push(u, y - facade[3], facade[0], facade[1], facade[2]);
      else win.push(0, 0, 0, 0, 0);
    }
  }

  /**
   * A door at entrance e on the nearest wall edge of the rings (outer ccw, holes cw: (dz, -dx) is
   * outward for both) that it fits on. It is moved to the centre of the nearest window slot, and
   * that slot's ground floor is covered by a blind patch of the wall (the edge's facade code with
   * FACADE_BLIND: the ground floor's tint, no openings), so no pane or shop window shows round the door.
   */
  function door(e: Entrance, rings: XZ[][], wallBase: number, wallTop: number, wRamp: number, windowH: number, winBase: number, residential: boolean, flags: number, uniformSeed: number, profile: number, texture: number): void {
    const [w, hgt] = DOOR_SIZE[e.kind] ?? DOOR_SIZE.default;
    const best = doorWall(e.at, rings, w);
    if (!best) return;
    const { p, dir, len } = best;
    const n: XZ = [dir[1], -dir[0]];
    const slots = Math.max(1, Math.floor(len / WINDOWS.SPACING_M));
    const cw = len / slots;
    const k = Math.max(0, Math.min(slots - 1, Math.floor(best.u / cw)));
    const u = Math.max(w / 2 + 0.2, Math.min(len - w / 2 - 0.2, (k + 0.5) * cw));
    // the ground under the entrance, never below the foundation
    const y0 = Math.max(wallBase, e.ground);
    const top = Math.min(wallTop - 0.1, y0 + hgt);
    if (top - y0 < 1.8) return;
    const wallH = len >= WINDOWS.MIN_EDGE_M ? windowH : 0;
    if (wallH > 0) {
      // the slot's whole ground floor (wallUnderRoof gives the edge the same code)
      const fh = wallH / Math.max(1, Math.floor(wallH / WINDOWS.FLOOR_M));
      const code = edgeCode(p, wallBase, len, residential, uniformSeed) + flags + FACADE_BLIND;
      const first = ramps.length;
      wallRect(p, dir, n, k * cw + 0.02, (k + 1) * cw - 0.02, wallBase, winBase + fh - 0.02, DOOR_LAYERS_M[0], wRamp, [len, wallH + profile * FACADE_PROFILE_M, code, winBase]);
      markTexture(smallTextures, small.count + first, small.count + ramps.length, texture);
    }
    const garage = e.kind === 'garage';
    wallRect(p, dir, n, u - w / 2 - 0.1, u + w / 2 + 0.1, y0, top + 0.1, DOOR_LAYERS_M[1], rgbRamp(DOOR_FRAME_RGB));
    const leaf = garage ? GARAGE_DOOR_RGB : DOOR_LEAF_RGB[Math.floor(hash01(e.at[0], y0, e.at[1]) * DOOR_LEAF_RGB.length)];
    if (e.kind === 'main') {
      // double door: two leaves with a frame line between
      wallRect(p, dir, n, u - w / 2, u - 0.03, y0, top, DOOR_LAYERS_M[2], rgbRamp(leaf));
      wallRect(p, dir, n, u + 0.03, u + w / 2, y0, top, DOOR_LAYERS_M[2], rgbRamp(leaf));
    } else {
      wallRect(p, dir, n, u - w / 2, u + w / 2, y0, top, DOOR_LAYERS_M[2], rgbRamp(leaf));
    }
  }

  /** the lines (roads by default) near a box (garageDoors, hangarDoor), in tile-centre metres */
  function roadsNear(b: ReturnType<typeof bbox>, pad: number, lines = roadsXZ): XZ[][] {
    const out: XZ[][] = [];
    for (const r of lines) {
      const rb = r.box;
      if (rb.maxX >= b.minX - pad && rb.minX <= b.maxX + pad && rb.maxZ >= b.minZ - pad && rb.minZ <= b.maxZ + pad) out.push(r.pts);
    }
    return out;
  }

  function loadingDoor({ p, dir, len, u }: DoorWall, y0: number, wallTop: number, width: number = WAREHOUSE.DOOR_W, height: number = WAREHOUSE.DOOR_H): void {
    const frame = WAREHOUSE.FRAME_M;
    const center = Math.max(width / 2 + frame, Math.min(len - width / 2 - frame, u));
    const left = center - width / 2, right = center + width / 2;
    const top = Math.min(wallTop - 2 * frame, y0 + height);
    if (top - y0 < 1.8) return;
    const n: XZ = [dir[1], -dir[0]];
    wallRect(p, dir, n, left - frame, right + frame, y0, top + frame, DOOR_LAYERS_M[1], rgbRamp(DOOR_FRAME_RGB));
    const first = ramps.length;
    wallRect(p, dir, n, left, right, y0, top, DOOR_LAYERS_M[2], rgbRamp(WAREHOUSE.DOOR_RGB));
    markTexture(smallTextures, small.count + first, small.count + ramps.length, BUILDING_TEXTURE.SHUTTER);
  }

  function warehouseBays(outer: XZ[], mapped: Entrance[], wallBase: number, wallTop: number): void {
    const lengths = outer.map(([x, z], i) => {
      const next = outer[(i + 1) % outer.length];
      return Math.hypot(next[0] - x, next[1] - z);
    });
    const longest = lengths.reduce((best, len, i) => len > lengths[best] ? i : best, 0);
    if (lengths[longest] < WAREHOUSE.DOOR_W + 0.4) return;
    const roads = roadsNear(bbox(outer), GARAGES.ROAD_REACH_M);
    const edge = facingEdge(outer, (_, len) => len >= WAREHOUSE.DOOR_W + 0.4, [], roads, GARAGES.ROAD_REACH_M) ?? longest;
    const p = outer[edge], q = outer[(edge + 1) % outer.length], len = lengths[edge];
    const dir: XZ = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    const count = Math.max(1, Math.floor(len / WAREHOUSE.BAY_M));
    const step = len / count;
    const occupied = mapped.map((e) => doorWall(e.at, [outer], (DOOR_SIZE[e.kind] ?? DOOR_SIZE.default)[0]))
      .filter((wall): wall is DoorWall => wall !== undefined && wall.p === p);
    for (let i = 0; i < count; i++) {
      const u = (i + 0.5) * step;
      // The pedestrian door can move by half a window slot from its mapped location.
      if (occupied.some((wall) => Math.abs(wall.u - u) < WAREHOUSE.DOOR_W / 2 + WINDOWS.SPACING_M)) continue;
      const ll = enuToLatLon(center, p[0] + dir[0] * u, -(p[1] + dir[1] * u), 0);
      loadingDoor({ p, dir, len, u }, Math.max(wallBase, sampleHeight(ll.lon, ll.lat)), wallTop);
    }
  }

  /** a garage's doors (garageDoors): frame and leaf, each on the ground under it */
  function garageRow(outer: XZ[], row: boolean, wallBase: number, wallTop: number): void {
    const at = garageDoors(outer, roadsNear(bbox(outer), GARAGES.ROAD_REACH_M), row);
    if (!at) return;
    const p = outer[at.edge], q = outer[(at.edge + 1) % outer.length];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const dir: XZ = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    const n: XZ = [dir[1], -dir[0]];
    const w = at.width;
    for (const u of at.us) {
      const x = p[0] + dir[0] * u, z = p[1] + dir[1] * u;
      const ll = enuToLatLon(center, x, -z, 0);
      const y0 = Math.max(wallBase, sampleHeight(ll.lon, ll.lat));
      const top = Math.min(wallTop - 0.2, y0 + GARAGES.DOOR_H);
      if (top - y0 < 1.8) continue;
      wallRect(p, dir, n, u - w / 2 - 0.08, u + w / 2 + 0.08, y0, top + 0.08, DOOR_LAYERS_M[1], rgbRamp(DOOR_FRAME_RGB));
      const leaf = row ? GARAGE_LEAF_RGB[Math.floor(hash01(x, y0, z) * GARAGE_LEAF_RGB.length)] : GARAGE_DOOR_RGB;
      wallRect(p, dir, n, u - w / 2, u + w / 2, y0, top, DOOR_LAYERS_M[2], rgbRamp(leaf));
    }
  }

  /** the aprons, taxiways and roads near a box, for hangarDoorEdge */
  function hangarTargetsNear(b: ReturnType<typeof bbox>): [XZ[][], XZ[][], XZ[][]] {
    return [roadsNear(b, HANGAR.APRON_REACH_M, apronsXZ), roadsNear(b, HANGAR.APRON_REACH_M, taxiwaysXZ), roadsNear(b, GARAGES.ROAD_REACH_M)];
  }

  /** a hangar's door in the middle of edge `edge`, `share` of its length wide and `height` high: a frame, sliding panels with seams */
  function hangarDoor(outer: XZ[], edge: number, wallBase: number, height: number, share: number): void {
    if (height < 2) return;
    const p = outer[edge], q = outer[(edge + 1) % outer.length];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const dir: XZ = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    const n: XZ = [dir[1], -dir[0]];
    const at = { width: len * share };
    const u0 = len / 2 - at.width / 2, u1 = len / 2 + at.width / 2, top = wallBase + height;
    const f = HANGAR.DOOR_FRAME_M;
    wallRect(p, dir, n, u0 - f, u1 + f, wallBase, top + f, DOOR_LAYERS_M[1], rgbRamp(DOOR_FRAME_RGB));
    wallRect(p, dir, n, u0, u1, wallBase, top, DOOR_LAYERS_M[2], rgbRamp(HANGAR_DOOR_RGB));
    // the seams between the sliding panels
    const panels = Math.max(2, Math.round(at.width / HANGAR.PANEL_M));
    for (let k = 1; k < panels; k++) {
      const u = u0 + (at.width * k) / panels;
      wallRect(p, dir, n, u - 0.06, u + 0.06, wallBase, top, DOOR_LAYERS_M[2] + 0.01, rgbRamp(HANGAR_SEAM_RGB));
    }
  }

  /** air-conditioner instances under the windows of the outer walls (ring ccw: outward is to the right of each edge) */
  function airConditioners(ring: XZ[], winBase: number, winH: number, arch: ArchProfile | undefined, passages: BuildingPassage[]): void {
    const floors = Math.max(1, Math.floor(winH / WINDOWS.FLOOR_M));
    const fh = winH / floors;
    // the pane of WORLD_FS windowAt: centred 0.55 of the floor up, half as high as min(0.75, 0.27 fh) (a style's: paneHalfHeight)
    const sill = 0.55 * fh - (arch ? paneHalfHeight(arch, fh) : Math.min(0.75, 0.27 * fh)) - AC.GAP_M - AC_SIZE.HEIGHT;
    if (sill < 0) return;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const ex = q[0] - p[0], ez = q[1] - p[1], len = Math.hypot(ex, ez);
      if (len < WINDOWS.MIN_EDGE_M) continue;
      const ox = ez / len, oz = -ex / len;
      const yaw = Math.atan2(oz, ox);
      const slots = Math.max(1, Math.floor(len / WINDOWS.SPACING_M));
      const openings = facadeSpans(p, q, passages);
      for (let f = floors >= 2 ? 1 : 0; f < floors; f++) {
        const y = winBase + f * fh + sill;
        for (let k = 0; k < slots; k++) {
          const t = (k + 0.5) / slots;
          const x = p[0] + ex * t, z = p[1] + ez * t;
          if (hash01(x, y, z) >= AC.PROBABILITY || openings.some(([a, b, top]) => y < top && t >= a && t <= b)) continue;
          pushInstance(acs, x, y, z, 1, rgbRamp(AC_RGB), INSTANCE.AC, yaw);
        }
      }
    }
  }

  /** ROOFTOP structures on a flat roof surface (inside the parapet), placed by the building's seed */
  function rooftop(outer: XZ[], holes: XZ[][], y: number, seed: number): void {
    const area = Math.abs(ringAreaXZ(outer)) - holes.reduce((s, r) => s + Math.abs(ringAreaXZ(r)), 0);
    if (area < ROOFTOP.MIN_AREA_M2) return;
    const want = Math.min(ROOFTOP.MAX, Math.max(1, Math.round(area / ROOFTOP.AREA_PER_UNIT_M2)));
    // along the longest outer edge
    let ux = 1, uz = 0, best = 0;
    for (let i = 0; i < outer.length; i++) {
      const p = outer[i], q = outer[(i + 1) % outer.length];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (l > best) { best = l; ux = (q[0] - p[0]) / l; uz = (q[1] - p[1]) / l; }
    }
    const vx = -uz, vz = ux;
    const bb = bbox(outer);
    let st = (Math.floor(seed * 4294967296) ^ 0x9e3779b9) >>> 0;
    const rnd = (): number => {
      st = (st + 0x6d2b79f5) >>> 0;
      let t = Math.imul(st ^ (st >>> 15), 1 | st);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const placed: [number, number, number][] = [];
    for (let attempt = 0; attempt < want * 12 && placed.length < want; attempt++) {
      const [len, wid, ht, rgb] = ROOFTOP.UNITS[Math.min(3, Math.floor(rnd() * 4))];
      const cx = bb.minX + rnd() * (bb.maxX - bb.minX), cz = bb.minZ + rnd() * (bb.maxZ - bb.minZ);
      const hl = len / 2 + ROOFTOP.MARGIN_M, hw = wid / 2 + ROOFTOP.MARGIN_M;
      const corners: XZ[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [cx + ux * a * hl + vx * b * hw, cz + uz * a * hl + vz * b * hw]);
      const inside = (pt: XZ) => insideXZ(pt, outer) && !holes.some((h) => insideXZ(pt, h));
      if (!inside([cx, cz]) || !corners.every(inside)) continue;
      if (holes.some((h) => h.some((pt) => Math.abs((pt[0] - cx) * ux + (pt[1] - cz) * uz) < hl && Math.abs((pt[0] - cx) * vx + (pt[1] - cz) * vz) < hw))) continue;
      const r = Math.hypot(hl, hw);
      if (placed.some(([px, pz, pr]) => Math.hypot(px - cx, pz - cz) < pr + r)) continue;
      placed.push([cx, cz, r]);
      const ramp = rgbRamp(rgb);
      const c = ([a, b]: number[], yy: number): V3 => [cx + ux * a * len / 2 + vx * b * wid / 2, yy, cz + uz * a * len / 2 + vz * b * wid / 2];
      const y1 = y + ht;
      const sides: [number[], number[], V3][] = [
        [[-1, -1], [1, -1], [-vx, 0, -vz]], [[1, -1], [1, 1], [ux, 0, uz]], [[1, 1], [-1, 1], [vx, 0, vz]], [[-1, 1], [-1, -1], [-ux, 0, -uz]],
      ];
      for (const [a, b, n] of sides) flatQuad(c(a, y), c(b, y), c(b, y1), c(a, y1), n, ramp);
      flatQuad(c([-1, -1], y1), c([1, -1], y1), c([1, 1], y1), c([-1, 1], y1), [0, 1, 0], snowy(ramp));
    }
  }

  /**
   * A style's mouldings round the walls (rings: outer ccw, holes cw): the crowning cornice under the wall
   * top (at most a fifth of the wall high and corniceMax; none under CORNICE_MIN_M) and belt courses at the window floors' lines (BELT), in the
   * style's trim colour or the wall's a little lighter.
   */
  function styleBands(arch: ArchProfile, rings: XZ[][], wallTop: number, wallH: number, windowH: number, winBase: number, wRamp: number, corniceMax: number, passages: BuildingPassage[]): void {
    const ramp = trimRamp(arch, wRamp);
    const ch = arch.cornice ? Math.min(corniceHeight(arch, wallH), corniceMax) : 0;
    if (arch.cornice && wallH >= PARAPET.MIN_WALL_M && ch >= CORNICE_MIN_M) {
      for (const ring of rings) moulding(ring, wallTop - ch, wallTop, arch.cornice.out * (ch / arch.cornice.h), ramp, 0.45, passages);
    }
    if (arch.belts && windowH > 0) {
      const floors = facadeFloors(windowH);
      const fh = windowH / floors;
      const last = arch.belts === 1 ? Math.min(1, floors - 1) : floors - 1;
      for (let k = 1; k <= last; k++) {
        const y0 = winBase + k * fh - BELT.BELOW;
        if (y0 + BELT.H > wallTop - 0.3) break;
        for (const ring of rings) moulding(ring, y0, y0 + BELT.H, BELT.OUT, ramp, 0, passages);
      }
    }
  }

  /**
   * A horizontal moulding round a ring from y0 to y1, standing `out` metres out of the wall: an
   * underside (sloping up to the front over `slope` of the height: a cornice's cove; 0: flat), a
   * vertical front and a top (snow in winter). Corners are mitred, a near-reversal offset by the next edge alone.
   */
  function moulding(ring: XZ[], y0: number, y1: number, out: number, ramp: number, slope: number, passages: BuildingPassage[]): void {
    const n = ring.length;
    const normals = ring.map((p, i) => outwardNormal(p, ring[(i + 1) % n]));
    const off = ring.map((p, i) => offsetCorner(p, normals[(i + n - 1) % n], normals[i], out));
    const yc = y0 + slope * (y1 - y0);
    const top = snowy(ramp);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [ox, oz] = normals[i];
      // the underside: from the wall at y0 out to the front at yc, facing out and down
      const dy = yc - y0;
      const nl = Math.hypot(dy, out) || 1;
      for (const [from, to, clearance] of facadeSpans(ring[i], ring[j], passages)) {
        if (y0 < clearance) continue;
        const p = lerpXZ(ring[i], ring[j], from), q = lerpXZ(ring[i], ring[j], to);
        const po = lerpXZ(off[i], off[j], from), qo = lerpXZ(off[i], off[j], to);
        flatQuad([p[0], y0, p[1]], [q[0], y0, q[1]], [qo[0], yc, qo[1]], [po[0], yc, po[1]], [ox * dy / nl, -out / nl, oz * dy / nl], ramp);
        flatQuad([po[0], yc, po[1]], [qo[0], yc, qo[1]], [qo[0], y1, qo[1]], [po[0], y1, po[1]], [ox, 0, oz], ramp);
        flatQuad([po[0], y1, po[1]], [qo[0], y1, qo[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], [0, 1, 0], top);
      }
    }
  }

  /** a quad with one normal for all its vertices, no facade attributes */
  function flatQuad(a: V3, b: V3, c: V3, d: V3, n: V3, ramp: number): void {
    for (const p of [a, b, c, a, c, d]) {
      verts.push(p[0], p[1], p[2], n[0], n[1], n[2]);
      ramps.push(ramp);
      win.push(0, 0, 0, 0, 0);
    }
  }

  /**
   * Parapet on a flat roof along a ring (outer ccw, hole cw, so the roof is on the left of every edge):
   * the wall face is its outside; an inner face PARAPET.WIDTH_M inside it from the roof (y0) to the
   * wall top (y1), and a top. Returns the inner ring, the edge of the roof surface. The inner face
   * takes innerRamp (the wall's by default), the top the wall's colour (snow in winter).
   */
  function parapet(ring: XZ[], y0: number, y1: number, ramp: number, innerRamp = ramp, width: number = PARAPET.WIDTH_M): XZ[] {
    const n = ring.length;
    const left = (p: XZ, q: XZ): XZ => {
      const ex = q[0] - p[0], ez = q[1] - p[1], len = Math.hypot(ex, ez) || 1;
      return [-ez / len, ex / len];
    };
    const inner = ring.map((p, i): XZ => {
      const n1 = left(ring[(i + n - 1) % n], p), n2 = left(p, ring[(i + 1) % n]);
      const denom = 1 + n1[0] * n2[0] + n1[1] * n2[1];
      // a miter, but at a near-reversal corner only the next edge's offset (no long spike)
      const k = denom < 0.2 ? 0 : width / denom;
      return k ? [p[0] + (n1[0] + n2[0]) * k, p[1] + (n1[1] + n2[1]) * k] : [p[0] + n2[0] * width, p[1] + n2[1] * width];
    });
    const top = snowy(ramp);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const p = ring[i], q = ring[j], pi = inner[i], qi = inner[j];
      const [lx, lz] = left(p, q);
      flatQuad([pi[0], y0, pi[1]], [qi[0], y0, qi[1]], [qi[0], y1, qi[1]], [pi[0], y1, pi[1]], [lx, 0, lz], innerRamp);
      flatQuad([p[0], y1, p[1]], [q[0], y1, q[1]], [qi[0], y1, qi[1]], [pi[0], y1, pi[1]], [0, 1, 0], top);
    }
    return inner;
  }

  function triangulateFootprint(outer: XZ[], holes: XZ[][]) {
    const flat: number[] = [];
    const holeIdx: number[] = [];
    const pts: XZ[] = [];
    outer.forEach((p) => { flat.push(p[0], p[1]); pts.push(p); });
    for (const hole of holes) {
      holeIdx.push(pts.length);
      for (const p of hole) { flat.push(p[0], p[1]); pts.push(p); }
    }
    return { points: pts, indices: earcut(flat, holeIdx.length ? holeIdx : undefined, 2) };
  }

  function capRing(outer: XZ[], holes: XZ[][], y: number, ramp: number, up: boolean): void {
    const { points, indices } = triangulateFootprint(outer, holes);
    for (let i = 0; i < indices.length; i += 3) {
      const a = points[indices[i]], b = points[indices[i + 1]], c = points[indices[i + 2]];
      emitTri([a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], ramp, up);
    }
  }

  pack(core);
  pack(small);
  pack(glass);
  const mesh = joinMeshes(core.packed.concat(small.packed));
  const glazing = joinMeshes(glass.packed);
  const coreVertexCount = core.count;
  const vertexCount = core.count + small.count;
  const textures = new Float32Array(coreTextures.length || smallTextures.length ? vertexCount : 0);
  for (const { first, end, id } of coreTextures) textures.fill(id, first, end);
  for (const { first, end, id } of smallTextures) textures.fill(id, coreVertexCount + first, coreVertexCount + end);
  const eaveShade = new Float32Array(eaveShades.length ? vertexCount : 0);
  for (const { first, bottomA, bottomC, topA, topC } of eaveShades) {
    // Same corner order as emitWallQuad. Interpolation keeps the fade parallel to a sloped roof edge.
    eaveShade.set([bottomA, bottomC, topC, bottomA, topC, topA], first);
  }
  const windowLight = new Uint32Array(hasSpill ? vertexCount : 0);
  if (hasSpill) {
    let at = 0;
    for (const batch of [...core.packedSpill, ...small.packedSpill]) {
      windowLight.set(batch, at);
      at += batch.length;
    }
  }
  return {
    vertices: mesh.vertices,
    ramps: mesh.ramps,
    vertexCount,
    coreVertexCount,
    kinds: (() => { coreKinds.append(smallKinds.pairs, coreVertexCount); return new Uint32Array(coreKinds.pairs); })(),
    footprints: new Float32Array([...coreFeet, ...smallFeet.map((v, i) => (i % 3 === 0 ? v + coreVertexCount : v))]),
    windows: mesh.attrs!,
    textures,
    eaveShade,
    windowLight,
    acs: new Float32Array(acs),
    silhouettes: new Float32Array(silhouettes),
    glass: { vertices: glazing.vertices, ramps: glazing.ramps, vertexCount: glass.count },
  };
}

/**
 * The code of a windowed wall edge (BuildingMeshData.windows): a seed from its start and, on a
 * residential building, FACADE_RESIDENTIAL and (on an edge long enough) maybe a balcony style. With a
 * uniformSeed (>= 0, FACADE_UNIFORM) every edge has that seed and plain windows, no balconies.
 */
function edgeCode(p: XZ, yBase: number, len: number, residential: boolean, uniformSeed = -1): number {
  const seed = uniformSeed >= 0 ? uniformSeed : Math.floor(hash01(p[0], yBase, p[1]) * (1 << FACADE_SEED_BITS));
  let style: number = FACADE.WINDOWS;
  if (residential && uniformSeed < 0 && len >= BALCONY_MIN_EDGE_M) {
    const r = hash01(p[1], p[0], yBase + 17);
    style = r < GLAZED_SHARE ? FACADE.GLAZED_BALCONIES : r < GLAZED_SHARE + OPEN_SHARE ? FACADE.OPEN_BALCONIES : FACADE.WINDOWS;
  }
  return (residential ? FACADE_RESIDENTIAL : 0) + style * (1 << FACADE_SEED_BITS) + seed;
}

type DoorWall = { p: XZ; dir: XZ; len: number; u: number };

function doorWall(at: XZ, rings: XZ[][], width: number): DoorWall | undefined {
  let best: DoorWall | undefined;
  let distance = Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (len < width + 0.4) continue;
      const dir: XZ = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
      const u = Math.max(0, Math.min(len, (at[0] - p[0]) * dir[0] + (at[1] - p[1]) * dir[1]));
      const d = Math.hypot(p[0] + dir[0] * u - at[0], p[1] + dir[1] * u - at[1]);
      // A corner entrance goes on the longer edge.
      if (d <= ENTRANCE_SNAP_M && (!best || d < distance - 0.05 || (Math.abs(d - distance) <= 0.05 && len > best.len))) {
        best = { p, dir, len, u };
        distance = d;
      }
    }
  }
  return best;
}

interface Entrance {
  at: XZ;
  /** the entrance tag: main, garage, service, … */
  kind: string;
  width?: number;
  height?: number;
  /** terrain height under it */
  ground: number;
}

/** entrance nodes in tile-centre metres, bucketed in a grid for the per-building lookup */
function entranceGrid(points: OsmPoint[], toXZ: (ll: LonLat) => XZ, sampleHeight?: HeightSampler): { near(b: ReturnType<typeof bbox>, pad: number): Entrance[] } {
  const CELL = 25;
  const cells = new Map<string, Entrance[]>();
  for (const pt of points) {
    const at = toXZ(pt.at);
    const e: Entrance = {
      at, kind: pt.tags.amenity === 'loading_dock' ? 'loading_dock' : pt.tags.entrance,
      width: parseLength(pt.tags['door:width']) || undefined, height: parseLength(pt.tags['door:height']) || undefined,
      ground: sampleHeight ? Math.max(0, sampleHeight(pt.at[0], pt.at[1])) : -Infinity,
    };
    const key = `${Math.floor(at[0] / CELL)},${Math.floor(at[1] / CELL)}`;
    const list = cells.get(key);
    if (list) list.push(e);
    else cells.set(key, [e]);
  }
  return {
    near(b, pad) {
      const out: Entrance[] = [];
      if (!cells.size) return out;
      for (let i = Math.floor((b.minX - pad) / CELL); i <= Math.floor((b.maxX + pad) / CELL); i++) {
        for (let j = Math.floor((b.minZ - pad) / CELL); j <= Math.floor((b.maxZ + pad) / CELL); j++) {
          for (const e of cells.get(`${i},${j}`) ?? []) {
            if (e.at[0] >= b.minX - pad && e.at[0] <= b.maxX + pad && e.at[1] >= b.minZ - pad && e.at[1] <= b.maxZ + pad) out.push(e);
          }
        }
      }
      return out;
    },
  };
}

/**
 * Build far-ring silhouettes without generating meshes. Use the source footprint and the same
 * footing and height rules as the building mesh.
 */
export function buildingSilhouettes(buildings: OsmBuilding[], tile: Tile, sampleHeight: HeightSampler): Float32Array {
  const center = tileCenter(tile);
  const out: number[] = [];
  for (const b of buildings) {
    const ring = b.rings[0];
    if (!ring || ring.length < 3) continue;
    const project = (points: LonLat[]) => dedupe(points.map(([lon, lat]) => {
      const [e, n] = latLonToEnu(center, lat, lon, 0);
      return [e, -n] as XZ;
    }));
    const outer = project(ring);
    if (outer.length < 3) continue;
    const tags = buildingTags(b);
    const { h, band } = heightsOf(b);
    const { base, low } = standingOf(tags, ring, sampleHeight);
    const canopy = isCanopy(tags);
    const bottom = !canopy && h.min < 0.5 && base - low > 0.05 ? low - PLINTH_SINK_M : base + h.min;
    const wallTop = base + h.min + h.wall;
    const seed = styleSeed(b);
    const frame = roofFrame(outer, tags);
    const winBase = base + h.min + (h.min < 0.5 && !isCarPark(tags) ? FACADE_ZONES.PLINTH_M : 0);
    const winH = Math.round((wallTop - winBase - band) * 1024) / 1024;
    const code = hasFacadeZones(tags) && !canopy && winH >= WINDOWS.MIN_WALL_M
      ? edgeCode(outer[0], winBase, frame.halfU * 2, hasBalconies(tags, winH))
        + (hasPanoramicWindows(tags, seed) ? FACADE_PANORAMIC : 0)
      : FACADE_BLIND;
    pushBuildingSilhouette(out, frame, bottom, wallTop + h.roof, canopy ? bottom : wallTop,
      wallRamp(tags, seed), roofRamp(tags, seed, ring[0][1]), [outer, ...b.rings.slice(1).map(project)],
      { code, base: winBase, height: winH });
  }
  return new Float32Array(out);
}

/**
 * A ruin (building=ruins, or a building tagged historic=ruins or ruins=*: Kayaköy's hundreds of
 * roofless stone houses are building=yes + historic=ruins): its broken walls only (ruin-mesher.ts),
 * dark at night
 */
export function isRuin(tags: Record<string, string>): boolean {
  return tags.building === 'ruins' || tags['building:part'] === 'ruins' || tags.historic === 'ruins' || (tags.ruins !== undefined && tags.ruins !== 'no');
}

/** the floors WORLD_FS windowAt cuts a facade of this height into */
/** a crowning cornice lower than this is not drawn */
const CORNICE_MIN_M = 0.1;

/** the height of a style's crowning cornice on a wall `wallH` high: at most a fifth of the wall */
function corniceHeight(arch: ArchProfile, wallH: number): number {
  return Math.min(arch.cornice?.h ?? 0, 0.2 * wallH);
}

/**
 * The plain wall between the top of a style's window with its surround and the floor line above, on a
 * floor `fh` high (WORLD_FS archWindow: the pane centred 0.55 of the floor up, a surround 0.14 wide,
 * a cornice bar or keystone 0.2 over it, a reveal 0.12)
 */
function wallAboveWindows(arch: ArchProfile, fh: number): number {
  const f = arch.window.frame;
  const over = arch.varyFrames || f === FRAME.SANDRIK || f === FRAME.KEYSTONE ? 0.34 : f === FRAME.SURROUND ? 0.14 : f === FRAME.REVEAL ? 0.12 : 0;
  return fh - (0.55 * fh + paneHalfHeight(arch, fh) + over);
}

/** what the windows of a style on a floor `fh` high lack of TOP_GAP_M of plain wall over their surrounds */
function headroomLack(arch: ArchProfile, fh: number): number {
  return Math.max(0, FACADE_ZONES.TOP_GAP_M - wallAboveWindows(arch, fh));
}

export function facadeFloors(winH: number): number {
  return Math.max(1, Math.floor(winH / WINDOWS.FLOOR_M));
}

/** a building of two floors keeps its shop windows on the ground floor (FACADE_SHOPS) */
export function hasShopFloor(tags: Record<string, string>): boolean {
  const b = tags['building:part'] || tags.building;
  return b === 'retail' || b === 'office' || tags.building === 'retail' || tags.building === 'office';
}

/** shop types of a mall or a supermarket (hasStorefronts) */
const MALL_SHOPS = new Set(['supermarket', 'hypermarket', 'mall', 'department_store']);
/**
 * Shop windows on the ground floor of every wall, a building of one floor too (FACADE_SHOPS):
 * supermarkets and malls, and retail and commercial buildings without a start_date or built in 2000 or later.
 */
export function hasStorefronts(tags: Record<string, string>): boolean {
  const b = tags['building:part'] || tags.building;
  if ((tags[FUEL_SITE_TAG] || tags.amenity === 'fuel') && !isCanopy(tags)) return true;
  if (MALL_SHOPS.has(b) || MALL_SHOPS.has(tags.building) || MALL_SHOPS.has(tags.shop)) return true;
  const year = startYear(tags);
  return (b === 'retail' || b === 'commercial' || tags.building === 'retail' || tags.building === 'commercial')
    && (year === undefined || year >= PANORAMIC.FROM_YEAR);
}

/** the year of an OSM start_date (2005, 2005-06-01, ~2005, 2000s, C18 has none), undefined without one */
export function startYear(tags: Record<string, string>): number | undefined {
  const m = tags.start_date?.match(/\d{4}/);
  return m ? Number(m[0]) : undefined;
}

/** built in 2000 or later: panoramic windows by half a chance, drawn by the building's seed (FACADE_PANORAMIC) */
export const PANORAMIC = { FROM_YEAR: 2000, SHARE: 0.5 } as const;
export function hasPanoramicWindows(tags: Record<string, string>, seed: number): boolean {
  const year = startYear(tags);
  // a draw decorrelated from the wall's and the roof's colours (wallRamp, roofRamp)
  return year !== undefined && year >= PANORAMIC.FROM_YEAR && (seed * 65537 + 0.37) % 1 < PANORAMIC.SHARE;
}

/** hospitals and supermarkets: lit all night (FACADE_ALL_NIGHT) */
export function isAllNight(tags: Record<string, string>): boolean {
  const b = tags['building:part'] || tags.building;
  return b === 'hospital' || b === 'supermarket' || tags.amenity === 'hospital' || tags.healthcare === 'hospital'
    || tags.shop === 'supermarket' || tags.shop === 'hypermarket';
}

/** Keep varied lighting for homes, mixed uses and buildings of unspecified use. */
function hasFixedWindowColour(tags: Record<string, string>): boolean {
  const part = tags['building:part'];
  const type = tags['building:use']
    || (part && Object.hasOwn(PALETTE_OF_TYPE, part) ? part : undefined)
    || (tags.building !== 'yes' ? tags.building : undefined)
    || tags[STYLE_TYPE_TAG];
  return !!type && !['yes', 'no', 'mixed', 'mixed_use'].includes(type)
    && type.split(';').every((use) => PALETTE_OF_TYPE[use.trim()] !== 'residential');
}

/**
 * Buildings with no windows (blank walls, no facade zones) that stay dark at night: nobody lives or
 * works in them, or what they are for has no windows — tanks and silos, a hangar's doors and blank
 * walls, a minaret's shaft, a container, a tent.
 */
const UNLIT_TYPES = new Set([
  'garage', 'garages', 'carport', 'shed', 'hut', 'cabin', 'roof', 'barn', 'greenhouse', 'storage_tank',
  'silo', 'transformer_tower', 'service', 'ruins', 'construction', 'bunker', 'kiosk', 'toilets',
  'chimney', 'water_tower', 'cooling_tower',
  'gasometer', 'bunker_silo', 'reservoir_covered', 'slurry_tank', 'digester', 'hangar', 'minaret', 'container', 'tent',
  // a temple's generated bell tower and domes' drums (temples.ts)
  'bell_tower', 'dome',
  // a tower (a lookout, a bell or a clock tower), a park pavilion, a boathouse
  'tower', 'pavilion', 'boathouse',
]);
/** structures mapped as buildings (man_made) that have no windows: chimneys, towers, tanks, silos */
const UNLIT_MAN_MADE = new Set([
  'chimney', 'tower', 'water_tower', 'silo', 'storage_tank', 'gasometer', 'kiln', 'bunker_silo', 'mast', 'reservoir_covered',
]);
export function isLitBuilding(tags: Record<string, string>): boolean {
  return !isRuin(tags) && !isWarehouse(tags) && !UNLIT_TYPES.has(tags['building:part'] || tags.building || 'yes') && !UNLIT_MAN_MADE.has(tags.man_made);
}

/** taller than this (top above ground), a building carries red obstruction lights on its roof */
export const TALL_BUILDING_M = 50;
/** deterministic 0..1 hash of a position (lights do not reshuffle when a tile is rebuilt) */
function hash01(x: number, y: number, z: number): number {
  let h = Math.imul(Math.round(x * 10) | 0, 73856093) ^ Math.imul(Math.round(y * 10) | 0, 19349663) ^ Math.imul(Math.round(z * 10) | 0, 83492791);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export interface NightLights {
  /** near (with the building mesh): red lights on the roof corners of tall buildings; the windows are on the walls (WORLD_FS) */
  roofLights: Float32Array;
  /**
   * far at night: window cell dots on the facades (FAR_WINDOWS; palette
   * index WINDOW_YELLOW, WINDOW_FIXED or WINDOW_WHITE for all-night lighting), red at roof height for tall ones
   */
  dots: Float32Array;
}

/**
 * Night lights of buildings as points with x, y, z (tile-centre ENU) and a palette index.
 * Near buildings show lit windows on their walls (WORLD_FS); far, the
 * same facades carry a dot per cell `cellM` wide (FAR_WINDOWS), over the band the near windows take:
 * edges of at least WINDOWS.MIN_EDGE_M, between the plinth and the technical floor (none when `cellM`
 * is 0).
 */
export function buildingNightLights(
  buildings: OsmBuilding[],
  tile: Tile,
  sampleHeight: HeightSampler,
  cellM: number = FAR_WINDOWS.CELL_M,
): NightLights {
  const center = tileCenter(tile);
  const roofLights: number[] = [];
  const dots: number[] = [];
  const toXZ = (ll: LonLat): XZ => {
    const [e, n] = latLonToEnu(center, ll[1], ll[0], 0);
    return [e, -n];
  };

  for (const b of buildings) {
    const ringLL = b.rings[0];
    if (!ringLL?.length || b.boardingBridge) continue;
    const ring = ringLL.map(toXZ);
    // drop the closing duplicate
    if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
    if (ring.length < 3) continue;
    const { h, band } = heightsOf(b);
    const { base } = standingOf(b.tags, ringLL, sampleHeight);
    const wallBase = base + h.min;
    const roofTop = wallBase + h.wall + h.roof;
    const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length;
    const cz = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    const tall = h.min + h.wall + h.roof > TALL_BUILDING_M;
    const lit = isLitBuilding(b.tags) && !isCanopy(b.tags);

    const tags = buildingTags(b);
    if (lit && cellM > 0 && hasFacadeZones(tags)) {
      const winBase = wallBase + (h.min < 0.5 ? FACADE_ZONES.PLINTH_M : 0);
      const winTop = wallBase + h.wall - band;
      const index = isAllNight(tags) ? LIGHT.WINDOW_WHITE : hasFixedWindowColour(tags) ? LIGHT.WINDOW_FIXED : LIGHT.WINDOW_YELLOW;
      if (winTop - winBase >= WINDOWS.MIN_WALL_M) {
        const rows = Math.max(1, Math.round((winTop - winBase) / (cellM * FAR_WINDOWS.CELL_ASPECT)));
        const rowH = (winTop - winBase) / rows;
        let area2 = 0;
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i], q = ring[(i + 1) % ring.length];
          area2 += p[0] * q[1] - q[0] * p[1];
        }
        const sign = area2 > 0 ? 1 : -1;
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i], q = ring[(i + 1) % ring.length];
          const ex = q[0] - p[0], ez = q[1] - p[1];
          const len = Math.hypot(ex, ez);
          if (len < WINDOWS.MIN_EDGE_M) continue;
          // out of the footprint: the right of a counter-clockwise edge (x east, z south)
          const ox = (sign * ez / len) * FAR_WINDOWS.OUT_M, oz = (-sign * ex / len) * FAR_WINDOWS.OUT_M;
          const cols = Math.max(1, Math.round(len / cellM));
          for (let c = 0; c < cols; c++) {
            const t = (c + 0.5) / cols;
            for (let r = 0; r < rows; r++) dots.push(p[0] + ex * t + ox, winBase + (r + 0.5) * rowH, p[1] + ez * t + oz, index);
          }
        }
      }
    }
    if (tall) dots.push(cx, roofTop, cz, LIGHT.RED);

    if (tall) {
      // the outermost corners of the footprint, just above the roof
      const ext = new Set<XZ>();
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        let best = ring[0], bv = -Infinity;
        for (const p of ring) {
          const v = sx * (p[0] - cx) + sz * (p[1] - cz);
          if (v > bv) { bv = v; best = p; }
        }
        ext.add(best);
      }
      // on the eaves of a pitched roof (its ridge is not at the corners)
      for (const p of ext) roofLights.push(p[0], wallBase + h.wall + 0.5, p[1], LIGHT.RED);
    }
  }
  return { roofLights: new Float32Array(roofLights), dots: new Float32Array(dots) };
}
