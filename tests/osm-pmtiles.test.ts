import { describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { PmtilesOsm, pmtilesToOverpass, restoreArenaOutlines, type AerodromeIndex } from '../src/world/osm-pmtiles';
import { parseOverpass } from '../src/world/overpass';
import { parseDirectory, Pmtiles, zxyToTileId } from '../src/world/pmtiles';
import { Z14_FIRST_TILE_ID, type PmtilesManifest } from '../src/world/pmtiles-manifest';
import { tileBounds, tileForLatLon, type Tile } from '../src/world/geodesy';
import { decodeMvt } from '../src/world/mvt';
import { FOOTING_TAG } from '../src/world/temples';
import { FOUNDATION_TAG, outlineKey, STANDING_WATER_TAG, type LonLat } from '../src/world/osm-types';
import { layer, mvt, square, varint } from './mvt-encoder';

const TILE: Tile = { z: 14, x: 8710, y: 5744 };
const NO_AERODROMES: AerodromeIndex = { aerodromes: [], runways: [] };

it('decodes the tile profile’s Christmas tree points and heights', () => {
  const tags = { 'xmas:feature': 'tree', 'xmas:tree:height': '14' };
  const tile = mvt(layer('points', [{ type: 1, props: tags, parts: [[[2048, 2048]]] }]));
  expect(parseOverpass(pmtilesToOverpass(tile, TILE, NO_AERODROMES)).points).toMatchObject([{ tags }]);
});

describe('PMTiles reader', () => {
  it('numbers tiles along the Hilbert curve, zoom by zoom (spec v3)', () => {
    expect(zxyToTileId(0, 0, 0)).toBe(0);
    expect([[0, 0], [0, 1], [1, 1], [1, 0]].map(([x, y]) => zxyToTileId(1, x, y))).toEqual([1, 2, 3, 4]);
    expect(zxyToTileId(2, 0, 0)).toBe(5);
    expect(zxyToTileId(2, 3, 0)).toBe(20);
  });

  it('decodes a directory: delta ids, run lengths, lengths, offsets (0 = right after the previous)', () => {
    const dir = new Uint8Array([...varint(3), ...varint(5), ...varint(1), ...varint(4), 1, 1, 0, 10, 20, 30, ...varint(1), 0, ...varint(101)]);
    expect(parseDirectory(dir)).toEqual([
      { tileId: 5, offset: 0, length: 10, runLength: 1 },
      { tileId: 6, offset: 10, length: 20, runLength: 1 },
      { tileId: 10, offset: 100, length: 30, runLength: 0 },
    ]);
  });

  it('reads a tile through a leaf directory', async () => {
    // archive: header | root dir (one leaf pointer) | leaf dir (one tile) | tile data
    const tileData = gzipSync(Buffer.from('hello'));
    const id = zxyToTileId(14, TILE.x, TILE.y);
    const leaf = gzipSync(Buffer.from([...varint(1), ...varint(id), 1, ...varint(tileData.length), ...varint(1)]));
    const root = gzipSync(Buffer.from([...varint(1), ...varint(id), 0, ...varint(leaf.length), ...varint(1)]));
    const header = new Uint8Array(127);
    const v = new DataView(header.buffer);
    header.set(new TextEncoder().encode('PMTiles'), 0);
    header[7] = 3;
    const put = (at: number, n: number) => v.setUint32(at, n, true);
    put(8, 127); put(16, root.length);
    put(40, 127 + root.length); put(48, leaf.length);
    put(56, 127 + root.length + leaf.length); put(64, tileData.length);
    header[97] = 2; header[98] = 2; header[100] = 14; header[101] = 14;
    const file = new Uint8Array([...header, ...root, ...leaf, ...tileData]);
    const archive = new Pmtiles(async (o, l) => file.subarray(o, o + l));
    expect(new TextDecoder().decode(await archive.tile(14, TILE.x, TILE.y))).toBe('hello');
    expect(await archive.tile(14, TILE.x + 1, TILE.y)).toBeUndefined();
    expect(await archive.tile(13, TILE.x >> 1, TILE.y >> 1)).toBeUndefined();
  });
});

describe('our archives’ build', () => {
  /** a minimal archive: a header whose root directory is `rootLength` bytes long, the rest empty */
  const archive = (rootLength: number) => {
    const header = new Uint8Array(127 + rootLength);
    const v = new DataView(header.buffer);
    header.set(new TextEncoder().encode('PMTiles'), 0);
    header[7] = 3;
    v.setUint32(8, 127, true); v.setUint32(16, rootLength, true);
    v.setUint32(40, 127 + rootLength, true); v.setUint32(56, 127 + rootLength, true);
    header[97] = 1; header[98] = 2; header[100] = 14; header[101] = 14;
    return header;
  };
  const served = (file: Uint8Array): typeof fetch => (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
    const [a, b] = (init?.headers?.Range ?? 'bytes=0-0').slice(6).split('-').map(Number);
    return new Response(file.slice(a, b + 1), { status: 206 });
  }) as typeof fetch;
  it('stamps a raw tile with it: a rebuilt archive is another build (tile-cache reads it anew)', async () => {
    const once = await new PmtilesOsm('a.pmtiles', served(archive(0))).stamp();
    expect(await new PmtilesOsm('a.pmtiles', served(archive(0))).stamp()).toBe(once);
    expect(await new PmtilesOsm('a.pmtiles', served(archive(1))).stamp()).not.toBe(once);
  });
  it('an archive the manifest lists but the bucket lacks is left out: the others serve, and it is not asked for again', async () => {
    const asked: string[] = [];
    const fetchImpl = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      asked.push(String(url));
      return String(url).startsWith('missing') ? new Response(null, { status: 404 }) : served(archive(0))(url as string, init);
    }) as typeof fetch;
    const osm = new PmtilesOsm('a.pmtiles,missing.pmtiles', fetchImpl);
    expect(await osm.stamp()).toMatch(/^a\.pmtiles:/);
    expect(await osm.stamp()).not.toContain('missing');
    expect(await osm.fetchJson({ z: 14, x: 0, y: 0 })).toBeNull();
    expect(asked.filter((u) => u.startsWith('missing'))).toHaveLength(1);
  });
  it('the map’s prepared names: the places.json beside each archive whose bounds meet the box', async () => {
    // the minimal archive's header bounds are all zero: a point at 0°, 0°
    const osm = new PmtilesOsm('https://x/t/a.pmtiles', served(archive(0)));
    expect(await osm.placesUrls({ west: -1, south: -1, east: 1, north: 1 })).toEqual(['https://x/t/a.places.json']);
    expect(await osm.placesUrls({ west: 10, south: 40, east: 11, north: 41 })).toEqual([]);
  });
  it('finds the nearest indexed aerodrome from a city away from its runway before loading any tiles', async () => {
    const city = { lat: 46.0500, lon: 14.5069 };
    const tile = tileForLatLon(city.lat, city.lon, 14);
    const z14 = [zxyToTileId(tile.z, tile.x, tile.y) - Z14_FIRST_TILE_ID, 1];
    const bounds = { west: 13, east: 17, south: 45, north: 47 };
    const manifest = { version: 1, build: 'cities', archives: [
      { url: 'no-coverage.pmtiles', bounds, z14: [] },
      { url: 'missing.pmtiles', bounds, z14 },
      { url: 'slovenia.pmtiles', bounds, z14 },
    ] } satisfies PmtilesManifest;
    const box = (w: number, s: number, e: number, n: number): LonLat[] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
    const index = {
      aerodromes: [
        { tags: { aeroway: 'aerodrome' }, rings: [box(14.49, 46.09, 14.51, 46.1)] },
        { tags: { aeroway: 'aerodrome', icao: 'LJLJ' }, rings: [box(14.43, 46.21, 14.48, 46.24)] },
        { tags: { aeroway: 'aerodrome' }, rings: [box(14.15, 46.35, 14.19, 46.37)] },
      ],
      runways: [
        { tags: { aeroway: 'runway', surface: 'grass' }, points: [[14.614, 46.044], [14.616, 46.042]] },
        { tags: { aeroway: 'runway', surface: 'asphalt' }, points: [[14.440379, 46.2325], [14.474833, 46.214873]] },
        { tags: { aeroway: 'runway', surface: 'asphalt' }, points: [[14.16, 46.355], [14.18, 46.365]] },
      ],
    } satisfies AerodromeIndex;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith('/index.json')) return Response.json(manifest);
      if (String(url).endsWith('/slovenia.aerodromes.json')) return Response.json(index);
      return new Response(null, { status: 404 });
    });
    const osm = new PmtilesOsm('https://x/tiles/index.json', fetchImpl);
    const runway = await osm.departureRunway(city);
    expect(runway?.lat).toBeCloseTo(46.215, 2);
    expect(runway?.lon).toBeCloseTo(14.474, 2);
    expect(runway?.hdg).toBeCloseTo(306.5, 1);
    expect(fetchImpl.mock.calls).toEqual([
      ['https://x/tiles/index.json', { cache: 'no-cache' }],
      ['https://x/tiles/missing.aerodromes.json'],
      ['https://x/tiles/slovenia.aerodromes.json'],
    ]);
  });
  it('uses the indexed build and bounds without opening archives, then reads the first archive covering the tile', async () => {
    const id = zxyToTileId(TILE.z, TILE.x, TILE.y);
    const coverage = [id - Z14_FIRST_TILE_ID, 1];
    const bounds = { west: 8, east: 14, south: 45, north: 50 };
    const manifest: PmtilesManifest = { version: 1, build: 'one', archives: [
      { url: 'hole.pmtiles', bounds, z14: [coverage[0] + 1, 1], roadRules: { markingColor: 'white' } },
      { url: 'first.pmtiles', bounds, z14: coverage, roadRules: { markingColor: 'yellow', priorityRoadSigns: false } },
      { url: 'second.pmtiles', bounds, z14: coverage, roadRules: { pedestrianPhase: 'parallel' } },
    ] };
    const tileData = gzipSync(mvt(layer('points', [{ type: 1, props: { name: 'First region' }, parts: [[[100, 100]]] }])));
    const root = [1, ...varint(id), 1, ...varint(tileData.length), 1];
    const file = new Uint8Array([...archive(root.length).subarray(0, 127), ...root, ...tileData]);
    const requests: string[] = [];
    const fetchImpl: typeof fetch = (url, init) => {
      const path = new URL(String(url)).pathname;
      requests.push(path);
      if (path.endsWith('/index.json')) return Promise.resolve(Response.json(manifest));
      if (path.endsWith('.aerodromes.json')) return Promise.resolve(Response.json(NO_AERODROMES));
      if (path.endsWith('/first.pmtiles')) return served(file)(url, init);
      return Promise.resolve(new Response(null, { status: 404 }));
    };
    const setting = 'https://x/tiles/index.json';
    const osm = new PmtilesOsm(setting, fetchImpl);
    const stamp = await osm.stamp();
    expect(await osm.placesUrls(bounds)).toEqual(manifest.archives.map(({ url }) => `https://x/tiles/${url.replace('.pmtiles', '.places.json')}`));
    expect(requests).toEqual(['/tiles/index.json']);

    const empty = { ...TILE, x: TILE.x + 20 };
    const blank = JSON.parse((await osm.fetchJson(empty))!);
    expect(blank.elements).toEqual([]);
    expect(blank.roadRules).toBeUndefined();
    expect(requests.filter((path) => path.endsWith('.pmtiles'))).toEqual([]);
    const raw = JSON.parse((await osm.fetchJson(TILE))!);
    expect(parseOverpass(raw).roadRules).toEqual(manifest.archives[1].roadRules);
    expect(raw.elements).toEqual([expect.objectContaining({ tags: { name: 'First region' } })]);
    expect([...new Set(requests.filter((path) => path.endsWith('.pmtiles')))]).toEqual(['/tiles/first.pmtiles']);
    expect(requests.filter((path) => path.endsWith('.aerodromes.json'))).toHaveLength(3);

    manifest.archives[1].roadRules!.priorityRoadSigns = true;
    expect(await new PmtilesOsm(setting, fetchImpl).stamp()).not.toBe(stamp);
    manifest.archives[1].roadRules!.priorityRoadSigns = false;
    manifest.build = 'two';
    expect(await new PmtilesOsm(setting, fetchImpl).stamp()).not.toBe(stamp);
  });
  it('rejects a malformed regional rule before opening the archive', async () => {
    const archive = { url: 'bad.pmtiles', bounds: tileBounds(TILE), z14: [], roadRules: { priorityRoadSigns: 'false' } };
    const osm = new PmtilesOsm('https://x/index.json', async () => Response.json({ version: 1, build: 'one', archives: [archive] }));
    await expect(osm.stamp()).rejects.toThrow('invalid roadRules for bad.pmtiles');
  });
  it.each(['archive URL', 'indexed manifest'])('preserves whole water and foundation outlines with an %s', async (input) => {
    const corner = { z: 14, x: 8192, y: 8192 };
    const box = (d: number): LonLat[] => [[-d, -d], [d, -d], [d, d], [-d, d], [-d, -d]];
    const tags = { natural: 'water', water: 'lake' };
    const lake = { id: 'r17', rings: [box(0.0008), box(0.0002)], tags };
    // The owner is west of the seam, while the first corner and the tagged vector feature are east of it.
    const exterior: LonLat[] = [[0.0007, -0.0008], [0.0007, 0.0008], [-0.0015, 0.0008], [-0.0015, -0.0008], [0.0007, -0.0008]];
    const foundation = { id: 'r18', rings: [exterior, box(0.0002)] };
    const buildingTags = { building: 'industrial', name: 'Warehouse', height: '21', 'roof:shape': 'flat' };
    const clipped = gzipSync(mvt(layer('areas', [
      { type: 3, props: { ...tags, [STANDING_WATER_TAG]: lake.id }, parts: [square(0, 0, 50)] },
      { type: 3, props: { ...buildingTags, [FOUNDATION_TAG]: foundation.id }, parts: [square(0, 0, 50)] },
      { type: 3, props: { 'building:part': 'yes' }, parts: [square(70, 50, 20)] },
    ])));
    const id = zxyToTileId(corner.z, corner.x, corner.y);
    const root = [1, ...varint(id), 1, ...varint(clipped.length), 1];
    const file = new Uint8Array([...archive(root.length).subarray(0, 127), ...root, ...clipped]);
    let waterReads = 0;
    const fetchImpl: typeof fetch = (url, init) => {
      if (String(url).endsWith('/index.json')) return Promise.resolve(Response.json({
        version: 1, build: 'outlines', archives: [{
          url: 'a.pmtiles', bounds: { west: 0, east: 0, north: 0, south: 0 }, z14: [id - Z14_FIRST_TILE_ID, 1],
        }],
      } satisfies PmtilesManifest));
      if (String(url).endsWith('.pack')) return Promise.resolve(new Response(null, { status: 404 }));
      if (String(url).endsWith('.water.json')) {
        waterReads++;
        return Promise.resolve(Response.json([lake]));
      }
      if (String(url).endsWith('.aerodromes.json')) return Promise.resolve(Response.json(NO_AERODROMES));
      if (String(url).endsWith('.footings.json')) return Promise.resolve(Response.json([foundation]));
      return served(file)(url, init);
    };
    const osm = new PmtilesOsm(input === 'indexed manifest' ? 'https://x/tiles/index.json' : 'a.pmtiles', fetchImpl);
    const fineTiles = [corner, { ...corner, x: corner.x - 1 }, { ...corner, y: corner.y - 1 }, { ...corner, x: corner.x - 1, y: corner.y - 1 }];
    const json = await Promise.all(fineTiles.map((tile) => osm.fetchJson(tile)));
    const parsed = json.map((raw) => parseOverpass(JSON.parse(raw!)));
    for (const { areas, foundations } of parsed) {
      expect(areas).toEqual([{ rings: lake.rings, tags: { ...tags, type: 'multipolygon', [STANDING_WATER_TAG]: lake.id } }]);
      expect(foundations).toEqual([{ rings: foundation.rings }]);
    }
    expect(parsed[0].buildings).toHaveLength(1);
    expect(parsed[0].buildings[0].tags[FOOTING_TAG]).toBe(outlineKey(foundation.rings[0]));
    expect(parsed[1].buildings).toEqual([{ rings: foundation.rings, tags: { ...buildingTags, type: 'multipolygon' } }]);
    expect(await osm.padOutlines({ z: 13, x: 4095, y: 4095 })).toEqual({ water: [lake], footings: [foundation] });
    expect(waterReads).toBe(1);
  });
  it('emits a shared ground outline and restores each member with its own walls and tags', async () => {
    const tile = { z: 14, x: 8192, y: 8192 };
    const box = (w: number, e: number): LonLat[] => [[w, 0], [e, 0], [e, -0.001], [w, -0.001], [w, 0]];
    const mainland = { building: 'hospital', height: '21' };
    const annex = { building: 'hospital', height: '9' };
    const left = [box(0, 0.002)], right = [box(0.002, 0.003)];
    const footing = {
      id: 'w100', rings: [box(0, 0.003)],
      members: [{ featureId: '1002', rings: left }, { featureId: '1012', rings: right }],
    };
    const clipped = gzipSync(mvt(layer('areas', [
      { id: 1002, type: 3, props: mainland, parts: [square(0, 0, 50)] },
      { id: 1012, type: 3, props: annex, parts: [square(50, 0, 30)] },
    ])));
    const id = zxyToTileId(tile.z, tile.x, tile.y);
    const root = [1, ...varint(id), 1, ...varint(clipped.length), 1];
    const file = new Uint8Array([...archive(root.length).subarray(0, 127), ...root, ...clipped]);
    const fetchImpl: typeof fetch = (url, init) => {
      if (String(url).endsWith('.footings.json')) return Promise.resolve(Response.json([footing]));
      if (String(url).endsWith('.aerodromes.json')) return Promise.resolve(Response.json(NO_AERODROMES));
      return String(url).endsWith('.pmtiles') ? served(file)(url, init) : Promise.resolve(new Response(null, { status: 404 }));
    };
    const osm = new PmtilesOsm('a.pmtiles', fetchImpl);
    const { foundations, buildings } = parseOverpass(JSON.parse((await osm.fetchJson(tile))!));
    expect(foundations).toEqual([{ rings: footing.rings, buildingOutlines: [outlineKey(left[0]), outlineKey(right[0])] }]);
    expect(buildings).toEqual([{ rings: left, tags: mainland }, { rings: right, tags: annex }]);
  });
  it('fails (to be retried) only when no archive opens', async () => {
    const none = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
    await expect(new PmtilesOsm('a.pmtiles,b.pmtiles', none).stamp()).rejects.toThrow(/404/);
  });
  it('after a failed opening the next tiles fail at once, unasked, until the retry pause is over', async () => {
    vi.useFakeTimers();
    try {
      let asked = 0;
      const down = (async () => { asked++; return new Response(null, { status: 403 }); }) as unknown as typeof fetch;
      const osm = new PmtilesOsm('tiles/index.json', down);
      await expect(osm.fetchJson(TILE)).rejects.toThrow(/403/);
      for (let i = 0; i < 20; i++) await expect(osm.fetchJson(TILE)).rejects.toThrow(/403/);
      expect(asked).toBe(1);
      vi.advanceTimersByTime(15001);
      await expect(osm.fetchJson(TILE)).rejects.toThrow(/403/);
      expect(asked).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('our tiles as Overpass JSON', () => {
  it('areas, lines and points come back through parseOverpass with their tags', () => {
    const data = mvt(
      layer('areas', [
        { type: 3, props: { building: 'house', 'roof:shape': 'gabled', 'building:levels': 2 }, parts: [square(100, 100, 50)] },
        // a courtyard: the exterior and its hole become a multipolygon
        { type: 3, props: { building: 'apartments' }, parts: [square(1000, 1000, 300), [[1100, 1100], [1100, 1200], [1200, 1200], [1200, 1100], [1100, 1100]]] },
        { type: 3, props: { landuse: 'farmland' }, parts: [square(2000, 2000, 500)] },
      ]),
      layer('lines', [
        { type: 2, props: { highway: 'primary', lanes: 2 }, parts: [[[0, 10], [4096, 10]]] },
        { type: 2, props: { natural: 'coastline' }, parts: [[[0, 3000], [500, 3000], [500, 3500], [0, 3000]]] },
        { type: 2, props: { railway: 'tram', electrified: 'contact_line', lit: 'yes' }, parts: [[[500, 500], [1000, 500]]] },
        { type: 2, props: { railway: 'subway', location: 'underground' }, parts: [[[500, 800], [1000, 800]]] },
      ]),
      layer('points', [
        { type: 1, props: { man_made: 'mast', height: 120 }, parts: [[[2048, 2048]]] },
        { type: 1, props: { railway: 'signal', 'railway:signal:position': 'left' }, parts: [[[750, 500]]] },
        { type: 1, props: { power: 'generator', 'generator:source': 'wind', 'height:hub': 80, 'rotor:diameter': 90 }, parts: [[[1900, 2000]]] },
      ]),
    );
    const osm = parseOverpass(pmtilesToOverpass(data, TILE, NO_AERODROMES));
    expect(osm.buildings.map((b) => [b.tags.building, b.rings.length])).toEqual([['apartments', 2], ['house', 1]]);
    expect(osm.buildings.find((b) => b.tags.building === 'house')!.tags).toEqual({ building: 'house', 'roof:shape': 'gabled', 'building:levels': '2' });
    expect(osm.areas.map((a) => a.tags.landuse)).toEqual(['farmland']);
    expect(osm.lines.map((l) => l.tags.highway ?? l.tags.natural ?? l.tags.railway)).toEqual(['primary', 'coastline', 'tram', 'subway']);
    expect(osm.lines.find((l) => l.tags.railway === 'tram')?.tags).toMatchObject({ electrified: 'contact_line', lit: 'yes' });
    expect(osm.lines.find((l) => l.tags.railway === 'subway')?.tags.location).toBe('underground');
    expect(osm.points).toEqual([
      { at: expect.any(Array), tags: { man_made: 'mast', height: '120' } },
      { at: expect.any(Array), tags: { railway: 'signal', 'railway:signal:position': 'left' } },
      { at: expect.any(Array), tags: { power: 'generator', 'generator:source': 'wind', 'height:hub': '80', 'rotor:diameter': '90' } },
    ]);

    const b = tileBounds(TILE);
    const road = osm.lines[0].points;
    expect(road[0][0]).toBeCloseTo(b.west, 6);
    expect(road[1][0]).toBeCloseTo(b.east, 6);
  });

  it('an area reaching past the tile edge (a sports ground, SimProfile GROUND_BUFFER_PX) comes back whole', () => {
    const data = mvt(layer('areas', [{ type: 3, props: { leisure: 'stadium' }, parts: [[[-1000, 3500], [1500, 3500], [1500, 5000], [-1000, 5000], [-1000, 3500]]] }]));
    const osm = parseOverpass(pmtilesToOverpass(data, TILE, NO_AERODROMES));
    const b = tileBounds(TILE);
    const ring = osm.areas[0].rings[0];
    expect(Math.min(...ring.map(([lon]) => lon))).toBeLessThan(b.west);
    expect(Math.min(...ring.map(([, lat]) => lat))).toBeLessThan(b.south);
    expect(Math.max(...ring.map(([lon]) => lon))).toBeGreaterThan(b.west);
  });

  it('groups ring-shaped parts with columns while keeping the arena outline for the ground', () => {
    const outer = square(300, 300, 600);
    const hole = square(450, 450, 300).reverse();
    const data = mvt(layer('areas', [
      { type: 3, props: { building: 'stadium' }, parts: [outer, hole] },
      { type: 3, props: { 'building:part': 'roof', min_height: 22 }, parts: [outer, hole] },
      { type: 3, props: { 'building:part': 'yes' }, parts: [outer, hole] },
      { type: 3, props: { 'building:part': 'yes' }, parts: [square(420, 350, 10)] },
      { type: 3, props: { 'building:part': 'yes' }, parts: [square(570, 570, 10)] },
    ]));
    const osm = parseOverpass(pmtilesToOverpass(data, TILE, NO_AERODROMES));
    const footing = outlineKey(osm.arenas![0]);
    expect(osm.buildings.map((b) => b.tags[FOOTING_TAG] === footing)).toEqual([true, true, true, false]);
  });

  it('recovers a whole stadium by feature ID from the tile beyond the buffer cut', async () => {
    const partial = mvt(layer('areas', [{ id: 55, type: 3, props: { building: 'stadium' }, parts: [square(3900, 600, 708)] }]));
    const [west] = decodeMvt(partial);
    const [east] = decodeMvt(mvt(layer('areas', [
      { id: 19, type: 3, props: { building: 'stadium' }, parts: [square(100, 2000, 700)] },
      { id: 55, type: 3, props: { building: 'stadium' }, parts: [square(-196, 600, 800)] },
    ])));
    const read = vi.fn(async () => east);
    const neighbour = { ...TILE, x: TILE.x + 1 };
    const restored = await restoreArenaOutlines(west, TILE, read);
    expect(read).toHaveBeenCalledExactlyOnceWith(neighbour);
    expect(restored.get(west.features[0])).toMatchObject({ tile: neighbour, feature: east.features[1] });
    expect(parseOverpass(pmtilesToOverpass(partial, TILE, NO_AERODROMES)).arenas).toBeUndefined();
  });

  it('aerodromes within reach of the tile and runways crossing it come whole from the index', () => {
    const b = tileBounds(TILE);
    const near: [number, number][] = [[b.east + 0.01, b.south], [b.east + 0.03, b.south], [b.east + 0.03, b.north], [b.east + 0.01, b.north], [b.east + 0.01, b.south]];
    const far = near.map(([lon, lat]) => [lon + 1, lat] as [number, number]);
    const runway: [number, number][] = [[b.west - 0.02, (b.south + b.north) / 2], [b.east + 0.02, (b.south + b.north) / 2]];
    const index: AerodromeIndex = {
      aerodromes: [{ tags: { aeroway: 'aerodrome', icao: 'NEAR' }, rings: [near] }, { tags: { aeroway: 'aerodrome', icao: 'FAR' }, rings: [far] }],
      runways: [{ tags: { aeroway: 'runway', width: '45' }, points: runway }, { tags: { aeroway: 'runway' }, points: runway.map(([lon, lat]) => [lon, lat + 1]) }],
    };
    const osm = parseOverpass(pmtilesToOverpass(undefined, TILE, index));
    expect(osm.areas.map((a) => a.tags.icao)).toEqual(['NEAR']);
    expect(osm.areas[0].rings[0]).toEqual(near);
    expect(osm.lines.map((l) => l.points)).toEqual([runway]);
  });
});
