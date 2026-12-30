import { RetryableError } from '../engine/queue';
import { tileBounds, tileKey, type LatLon, type Tile } from './geodesy';
import { fetchOsmApiTile } from './osm-api';
import { getOsmRaw, putOsmRaw, SCHEMA_VERSION, setOsmRawStamp, type CachedOsmRaw } from './tile-cache';
import { overpassQuery, parseOverpass, type OverpassJson } from './overpass';
import { foundationFootprints, PmtilesOsm } from './osm-pmtiles';
import { STANDING_WATER_TAG, type BuildingFoundation, type OsmArea, type OsmDetail, type OsmTileData, type TileSource } from './osm-types';

/** bump when the filter changes: cached raw tiles lack what it newly selects (3: antenna masts, 6: masts mapped as ways, 7: building entrances, 8: aerodrome outlines, 10: roads within ROAD_REACH_M round the tile, 12: footways and paths, car parks, 13: our tiles keep junction, sport, shop, healthcare and every drawn railway, 14: roads, railways, waterways and water within ROAD_REACH_M = 150 m, 15: our tiles rebuilt with that reach, 16: orchards and vineyards, the trees key, 17: cliffs (also from round the tile), summits with ele, 18: piers, breakwaters, groynes, marinas, 19: minarets, the religion key, 20: power lines, the power and voltage keys, 21: swimming pools, the indoor key, 22: land zones: residential, commercial, industrial, cemetery, quarry, construction, grass, meadow, 23: our tiles keep the historic and ruins keys (ruin-mesher), 24: cable cars and chair lifts, their pylons and stations, 25: lighthouses and the charted lights, 26: tombs, 27: walls, the barrier, material and wall keys, 28: summits within ROAD_REACH_M round the tile, 29: tracks and stadiums (their level pads), 30: dams and weirs, 31: single trees and tree rows, the genus, species and taxon keys, 32: fences, the fence_type key, 34: our tiles hand sports grounds over whole, a tile past their edge, 35: traffic signals (their nodes, from round the tile too), 36: pedestrian crossings (their nodes, the crossing, footway and cycleway keys)), 37: cranes, docks, buoys, 38: stop and give-way signs (their nodes), the turn:lanes keys */
// 39: whole stadium outlines restored in PMTiles and fetched within road reach from the API.
// 40: fetch park multipolygons.
// 41: fetch subway and tram tracks.
// 42: whole standing water outlines from the archive.
// 43: whole foundation outlines for eligible large buildings.
// 44: restore foundation attributes from the vector tile.
// 45: limit outline loading to the relevant spatial shards.
// 46: railway electrification, signals and switches.
// 47: shared water references for all fragments of a mapped water body.
// 48: wind generators and their dimensions.
// 49: fence gates and warehouse loading docks.
// 50: common point and roadside barriers.
// 51: mapped tanks, towers, poles, surface pipelines, forest clearings and bridge outlines.
// 52: shared foundations beneath adjoining buildings and their parts.
// 53: billboards and waste and recycling containers.
// 54: obelisks, burial grounds, refugee sites, spoil heaps, tailings ponds and bus shelters.
// 55: glaciers and ski pistes.
// 56: whole clipped aerialway lines and their pylons restored across PMTiles.
// 57: railway stations, platforms and level crossings.
// 58: hedges and their mapped openings.
// 59: toll booths and pedestrian wicket gates.
// 60: fetch every supported linear barrier around tile seams for entrance cuts.
// 62: radio telescopes and tower:construction=dish antennas.
// 63: tagged boarding bridges, terminal outlines and adjacent aprons.
// 64: mapped Christmas trees and their heights.
// 65: signal timing tags and crossing controls on nodes without a highway tag.
export const OSM_SCHEMA_VERSION = 65;

// Overpass rejects browser User-Agents (406) and fetch cannot override UA,
// so dev goes through a same-origin Vite proxy that injects a descriptive UA (Q42).
const ENDPOINT = import.meta.env.DEV ? '/overpass/api/interpreter' : 'https://overpass-api.de/api/interpreter';

/**
 * which upstream serves OSM: our own PMTiles (M6, the default), Overpass, the OSM API 0.6, or Overpass
 * with the API as fallback ('auto'). Set with VITE_OSM_SOURCE.
 */
export type OsmSourceMode = 'auto' | 'overpass' | 'osm-api' | 'pmtiles';
/** after Overpass fails as unreachable, go straight to the API for this long */
const OVERPASS_DOWN_MS = 60000;

async function fetchOverpass(tile: Tile, detail: OsmDetail): Promise<string> {
  return fetchOverpassQuery(overpassQuery(tile, detail));
}

/** one Overpass query; unreachable, 429 and 5xx fail as retryable */
export async function fetchOverpassQuery(query: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ data: query }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    // network outage / timeout: retry later instead of killing the tile
    throw new RetryableError(5000, `overpass unreachable: ${err instanceof Error ? err.message : err}`);
  }
  if (res.status === 429 || res.status >= 500) {
    throw new RetryableError(5000, `overpass ${res.status}`);
  }
  if (!res.ok) throw new Error(`overpass fetch failed: ${res.status}`);
  return res.text();
}

/** OSM API 0.6: near tiles only; far tiles get nothing (and are not cached, so Overpass can fill them later) */
async function fetchOsmApi(tile: Tile, detail: OsmDetail): Promise<string | null> {
  if (detail !== 'full') return null;
  return JSON.stringify(await fetchOsmApiTile(tileBounds(tile), detail));
}

const EMPTY: OsmTileData = { areas: [], lines: [], points: [], buildings: [] };

