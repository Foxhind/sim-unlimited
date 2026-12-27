import type { WaterReference } from './water-reference';
import type { Tile } from './geodesy';
import type { RoadRules } from './pmtiles-manifest';
import type { BoardingBridgeOutline } from './boarding-bridges';

export type LonLat = [number, number];

export interface OsmArea {
  waterReference?: WaterReference;
  /** [outer, ...holes], each ring closed or open (mesher closes it) */
  rings: LonLat[][];
  tags: Record<string, string>;
}

export interface OsmLine {
  /** Ground section at a reconstructed underpass landing. Keep its edges in the terrain mesh. */
  underpassApproach?: boolean;
  points: LonLat[];
  tags: Record<string, string>;
}

export interface OsmPoint {
  at: LonLat;
  tags: Record<string, string>;
}

/** S3DB footprint: [outer, ...holes]; parts are emitted instead of the outline when present. */
export interface BuildingFootprint {
  rings: LonLat[][];
}

export interface OsmBuilding extends BuildingFootprint {
  tags: Record<string, string>;
  boardingBridge?: BoardingBridgeOutline;
}

/** Ruined buildings and parts are rendered as broken walls. */
export function isRuin(tags: Record<string, string>): boolean {
  return tags.building === 'ruins' || tags['building:part'] === 'ruins' || tags.historic === 'ruins' || (tags.ruins !== undefined && tags.ruins !== 'no');
}

/** Terrain outline and keys of the original building outlines standing on it. */
export interface BuildingFoundation extends BuildingFootprint {
  buildingOutlines?: string[];
}

export interface OsmTileData {
  roadRules?: RoadRules;
  areas: OsmArea[];
  lines: OsmLine[];
  points: OsmPoint[];
  buildings: OsmBuilding[];
  /** Whole outer outlines of built stadiums, retained even when their parts replace them. */
  arenas?: LonLat[][];
  /** Complete foundation outlines supplied for terrain fitting. */
  foundations?: BuildingFoundation[];
}

export type OsmDetail = 'full' | 'large';

/** Q2: every OSM data source hides behind this interface (Overpass now, PMTiles in M6). */
export interface TileSource {
  readonly name: string;
  fetch(tile: Tile, detail: OsmDetail): Promise<OsmTileData>;
}

/** a part's footprint vertex all the parts of its building draw their default colours by ("lon,lat") */
export const STYLE_AT_TAG = 'sim:style_at';
/** the building type whose wall palette all the parts of a building take (building-mesher wallRamp) */
export const STYLE_TYPE_TAG = 'sim:style_type';

/** A stadium outline cut at an archive's buffer boundary. */
export const CLIPPED_ARENA_TAG = 'sim:clipped_arena';
/** The absolute ground height of a building or part on a fitted pad. */
export const PAD_BASE_TAG = 'sim:pad_base';
/** Stable vector feature ID shared by every tile fragment of a water body. */
export const WATER_ID_TAG = 'sim:water_id';
/** A standing water polygon supplied whole by the archive's water index. */
export const STANDING_WATER_TAG = 'sim:standing_water';
/** Matches a clipped building in a legacy archive to its outline in the foundation index. */
export const FOUNDATION_TAG = 'sim:foundation';

export const outlineKey = (ring: ReadonlyArray<LonLat>): string => ring.map(([lon, lat]) => `${lon},${lat}`).join(' ');
