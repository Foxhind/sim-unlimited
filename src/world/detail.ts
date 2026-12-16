/**
 * How far the world is built and drawn in detail. Auto selects a desktop or phone profile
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
  /** trees drawn within this horizontal distance of a tile's nearest part, m */
  treeRadiusM: number;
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
  treeShare: 1,
  simpleProps: false,
  lineRadiusM: Infinity,
};

/**
 * A phone: the detailed ring cut to about a third of its area, the buildings and the drape to about
 * half, the far OSM ring to under half, half the trees out to 1.5 km, and the street furniture, masts
 * and pylons as lines near and not at all farther. From 1–2 km up a phone's screen shows little more anyway.
 */
export const PHONE_DETAIL: Readonly<DetailProfile> = {
  detailRadiusM: 4000,
  houseRadiusM: 2500,
  drapeRadiusM: 2000,
  buildingDetailM: 900,
  wireRadiusM: 1500,
  propScale: 0.6,
  farOsmRadiusM: 14000,
  treeRadiusM: 1500,
  treeShare: 0.5,
  simpleProps: true,
  lineRadiusM: 1500,
};

export type DetailMode = 'auto' | 'full' | 'phone';

/** the profile in force (mutated in place by setDetail) */
export const detail: DetailProfile = { ...FULL_DETAIL };

export function setDetail(p: Readonly<DetailProfile>): void {
  Object.assign(detail, p);
}

/**
 * The baseline profile before the automatic density adjustment.
 */
export function detailFor(mode: DetailMode, touchOnly: boolean): Readonly<DetailProfile> {
  if (mode === 'full') return FULL_DETAIL;
  if (mode === 'phone') return PHONE_DETAIL;
  return touchOnly ? PHONE_DETAIL : FULL_DETAIL;
}

/** In dense cities each additional ring of full buildings costs millions of vertices.
 * Keep the high-resolution terrain under the flight path and use oriented boxes
 * and road lines beyond it. Explicit detail settings always take precedence. */
export const CITY_DETAIL: Readonly<DetailProfile> = {
  ...PHONE_DETAIL,
  detailRadiusM: 1400,
  houseRadiusM: 1200,
  drapeRadiusM: 1350,
  buildingDetailM: 350,
  wireRadiusM: 1000,
  treeRadiusM: 900,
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

  select(mode: DetailMode, touchOnly: boolean, nearbyIndices: number): Readonly<DetailProfile> {
    // Hysteresis around a city boundary. Only count nearby tiles common to both profiles.
    this.active = mode === 'auto' && nearbyIndices >= (this.active ? 140_000 : 280_000);
    return this.active ? CITY_DETAIL : detailFor(mode, touchOnly);
  }
}