/** The raw data used to build the detailed drape. Null records missing source coverage. */
export type OsmTerrainSource = Pick<CachedOsmRaw, 'ts' | 'json'> | null;

export function parseOsmTile(raw: OsmTerrainSource): OsmTileData {
  return raw ? parseOverpass(JSON.parse(raw.json) as OverpassJson) : EMPTY;
}

export function osmSourceMode(): OsmSourceMode {
  const v = import.meta.env.VITE_OSM_SOURCE as string | undefined;
  return v === 'auto' || v === 'overpass' || v === 'osm-api' ? v : 'pmtiles';
}

/**
 * The raw OSM cache key of a tile. Our own tiles are cached apart from Overpass / the OSM API (which
 * share theirs), so switching VITE_OSM_SOURCE never serves one upstream's tiles as the other's.
 */
export function osmRawKey(tile: Tile, detail: OsmDetail = 'full', mode: OsmSourceMode = osmSourceMode()): string {
  return `${tileKey(mode === 'pmtiles' ? 'osm-pm' : 'osm', tile, OSM_SCHEMA_VERSION)}/${detail}`;
}

/**
 * The cache key of a tile's terrain mesh: built with the raw OSM `raw` (its download time; our own
 * tiles' kept apart from Overpass') or without OSM. The terrain worker reads and writes it, and the
 * OSM worker writes the z14 terrain mesh it builds on its own surface (osm.worker), so both must agree.
 */
export function terrainMeshKey(tile: Tile, raw?: { ts: number }, mode: OsmSourceMode = osmSourceMode()): string {
  // Seasonal grass shading needs vegetation classes in the coarse meshes, too.
  const dem = tileKey('dem', tile, SCHEMA_VERSION);
  const detailed = tile.z === 14;
  // Detailed meshes preserve carriageway grades at overlapping footbridge landings.
  return raw ? dem + `/${detailed ? 35 : 14}/${mode === 'pmtiles' ? 'op' : 'o'}@${raw.ts}` : dem + `/${detailed ? 8 : 6}`;
}

/** our archives' build, once per thread: a raw tile cached from an earlier build is read anew (tiles/build.sh) */
let archivesStamp: Promise<string | undefined> | undefined;
let pmtiles: PmtilesOsm | undefined;
const pmtilesSource = () => (pmtiles ??= new PmtilesOsm());
export function departureRunway(at: LatLon) {
  return osmSourceMode() === 'pmtiles' ? pmtilesSource().departureRunway(at) : undefined;
}

if (osmSourceMode() === 'pmtiles') {
  setOsmRawStamp('osm-pm/', () => (archivesStamp ??= pmtilesSource().stamp().catch((err) => {
    archivesStamp = undefined;
    throw err;
  })));
}

/** Read the same outlines for the coarser mesh that can border or stand in for z14. */
export async function coarsePadInputs(tile: Tile): Promise<{ areas: OsmArea[]; foundations: BuildingFoundation[]; cacheSuffix: string } | undefined> {
  if (tile.z !== 13 || osmSourceMode() !== 'pmtiles') return undefined;
  const source = pmtilesSource();
  try {
    const [{ water, footings }, riversAndLakes] = await Promise.all([source.padOutlines(tile), source.coarseWaterAreas(tile)]);
    if (!water.length && !footings.length && !riversAndLakes.length) return undefined;
    const areas: OsmArea[] = water.map((area) => ({ rings: area.rings, tags: { ...area.tags, [STANDING_WATER_TAG]: area.id } }));
    areas.push(...riversAndLakes);
    return { areas, foundations: foundationFootprints(footings), cacheSuffix: `/water-shores@${await source.stamp()}` };
  } catch {
    // Coarse terrain remains available while OSM is unreachable.
    return undefined;
  }
}

/**
 * Raw OSM per tile, cached in IndexedDB (Overpass-shaped JSON whichever upstream filled it).
 * 'auto': Overpass first; when it is unreachable (network error, 5xx, 429) use the OSM API 0.6
 * and keep using it for a minute before trying Overpass again.
 */
export class OsmSource implements TileSource {
  readonly name: string;
  private overpassDownUntil = 0;

  constructor(private readonly mode: OsmSourceMode = osmSourceMode()) {
    this.name = mode;
  }

  async fetch(tile: Tile, detail: OsmDetail): Promise<OsmTileData> {
    return parseOsmTile(await this.fetchRaw(tile, detail));
  }

  async fetchRaw(tile: Tile, detail: OsmDetail): Promise<OsmTerrainSource> {
    const key = osmRawKey(tile, detail, this.mode);
    const cached = await getOsmRaw(key);
    if (cached) return cached;
    const json = await this.fetchJson(tile, detail);
    if (json === null) return null;
    const raw = { key, ts: Date.now(), json };
    await putOsmRaw(raw).catch(() => {});
    return raw;
  }

  private async fetchJson(tile: Tile, detail: OsmDetail): Promise<string | null> {
    if (this.mode === 'pmtiles') {
      if (detail !== 'full') return null;
      return pmtilesSource().fetchJson(tile);
    }
    if (this.mode === 'osm-api') return fetchOsmApi(tile, detail);
    if (this.mode === 'overpass') return fetchOverpass(tile, detail);
    if (Date.now() >= this.overpassDownUntil) {
      try {
        return await fetchOverpass(tile, detail);
      } catch (err) {
        if (!(err instanceof RetryableError)) throw err;
        this.overpassDownUntil = Date.now() + OVERPASS_DOWN_MS;
        console.warn(`[osm] ${err.message}; using the OSM API 0.6 for ${OVERPASS_DOWN_MS / 1000} s`);
      }
    }
    return fetchOsmApi(tile, detail);
  }
}
