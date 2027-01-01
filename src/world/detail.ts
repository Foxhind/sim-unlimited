import { tileForLatLon, tileSizeMeters, type LatLon } from './geodesy';

export const DETAIL_Z = 14;
export const MIN_DETAIL_RADIUS_M = 1000;
/** Slant range for fine geometry such as roof cap tiles. */
export const SUPER_DETAIL_RADIUS_M = 100;

/**
 * How far the world is built and drawn in detail. Auto selects a profile for the device
 * and switches to shorter distances in dense cities. The area covered by detailed
 * buildings, road ribbons and terrain overlays grows with the square of the radius.
 *
 * Read at run time (chunks.ts, osm-manager.ts, far-osm.ts), so a change takes effect on the next
 * frame: the tiles that fall out of the radius are swapped for their coarse variants.
 */
export interface DetailProfile {
  /** z14 terrain with OSM (meshed buildings, roads, trees) within this slant distance, m */
  detailRadiusM: number;
  /** buildings, road ribbons, greenhouse glass drawn within this slant, m (≤ detailRadiusM) */
  houseRadiusM: number;
  /** the drape (areas and covers on the terrain's faces) within this slant, m */
  drapeRadiusM: number;
  /** a building's small parts (parapets, roof plant, doors, masts) within this slant, m */
  buildingDetailM: number;
  /** power line conductors within this slant, m */
  wireRadiusM: number;
  /** the small props' (air conditioners, lamp posts, signals) radii times this */
  propScale: number;
  /** the far ring (daytime building volumes, night lights, roads as lines) out to this slant, m */
  farOsmRadiusM: number;
  /** Horizontal range before the final tree fade, m. */
  treeRadiusM: number;
  /** multiplier for the distances at which trees switch to simpler geometry */
  treeDetailScale: number;
  /** the share of each tile's trees drawn (all of them near, thinned farther still: props-mesher TREE_THIN) */
  treeShare: number;
  /**
   * lamp posts, traffic lights, masts and power supports as 1 px lines instead of their solids, near
   * only (the lit lamp lenses, the signals' lenses and the masts' beacons stay)
   */
  simpleProps: boolean;
  /**
   * with simpleProps: masts (and minarets) and power supports as lines within this slant of a tile's
   * nearest part, m; beyond, not at all (lamp posts and traffic lights: their own, shorter PROP_DETAIL_M)
   */
  lineRadiusM: number;
}

export const FULL_DETAIL: Readonly<DetailProfile> = {
  detailRadiusM: 7000,
  houseRadiusM: 3500,
  drapeRadiusM: 3500,
  buildingDetailM: 1500,
  wireRadiusM: 4000,
  propScale: 1,
  farOsmRadiusM: 21000,
  treeRadiusM: 2000,
  treeDetailScale: 1,
  treeShare: 1,
  simpleProps: false,
  lineRadiusM: Infinity,
};

/**
 * Shorter terrain and OSM ranges, with nearby street furniture, masts and pylons drawn as lines.
 */
export const REDUCED_DETAIL: Readonly<DetailProfile> = {
  detailRadiusM: MIN_DETAIL_RADIUS_M,
  houseRadiusM: MIN_DETAIL_RADIUS_M,
  drapeRadiusM: MIN_DETAIL_RADIUS_M,
  buildingDetailM: 350,
  wireRadiusM: 650,
  propScale: 0.45,
  farOsmRadiusM: 14000,
  treeRadiusM: 1500,
  treeDetailScale: 0.45,
  treeShare: 1,
  simpleProps: true,
  lineRadiusM: 650,
};

const AUTO_REDUCED_DETAIL: Readonly<DetailProfile> = {
  ...REDUCED_DETAIL,
  detailRadiusM: 4000,
  houseRadiusM: 2500,
  drapeRadiusM: 2000,
  buildingDetailM: 900,
  wireRadiusM: 1500,
  propScale: 0.6,
  treeDetailScale: 0.725,
  lineRadiusM: 1500,
};

