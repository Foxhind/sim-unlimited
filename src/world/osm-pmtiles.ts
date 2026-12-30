/**
 * The sim's own OSM tiles (M6 prototype, tiles/SimProfile.java) as Overpass-shaped JSON, so the raw
 * OSM cache and every reader of it (parseOverpass) stay as they are.
 *
 * A z14 tile has three layers with the raw OSM tags of the Overpass FULL_FILTER selection: `areas`
 * (polygons: buildings, land cover, water, aeroway surfaces), `lines`, `points`. Aerodrome outlines
 * and runway centrelines come whole from `<archive>.aerodromes.json` instead, as Overpass hands
 * them over whole (and from AERODROME_REACH_DEG around the tile, see overpass.ts).
 */
import { archiveWaterReference, archiveWaterTile, mvtLonLat, type WaterTile } from './archive-water';
import { restoreAerialways, type RestoredAerialways } from './archive-aerialways';
import { nearbyWaterReference, substantialWater, type WaterReference } from './water-reference';
import { tileBounds, tileForLatLon, type LatLon, type Tile, type TileBounds } from './geodesy';
import { buildingAnchor, clipPolyline } from './clip';
import { PadOutlines as OutlinePack } from './pad-outlines';
import { decodeMvt, ringArea, type MvtFeature, type MvtLayer } from './mvt';
import { AERODROME_REACH_DEG, roadReachBounds, type OverpassJson, type RawNode, type RawRelation, type RawWay } from './overpass';
import { COVERAGE_ZOOM, coversZ14, decodeZ14Coverage, validateRoadRules, type PmtilesManifest, type RoadRules } from './pmtiles-manifest';
import { httpRange, Pmtiles, zxyToTileId } from './pmtiles';
import { CLIPPED_ARENA_TAG, FOUNDATION_TAG, STANDING_WATER_TAG, WATER_ID_TAG, outlineKey, type BuildingFoundation, type BuildingFootprint, type LonLat, type OsmArea, type OsmBuilding, type OsmLine } from './osm-types';
import { indexedRunwayStart, type RunwayStart } from './runway';
import { isIceRoad } from './way-styles';

export interface AerodromeIndex {
  aerodromes: { tags: Record<string, string>; rings: LonLat[][] }[];
  runways: { tags: Record<string, string>; points: LonLat[] }[];
}

const LAYERS = new Set(['areas', 'lines', 'points']);
const AREAS = new Set(['areas']);
const WATER_LAYERS = new Set(['areas', 'lines']);
const LIFT_LAYERS = new Set(['lines', 'points']);
const LINE_LAYER = new Set(['lines']);
export { restoreAerialways };

function cached<K, V>(cache: Map<K, Promise<V>>, key: K, load: () => Promise<V>): Promise<V> {
  let pending = cache.get(key);
  if (pending) cache.delete(key);
  else {
    pending = load();
    pending.catch(() => { if (cache.get(key) === pending) cache.delete(key); });
  }
  cache.set(key, pending);
  if (cache.size > 64) cache.delete(cache.keys().next().value!);
  return pending;
}
const OUTLINE_Z = 14;
type IndexedOutline = BuildingFootprint & { id: string };
type IndexedFooting = IndexedOutline & { members?: { featureId: string; rings?: LonLat[][] }[] };
type OutlineRecords = { water: IndexedOutline & OsmArea; footings: IndexedFooting };
type OutlineFile = keyof OutlineRecords;
type PadOutlines = { [K in OutlineFile]: OutlineRecords[K][] };
/** The building buffer used by SimProfile.java, as a fraction of a tile. */
const BUILDING_BUFFER = 32 / 256;

const isArena = (f: MvtFeature): boolean =>
  f.type === 3 && f.props.building === 'stadium' && (!f.props['building:part'] || f.props['building:part'] === 'no');

/** Directions in which the archive clipped this outline against its buffer. */
function clippedSides(f: MvtFeature, extent: number): { x: number[]; y: number[] } {
  const lo = -extent * BUILDING_BUFFER, hi = extent - lo;
  const xs = new Set<number>(), ys = new Set<number>();
  for (const ring of f.parts) for (const [x, y] of ring) {
    if (x <= lo) xs.add(-1);
    if (x >= hi) xs.add(1);
    if (y <= lo) ys.add(-1);
    if (y >= hi) ys.add(1);
  }
  return { x: [...xs], y: [...ys] };
}

type ArenaFeature = { feature: MvtFeature; extent: number; tile: Tile };

/** builds Overpass elements with fresh negative ids */
class Elements {
  readonly elements: (RawNode | RawWay | RawRelation)[] = [];
  private id = 0;

  private node(p: LonLat, tags?: Record<string, string>): number {
    const id = --this.id;
    this.elements.push(tags ? { type: 'node', id, lon: p[0], lat: p[1], tags } : { type: 'node', id, lon: p[0], lat: p[1] });
    return id;
  }

  point(p: LonLat, tags: Record<string, string>): void {
    this.node(p, tags);
  }

  way(points: LonLat[], tags?: Record<string, string>): number {
    const closed = points.length > 3 && points[0][0] === points[points.length - 1][0] && points[0][1] === points[points.length - 1][1];
    const ids = (closed ? points.slice(0, -1) : points).map((p) => this.node(p));
    if (closed) ids.push(ids[0]);
    const id = --this.id;
    this.elements.push(tags ? { type: 'way', id, nodes: ids, tags } : { type: 'way', id, nodes: ids });
    return id;
  }

  /** [outer, ...holes]: a closed way when it has no holes, else a multipolygon relation */
  polygon(rings: LonLat[][], tags: Record<string, string>): void {
    if (rings.length === 1) {
      this.way(rings[0], tags);
      return;
    }
    const members = rings.map((r, i) => ({ type: 'way', ref: this.way(r), role: i === 0 ? 'outer' : 'inner' }));
    this.elements.push({ type: 'relation', id: --this.id, members, tags: { ...tags, type: 'multipolygon' } });
  }
}

const strTags = (props: Record<string, string | number | boolean>): Record<string, string> =>
  Object.fromEntries(Object.entries(props).map(([k, v]) => [k, String(v)]));

const buildingId = (f: MvtFeature) => String(f.props[FOUNDATION_TAG] ?? f.id ?? '');

function indexedBuildings(footings: IndexedFooting[]): Map<string, LonLat[][]> {
  const buildings = new Map<string, LonLat[][]>();
  for (const { id, rings, members } of footings) {
    if (members) {
      for (const member of members) buildings.set(member.featureId, member.rings ?? rings);
    } else {
      buildings.set(id, rings);
    }
  }
  return buildings;
}

export function foundationFootprints(footings: IndexedFooting[]): BuildingFoundation[] {
  return footings.map(({ rings, members }) => members
    ? { rings, buildingOutlines: members.map((member) => outlineKey((member.rings ?? rings)[0])) }
    : { rings });
}