function intermediateDetail(share: number): Readonly<DetailProfile> {
  const range = (key: keyof Omit<DetailProfile, 'simpleProps' | 'lineRadiusM' | 'treeShare'>) =>
    REDUCED_DETAIL[key] + (FULL_DETAIL[key] - REDUCED_DETAIL[key]) * share;
  const simpleProps = share < 0.5;
  const wireRadiusM = range('wireRadiusM');
  return {
    detailRadiusM: range('detailRadiusM'),
    houseRadiusM: range('houseRadiusM'),
    drapeRadiusM: range('drapeRadiusM'),
    buildingDetailM: range('buildingDetailM'),
    wireRadiusM,
    propScale: range('propScale'),
    farOsmRadiusM: range('farOsmRadiusM'),
    treeRadiusM: range('treeRadiusM'),
    treeDetailScale: range('treeDetailScale'),
    treeShare: FULL_DETAIL.treeShare,
    simpleProps,
    lineRadiusM: simpleProps ? wireRadiusM : FULL_DETAIL.lineRadiusM,
  };
}

const MANUAL_DETAIL = {
  reduced: REDUCED_DETAIL,
  mediumLow: intermediateDetail(0.25),
  medium: intermediateDetail(0.5),
  mediumHigh: intermediateDetail(0.75),
  full: FULL_DETAIL,
} as const;

export type DetailMode = 'auto' | keyof typeof MANUAL_DETAIL;
export const DETAIL_MODES: readonly DetailMode[] = ['auto', ...Object.keys(MANUAL_DETAIL) as Array<keyof typeof MANUAL_DETAIL>];

/** the profile in force (mutated in place by setDetail) */
export const detail: DetailProfile = { ...FULL_DETAIL };

export function setDetail(p: Readonly<DetailProfile>): void {
  Object.assign(detail, p);
}

/** Fade before the edge of the loaded z14 disk, even when altitude shrinks it. */
export function treeFadeRadius(profile: Readonly<DetailProfile>, altitude: number): number {
  const groundRadius = Math.sqrt(Math.max(0, profile.detailRadiusM ** 2 - altitude ** 2));
  return Math.min(profile.treeRadiusM * 1.35, groundRadius);
}

/**
 * The baseline profile before the automatic density adjustment.
 */
export function detailFor(mode: DetailMode, constrainedDevice: boolean): Readonly<DetailProfile> {
  if (mode === 'auto') return constrainedDevice ? AUTO_REDUCED_DETAIL : FULL_DETAIL;
  return MANUAL_DETAIL[mode];
}

/** In dense cities each additional ring of full buildings costs millions of vertices.
 * Keep the high-resolution terrain under the flight path and use oriented boxes
 * and road lines beyond it. Explicit detail settings always take precedence. */
export const CITY_DETAIL: Readonly<DetailProfile> = {
  ...REDUCED_DETAIL,
  detailRadiusM: 1400,
  houseRadiusM: 1200,
  drapeRadiusM: 1350,
  buildingDetailM: 350,
  wireRadiusM: 1000,
  treeRadiusM: 900,
  treeShare: 0.5,
  propScale: 0.45,
  lineRadiusM: 1000,
};

/** Distance to tile centres must cover at least the corners of the current
 * tile plus a margin, including at low latitudes where tiles are wider. */
export function cityRoadRadius(tileWidth: number, altitude: number): number {
  return Math.max(CITY_DETAIL.houseRadiusM, Math.hypot(tileWidth * Math.SQRT1_2 + 130, altitude));
}

/** Keep the footprint and courtyards of the first blocks beyond the road ribbons. */
export const CITY_CORE_RADIUS_M = 1700;

export class CityDetail {
  private active = false;

  select(mode: DetailMode, constrainedDevice: boolean, nearbyIndices: number): Readonly<DetailProfile> {
    // Hysteresis around a city boundary. Only count nearby tiles common to both profiles.
    this.active = mode === 'auto' && nearbyIndices >= (this.active ? 140_000 : 280_000);
    return this.active ? CITY_DETAIL : detailFor(mode, constrainedDevice);
  }

  apply(mode: DetailMode, constrainedDevice: boolean, nearbyIndices: number, at: LatLon, altitude: number): boolean {
    const profile = this.select(mode, constrainedDevice, nearbyIndices);
    setDetail(profile);
    if (profile !== CITY_DETAIL) return false;
    detail.houseRadiusM = cityRoadRadius(tileSizeMeters(tileForLatLon(at.lat, at.lon, DETAIL_Z)), altitude);
    detail.drapeRadiusM = Math.max(detail.drapeRadiusM, detail.houseRadiusM);
    detail.detailRadiusM = Math.max(detail.detailRadiusM, detail.houseRadiusM);
    return true;
  }
}