function addLayers(out: Elements, layers: MvtLayer[], tile: Tile, wholeArenas: ReadonlyMap<MvtFeature, ArenaFeature>,
  wholeBuildings: ReadonlyMap<string, LonLat[][]>, outlines?: PadOutlines, wholeAerialways?: RestoredAerialways): void {
  const wholeWater = new Set(outlines?.water.map(({ id }) => id));
  const emitted = new Set<string>();
  const emittedLandmarks = new Set<string>();
  const emittedLifts = new Set<number>();
  for (const layer of layers) {
    const ll = mvtLonLat(tile, layer.extent);
    for (const f of layer.features) {
      const tags = strTags(f.props);
      const waterId = tags[STANDING_WATER_TAG];
      delete tags[STANDING_WATER_TAG];
      delete tags[FOUNDATION_TAG];
      if (layer.name === 'points' && f.type === 1) {
        for (const part of f.parts) for (const p of part) out.point(ll(p), tags);
      } else if (layer.name === 'lines' && f.type === 2) {
        const restoredParts = f.id !== undefined ? wholeAerialways?.lines.get(f.id) : undefined;
        if (restoredParts && f.id !== undefined) {
          if (!emittedLifts.has(f.id)) {
            emittedLifts.add(f.id);
            for (const pts of restoredParts) if (pts.length >= 2) out.way(pts, tags);
          }
          continue;
        }
        for (const part of f.parts) if (part.length >= 2) out.way(part.map(ll), tags);
      } else if (layer.name === 'areas' && f.type === 3) {
        if (waterId !== undefined && wholeWater.has(waterId)) continue;
        const wholeLandmark = tags['sim:landmark_outline'];
        if (wholeLandmark) {
          delete tags['sim:landmark_outline'];
          const key = f.id === undefined ? wholeLandmark : String(f.id);
          if (emittedLandmarks.has(key)) continue;
          try {
            const polygons: LonLat[][][] = JSON.parse(wholeLandmark);
            for (const rings of polygons) out.polygon(rings, tags);
            emittedLandmarks.add(key);
            continue;
          } catch {
            // A damaged outline can still use the vector tile's local geometry.
          }
        }
        if (tags['piste:type'] && !tags.area) tags.area = 'yes';
        const foundationId = buildingId(f);
        const rings = wholeBuildings.get(foundationId);
        if (rings) {
          if (!emitted.has(foundationId)) out.polygon(rings, tags);
          emitted.add(foundationId);
          continue;
        }
        if (f.id && !waterId && (tags.natural === 'water' || tags.man_made === 'tailings_pond' ||
          tags.landuse === 'basin' && tags.water && tags.water !== 'no' || ['riverbank', 'river', 'canal'].includes(tags.waterway))) {
          tags[WATER_ID_TAG] = String(f.id);
        }
        const arena = isArena(f);
        const wholeArena = wholeArenas.get(f);
        const sides = wholeArena || !arena ? undefined : clippedSides(f, layer.extent);
        if (sides && (sides.x.length || sides.y.length)) tags[CLIPPED_ARENA_TAG] = 'yes';
        const source = wholeArena?.feature ?? f;
        const project = wholeArena ? mvtLonLat(wholeArena.tile, wholeArena.extent) : ll;
        // MVT 2.1: an exterior ring (area > 0 in tile units, y down) and then its holes
        let poly: LonLat[][] | undefined;
        for (const ring of source.parts) {
          if (ring.length < 4) continue;
          if (ringArea(ring) > 0) {
            if (poly) out.polygon(poly, tags);
            poly = [ring.map(project)];
          } else poly?.push(ring.map(project));
        }
        if (poly) out.polygon(poly, tags);
      }
    }
  }
}

function bboxOf(pts: LonLat[]): TileBounds {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const [lon, lat] of pts) {
    west = Math.min(west, lon); east = Math.max(east, lon);
    south = Math.min(south, lat); north = Math.max(north, lat);
  }
  return { west, east, south, north };
}

const meets = (a: TileBounds, b: TileBounds) => a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south;

/** the window overpassQuery asks aerodrome outlines from */
function aerodromeWindow(b: TileBounds): TileBounds {
  const dLat = AERODROME_REACH_DEG;
  const dLon = AERODROME_REACH_DEG / Math.max(0.1, Math.cos((((b.north + b.south) / 2) * Math.PI) / 180));
  return { west: b.west - dLon, east: b.east + dLon, south: b.south - dLat, north: b.north + dLat };
}

function addAerodromes(out: Elements, index: AerodromeIndex, tile: Tile): void {
  const b = tileBounds(tile);
  const wide = aerodromeWindow(b);
  for (const a of index.aerodromes) if (a.rings[0]?.length && meets(bboxOf(a.rings[0]), wide)) out.polygon(a.rings, a.tags);
  for (const r of index.runways) if (r.points.length >= 2 && meets(bboxOf(r.points), b)) out.way(r.points, r.tags);
}

/** a decompressed z14 tile (or none) + the aerodrome index → Overpass-shaped JSON */
export function pmtilesToOverpass(mvt: Uint8Array | undefined, tile: Tile, index: AerodromeIndex): OverpassJson {
  return layersToOverpass(mvt ? decodeMvt(mvt, LAYERS) : [], tile, index);
}

function layersToOverpass(layers: MvtLayer[], tile: Tile, index: AerodromeIndex, wholeArenas = new Map<MvtFeature, ArenaFeature>(), outlines?: PadOutlines,
  wholeBuildings = new Map<string, LonLat[][]>(), recoveredBuildings: OsmBuilding[] = [], wholeAerialways?: RestoredAerialways): OverpassJson {
  const out = new Elements();
  const water = outlines?.water ?? [];
  const footings = outlines?.footings ?? [];
  addLayers(out, layers, tile, wholeArenas, wholeBuildings, outlines, wholeAerialways);
  for (const point of wholeAerialways?.points ?? []) out.point(point.at, point.tags);
  for (const area of water) out.polygon(area.rings, { ...area.tags, [STANDING_WATER_TAG]: area.id });
  for (const building of recoveredBuildings) out.polygon(building.rings, building.tags);
  addAerodromes(out, index, tile);
  return { elements: out.elements, ...(footings.length && { foundations: foundationFootprints(footings) }) };
}

/** A concave building's owner tile can miss the footprint. Read its attributes at a real corner. */
async function recoverFoundationBuildings(
  tile: Tile, layers: MvtLayer[], outlines: ReadonlyMap<string, LonLat[][]>, readAreas: (tile: Tile) => Promise<MvtLayer[]>,
): Promise<OsmBuilding[]> {
  const bounds = tileBounds(tile);
  const present = new Set(layers.filter((layer) => layer.name === 'areas')
    .flatMap((layer) => layer.features.map(buildingId)));
  const pending = new Map<string, Promise<MvtLayer[]>>();
  const buildings = await Promise.all([...outlines].map(async ([id, rings]) => {
    if (present.has(id)) return undefined;
    const [lon, lat] = buildingAnchor(rings[0]);
    if (lon < bounds.west || lon >= bounds.east || lat <= bounds.south || lat > bounds.north) return undefined;
    const [cornerLon, cornerLat] = rings[0][0];
    const source = tileForLatLon(cornerLat, cornerLon, OUTLINE_Z);
    const key = `${source.x}/${source.y}`;
    let neighbours = pending.get(key);
    if (!neighbours) pending.set(key, neighbours = readAreas(source));
    for (const layer of await neighbours) {
      const feature = layer.features.find((f) => f.type === 3 && buildingId(f) === id);
      if (!feature) continue;
      const tags = strTags(feature.props);
      delete tags[FOUNDATION_TAG];
      return { rings, tags };
    }
    return undefined;
  }));
  return buildings.filter((building) => building !== undefined);
}

/** Recover stadium outlines clipped by the standard building buffer in existing archives. */
export async function restoreArenaOutlines(
  layer: MvtLayer | undefined, tile: Tile, read: (tile: Tile) => Promise<MvtLayer | undefined>,
): Promise<Map<MvtFeature, ArenaFeature>> {
  const restored = new Map<MvtFeature, ArenaFeature>();
  if (!layer) return restored;
  const pending = new Map<string, Promise<MvtLayer | undefined>>();
  for (const feature of layer.features) {
    if (!isArena(feature) || feature.id === undefined || feature.id === 0) continue;
    const sides = clippedSides(feature, layer.extent);
    const candidates: Tile[] = [];
    const size = 2 ** tile.z;
    for (const dy of [0, ...sides.y]) for (const dx of [0, ...sides.x]) {
      const x = tile.x + dx, y = tile.y + dy;
      if ((dx || dy) && x >= 0 && x < size && y >= 0 && y < size) candidates.push({ z: tile.z, x, y });
    }
    for (const candidate of candidates) {
      const key = `${candidate.x}/${candidate.y}`;
      let loading = pending.get(key);
      if (!loading) pending.set(key, loading = read(candidate));
      const neighbour = await loading;
      if (!neighbour) continue;
      const whole = neighbour.features.find((f) => {
        if (f.id !== feature.id || !isArena(f)) return false;
        const cuts = clippedSides(f, neighbour.extent);
        return !cuts.x.length && !cuts.y.length;
      });
      if (whole) {
        restored.set(feature, { feature: whole, extent: neighbour.extent, tile: candidate });
        break;
      }
    }
  }
  return restored;
}

/** the manifest tiles/build.sh writes: the archives' URLs, relative to it (under the site's base path) */
const DEFAULT_MANIFEST = `${import.meta.env?.BASE_URL ?? '/'}tiles/index.json`;

/**
 * VITE_PMTILES_URL: archive URLs, comma-separated, or (default) a manifest .json listing them.
 * Each archive serves the tiles within its bounds; a regional build is one archive per extract.
 */
export function pmtilesSetting(): string {
  return (import.meta.env?.VITE_PMTILES_URL as string | undefined) || DEFAULT_MANIFEST;
}

/** how long a failed opening of the archives stands before a tile asks again */
const OPEN_RETRY_MS = 15000;

interface Archive {
  url: string;
  tiles: Pmtiles;
  bounds: TileBounds;
  coverage?: number[];
  roadRules?: RoadRules;
  index?: Promise<AerodromeIndex>;
  water?: OutlinePack<OutlineRecords['water']>;
  hydro?: OutlinePack<{ id: number; tiles?: number[]; ref: WaterReference }>;
  waterTiles?: Map<string, Promise<WaterTile>>;
  waterRefs?: Map<number, Promise<WaterReference | undefined>>;
  footings?: OutlinePack<OutlineRecords['footings']>;
}

/** our archives and their aerodrome indexes, shared by every tile of a worker */
export class PmtilesOsm {
  private build?: Promise<{ archives: Archive[]; stamp: string }>;
  /** after the manifest or every archive failed: until then each tile fails with the same error, unasked */
  private failedUntil = 0;
  private failure?: unknown;

  constructor(private readonly setting = pmtilesSetting(), private readonly fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  private async load() {
    if (!/\.json($|\?)/.test(this.setting)) {
      return this.openLegacy(this.setting.split(',').map((u) => u.trim()).filter(Boolean));
    }
    const res = await this.fetchImpl(this.setting, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`pmtiles manifest ${this.setting}: ${res.status}`);
    const base = new URL(this.setting, globalThis.location?.href ?? 'http://localhost/');
    const manifest = await res.json() as PmtilesManifest | string[] | null;
    if (Array.isArray(manifest)) return this.openLegacy(manifest.map((url) => new URL(url, base).href));
    if (manifest?.version !== 1 || typeof manifest.build !== 'string' || !manifest.build || !Array.isArray(manifest.archives)) {
      throw new Error(`pmtiles: invalid manifest ${this.setting}`);
    }
    const archives = manifest.archives.map(({ url, bounds, z14, roadRules }): Archive => {
      if (typeof url !== 'string' || !url || !bounds || ![bounds.west, bounds.south, bounds.east, bounds.north].every(Number.isFinite)) {
        throw new Error(`pmtiles: invalid archive in ${this.setting}`);
      }
      validateRoadRules(roadRules, url);
      url = new URL(url, base).href;
      return { url, bounds, roadRules, coverage: decodeZ14Coverage(z14), tiles: new Pmtiles(httpRange(url, this.fetchImpl)) };
    });
    // The stamp is stored on every raw tile. Include manifest-only edits without copying
    // every archive's settings into each cache entry.
    let stamp = `${base.href}:${manifest.build}`;
    if (archives.some(a => a.roadRules)) {
      const rules = JSON.stringify(archives.map(a => [a.url, a.roadRules]));
      let hash = 0x811c9dc5;
      for (let i = 0; i < rules.length; i++) hash = Math.imul(hash ^ rules.charCodeAt(i), 0x01000193);
      stamp += `:${hash >>> 0}`;
    }
    return { archives, stamp };
  }

  /**
   * URL lists carry no bounds or build stamp. Open their headers up front and retain the archives
   * that are available, as before.
   */
  private async openLegacy(urls: string[]) {
    const opened = await Promise.allSettled(urls.map(async (url) => {
      const tiles = new Pmtiles(httpRange(url, this.fetchImpl));
      const h = await tiles.header();
      return { archive: { url, tiles, bounds: h.bounds }, stamp: `${url}:${h.rootOffset}:${h.rootLength}:${h.leafOffset}:${h.tileDataOffset}` };
    }));
    const failed = opened.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    const ok = opened.flatMap((o) => (o.status === 'fulfilled' ? [o.value] : []));
    if (urls.length && !ok.length) throw failed[0].reason;
    for (const f of failed) console.warn('pmtiles: archive left out:', f.reason);
    return { archives: ok.map(({ archive }) => archive), stamp: ok.map(({ stamp }) => stamp).join('|') };
  }

  private open() {
    if (!this.build && Date.now() < this.failedUntil) return Promise.reject(this.failure);
    this.build ??= this.load().catch((err) => {
      this.build = undefined;
      this.failure = err;
      this.failedUntil = Date.now() + OPEN_RETRY_MS;
      throw err;
    });
    return this.build;
  }

  private async readTile(archive: Archive, tile: Tile): Promise<Uint8Array | undefined> {
    if (tile.z === COVERAGE_ZOOM && archive.coverage && !coversZ14(archive.coverage, zxyToTileId(tile.z, tile.x, tile.y))) {
      return undefined;
    }
    return archive.tiles.tile(tile.z, tile.x, tile.y);
  }

  private aerodromes(a: Archive): Promise<AerodromeIndex> {
    a.index ??= this.fetchImpl(a.url.replace(/\.pmtiles$/, '') + '.aerodromes.json')
      .then((r) => {
        if (!r.ok) throw new Error(`aerodrome index ${r.status}`);
        return r.json() as Promise<AerodromeIndex>;
      })
      .catch((err) => {
        a.index = undefined;
        throw err;
      });
    return a.index;
  }

  async departureRunway(at: LatLon): Promise<RunwayStart | null> {
    const { archives } = await this.open();
    const tile = tileForLatLon(at.lat, at.lon, COVERAGE_ZOOM);
    const bounds = aerodromeWindow(tileBounds(tile));
    const nw = tileForLatLon(bounds.north, bounds.west, tile.z);
    const se = tileForLatLon(bounds.south, bounds.east, tile.z);
    const nearbyTiles: number[] = [];
    for (let y = nw.y; y <= se.y; y++) {
      for (let x = nw.x; x <= se.x; x++) nearbyTiles.push(zxyToTileId(tile.z, x, y));
    }
    // The bounding box alone can cover places far outside a country's actual extract.
    const nearby = archives.filter(({ bounds: extent, coverage }) => meets(bounds, extent) &&
      (!coverage || nearbyTiles.some(id => coversZ14(coverage, id))));
    const results = await Promise.allSettled(nearby.map(a => this.aerodromes(a)));
    const indexes = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    return indexedRunwayStart(indexes.flatMap(i => i.aerodromes), indexes.flatMap(i => i.runways), at);
  }

  private outlineIndex<K extends OutlineFile>(a: Archive, file: K): OutlinePack<OutlineRecords[K]> {
    return new OutlinePack<OutlineRecords[K]>(a.url.replace(/\.pmtiles$/, '') + `.${file}`, this.fetchImpl);
  }

  async padOutlines(tile: Tile): Promise<PadOutlines> {
    if (tile.z < OUTLINE_Z - 1 || tile.z > OUTLINE_Z) return { water: [], footings: [] };
    const reach = roadReachBounds(tileBounds(tile));
    const archives = (await this.open()).archives.filter((a) => meets(reach, a.bounds));
    const [water, footings] = await Promise.all([
      Promise.all(archives.map((a) => (a.water ??= this.outlineIndex(a, 'water')).near(reach))),
      Promise.all(archives.map((a) => (a.footings ??= this.outlineIndex(a, 'footings')).near(reach))),
    ]);
    return { water: this.outlinesOf(reach, water), footings: this.outlinesOf(reach, footings) };
  }

  private outlinesOf<T extends IndexedOutline>(reach: TileBounds, indexes: T[][]): T[] {
    const result = new Map<string, T[]>();
    for (const index of indexes) {
      // An OSM multipolygon can have several components. Copy them together from the first archive.
      const grouped = new Map<string, T[]>();
      for (const area of index) {
        if (!area.rings[0]?.length || !meets(reach, bboxOf(area.rings[0]))) continue;
        const parts = grouped.get(area.id);
        if (parts) parts.push(area);
        else grouped.set(area.id, [area]);
      }
      for (const [id, parts] of grouped) if (!result.has(id)) result.set(id, parts);
    }
    return [...result].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, parts]) => parts);
  }

  /** Raw tiles cached from another build are stale (tile-cache getOsmRaw). */
  async stamp(): Promise<string> {
    return (await this.open()).stamp;
  }

  /** Use the tagged road network where OpenFreeMap would flatten an ice road into a regular road. */
  async farRoads(tile: Tile): Promise<OsmLine[] | undefined> {
    const bounds = tileBounds(tile);
    for (const archive of (await this.open()).archives) {
      if (!meets(bounds, archive.bounds)) continue;
      const bytes = await this.readTile(archive, tile);
      if (!bytes) continue;
      const [layer] = decodeMvt(bytes, LINE_LAYER);
      if (!layer?.features.some((f) => f.type === 2 && isIceRoad(f.props))) return undefined;
      const ll = mvtLonLat(tile, layer.extent);
      const roads = layer.features.flatMap((f) => {
        if (f.type !== 2 || !f.props.highway) return [];
        const tags = strTags(f.props);
        return f.parts.flatMap((part) => clipPolyline(part.map(ll), bounds).map((points) => ({ points, tags })));
      });
      return roads.some((road) => isIceRoad(road.tags)) ? roads : undefined;
    }
    return undefined;
  }

  /** the map's prepared names (`<archive>.places.json`, tiles/SimProfile.java) of the archives that meet a box */
  async placesUrls(box: TileBounds): Promise<string[]> {
    const { archives } = await this.open();
    return archives.filter((a) => meets(box, a.bounds)).map((a) => a.url.replace(/\.pmtiles$/, '') + '.places.json');
  }

  private hydroIndex(archive: Archive) {
    return archive.hydro ??= new OutlinePack(archive.url.replace(/\.pmtiles$/, '.hydro'), this.fetchImpl, false);
  }

  private waterTile(archive: Archive, tile: Tile, layers?: MvtLayer[]): Promise<WaterTile> {
    return cached(archive.waterTiles ??= new Map(), `${tile.x}/${tile.y}`, async () => {
      if (layers) return archiveWaterTile(tile, layers);
      const bytes = await this.readTile(archive, tile);
      return archiveWaterTile(tile, bytes ? decodeMvt(bytes, WATER_LAYERS) : []);
    });
  }

  /** Only read detailed shorelines that the index places on this terrain-only tile or its edge. */
  async coarseWaterAreas(tile: Tile): Promise<OsmArea[]> {
    const reach = roadReachBounds(tileBounds(tile));
    const archives = (await this.open()).archives.filter(a => meets(reach, a.bounds));
    const groups = await Promise.all(archives.map(async (archive) => {
      const records = await this.hydroIndex(archive).near(reach);
      const requested = new Map<number, Map<number, WaterReference>>();
      for (const { id, tiles, ref } of records) for (const key of tiles ?? []) {
        const child = { z: OUTLINE_Z, x: key % 16384, y: Math.floor(key / 16384) };
        if (!meets(reach, tileBounds(child))) continue;
        const refs = requested.get(key) ?? new Map();
        refs.set(id, ref);
        requested.set(key, refs);
      }
      const parts = await Promise.all([...requested].map(async ([key, refs]) => {
        const child = { z: OUTLINE_Z, x: key % 16384, y: Math.floor(key / 16384) };
        const data = await this.waterTile(archive, child);
        const areas: OsmArea[] = [];
        for (const [id, ref] of refs) for (const area of data.areas.get(id) ?? []) {
          if (meets(bboxOf(area.rings[0]), reach)) areas.push({ ...area, waterReference: nearbyWaterReference(ref, reach) });
        }
        return areas;
      }));
      return parts.flat();
    }));
    return groups.flat();
  }

  private async waterReferences(archive: Archive, tile: Tile, layers: MvtLayer[]) {
    const local = await this.waterTile(archive, tile, layers);
    if (!local.areas.size) return {};
    const reach = roadReachBounds(tileBounds(tile));
    const records = await this.hydroIndex(archive).near(reach);
    const indexed = new Map(records.map(({ id, ref }) => [id, ref]));
    // A query near a shard edge can also return the neighbouring cut of the same profile.
    for (const record of records) if (record.tiles?.includes(tile.y * 16384 + tile.x)) indexed.set(record.id, record.ref);
    const refs = archive.waterRefs ??= new Map();
    const result: Record<string, WaterReference> = {};
    for (const [id, parts] of local.areas) {
      const shared = indexed.get(id);
      if (shared) { result[id] = nearbyWaterReference(shared, reach); continue; }
      if (!parts.some((a) => substantialWater(a.rings[0]))) continue;
      const ref = await cached(refs, id, () => archiveWaterReference(id, tile, t => this.waterTile(archive, t)));
      if (ref) result[id] = nearbyWaterReference(ref, reach);
    }
    return result;
  }

  async fetchJson(tile: Tile): Promise<string | null> {
    const { archives } = await this.open();
    const b = tileBounds(tile);
    const own = archives.filter((a) => meets(b, a.bounds));
    // The whole parent edge is needed to reproduce its border simplification for mixed zoom seams.
    const outlines = tile.z === OUTLINE_Z ? await this.padOutlines({ z: tile.z - 1, x: tile.x >> 1, y: tile.y >> 1 }) : undefined;
    if (!own.length && !outlines?.water.length && !outlines?.footings.length) return null;
    // the first archive that has the tile serves it; aerodromes come from every archive within reach
    let layers: MvtLayer[] = [];
    let roadRules: RoadRules | undefined;
    let wholeArenas = new Map<MvtFeature, ArenaFeature>();
    let wholeAerialways: RestoredAerialways | undefined;
    let waterReferences: Record<string, WaterReference> = {};
    for (const archive of own) {
      const mvt = await this.readTile(archive, tile);
      if (!mvt) continue;
      roadRules = archive.roadRules;
      layers = decodeMvt(mvt, LAYERS);
      waterReferences = await this.waterReferences(archive, tile, layers);
      wholeArenas = await restoreArenaOutlines(layers.find((l) => l.name === 'areas'), tile, async (t) => {
        const neighbour = await this.readTile(archive, t);
        return neighbour && decodeMvt(neighbour, AREAS)[0];
      });
      wholeAerialways = await restoreAerialways(layers, tile, async (t) => {
        const neighbour = await this.readTile(archive, t);
        return neighbour ? decodeMvt(neighbour, LIFT_LAYERS) : [];
      });
      break;
    }
    const wide = aerodromeWindow(b);
    const wholeBuildings = indexedBuildings(outlines?.footings ?? []);
    const [indexes, recoveredBuildings] = await Promise.all([
      Promise.all(archives.filter((a) => meets(wide, a.bounds)).map((a) => this.aerodromes(a))),
      wholeBuildings.size ? recoverFoundationBuildings(tile, layers, wholeBuildings, async (source) => {
        const box = tileBounds(source);
        const found = await Promise.all(archives.filter((a) => meets(box, a.bounds)).map(async (archive) => {
          const mvt = await this.readTile(archive, source);
          return mvt ? decodeMvt(mvt, AREAS) : [];
        }));
        return found.flat();
      }) : [],
    ]);
    const index: AerodromeIndex = { aerodromes: indexes.flatMap((i) => i.aerodromes), runways: indexes.flatMap((i) => i.runways) };
    const raw = layersToOverpass(layers, tile, index, wholeArenas, outlines, wholeBuildings, recoveredBuildings, wholeAerialways);
    if (roadRules) raw.roadRules = roadRules;
    if (Object.keys(waterReferences).length) raw.waterReferences = waterReferences;
    return JSON.stringify(raw);
  }
}
