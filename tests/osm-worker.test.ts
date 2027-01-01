import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BARRIER_TEXTURE, BUILDING_TEXTURE, rgbOf } from '../src/engine/palette';
import { WINDOW_ATTR_FLOATS } from '../src/world/building-mesher';
import { bordersOf, GRID, lattice, M, road, TILE, townOverpassJson, parkOverpassJson } from './roads-helpers';
import type { SurfaceTin } from '../src/world/surface-tin';
import { PmtilesOsm } from '../src/world/osm-pmtiles';
import type { OsmTerrainSource } from '../src/world/osm-source';
import { INSTANCE, TREE_STRIDE } from '../src/world/props-mesher';
import { tileBounds, tileCenter } from '../src/world/geodesy';
import { shownRanges, STRUCTURE } from '../src/world/structure-kinds';
import { AREA_KINDS, DEFAULT_AREA_STYLES, isLiveAreaRamp, LIVE_AREA_KIND_MASK, LIVE_AREA_KIND_SHIFT } from '../src/world/area-styles';
import { unweld } from '../src/world/weld';

const relief = (x: number, y: number) => 500 + 0.2 * x + 0.05 * y;
const store = new Map<string, unknown>();
let osmJson: string | undefined;
/** when the raw OSM was downloaded */
let osmTs = 0;
/** the cache refuses every write (its quota) */
let cacheFull = false;

vi.mock('../src/world/tile-cache', () => ({
  setOsmRawStamp: () => undefined,
  SCHEMA_VERSION: 69,
  hasCachedMesh: async (key: string) => store.has(key),
  getCachedMesh: async (key: string) => store.get(key),
  putCachedMesh: async (r: { key: string }) => {
    if (cacheFull) throw new DOMException('quota', 'QuotaExceededError');
    store.set(r.key, r);
  },
  getOsmRaw: async () => (osmJson ? { key: 'raw', ts: osmTs, json: osmJson } : undefined),
  putOsmRaw: async () => {
    if (cacheFull) throw new DOMException('quota', 'QuotaExceededError');
  },
}));
vi.mock('../src/world/terrain-source', async (orig) => ({
  ...(await orig<typeof import('../src/world/terrain-source')>()),
  loadTileDem: async () => ({ heights: lattice(relief), borders: bordersOf(relief) }),
  demHeights: async (points: ReadonlyArray<unknown>) => new Float64Array(points.length).fill(500),
}));
/** every surface TIN a worker builds, in order */
const tins: SurfaceTin[] = [];
vi.mock('../src/world/surface-tin', async (orig) => {
  const m = await orig<typeof import('../src/world/surface-tin')>();
  return { ...m, buildSurfaceTin: (...a: Parameters<typeof m.buildSurfaceTin>) => { const t = m.buildSurfaceTin(...a); tins.push(t); return t; } };
});

type Handler = (e: { data: unknown }) => Promise<void>;
const posted: Array<Record<string, any>> = [];
const load = async (path: string): Promise<Handler> => {
  const scope = { onmessage: null as null | Handler, postMessage: (m: Record<string, any>) => void posted.push(m) };
  vi.stubGlobal('self', scope);
  await import(path);
  return scope.onmessage!;
};
const terrain = await load('../src/workers/terrain.worker');
const osm = await load('../src/workers/osm.worker');
const { OSM_MESH_SCHEMA } = await import('../src/workers/osm.worker');

async function terrainTin(terrainSource?: OsmTerrainSource): Promise<SurfaceTin> {
  posted.length = 0; tins.length = 0;
  await terrain({ data: { type: 'tile', id: 1, tile: TILE, grid: GRID, terrainSource } });
  expect(posted[0].type).toBe('mesh');
  return tins[0];
}
async function osmReply(detail: 'full' | 'large' = 'full', options = {}): Promise<{ res: Record<string, any>; tin?: SurfaceTin }> {
  posted.length = 0; tins.length = 0;
  await osm({ data: { type: 'osm', id: 2, tile: TILE, detail, ...options } });
  expect(posted[0].type).toBe('mesh');
  return { res: posted[0], tin: tins[0] };
}

/** the cached entry whose key starts so: the OSM worker's mesh (osmmesh), the terrain's (dem) */
const cachedOf = (prefix: string) => [...store.entries()].find(([k]) => k.startsWith(prefix))?.[1] as Record<string, any> | undefined;

it('streams the tile’s mapped wind turbines as terrain-aligned instances and restores them from cache', async () => {
  const { lat, lon } = tileCenter(TILE);
  const { east } = tileBounds(TILE);
  const tags = { power: 'generator', 'generator:source': 'wind', 'height:hub': '80', 'rotor:diameter': '90' };
  osmJson = JSON.stringify({ elements: [
    { type: 'node', id: 1, lat, lon, tags },
    { type: 'node', id: 2, lat, lon: east, tags },
    { type: 'node', id: 3, lat, lon, tags: { ...tags, 'generator:source': 'solar' } },
  ] });
  const first = new Float32Array((await osmReply()).res.trees);
  expect(first).toHaveLength(TREE_STRIDE);
  expect(first[1]).toBeGreaterThan(500);
  expect(first[3]).toBe(80);
  expect(first[5]).toBe(INSTANCE.TURBINE);
  expect(first[8]).toBeCloseTo(45 / 80);
  expect(new Float32Array((await osmReply()).res.trees)).toEqual(first);
});

beforeEach(() => {
  cacheFull = false;
  store.clear();
  osmJson = townOverpassJson();
  osmTs = 0;
});

describe('the OSM worker with the covers', () => {
  it('colours a sloped house plinth with the residential surface underneath it', async () => {
    const footprint = road({}, [[29, 20], [34, 20], [34, 24], [29, 24]]);
    const zone = road({}, [[24, 16], [38, 16], [38, 28], [24, 28]]);
    const nodes = [...footprint.points, ...zone.points].map(([lon, lat], i) => ({ type: 'node', id: i + 1, lon, lat }));
    const house = { type: 'way', id: 9, nodes: [1, 2, 3, 4, 1], tags: { building: 'house' } };
    const residential = { type: 'way', id: 10, nodes: [5, 6, 7, 8, 5], tags: { landuse: 'residential' } };
    const plinthRamps = (res: Record<string, any>) => unweld(new Uint32Array(res.bRamps), 1, new Uint32Array(res.bIndex)).slice(0, 24);
    osmJson = JSON.stringify({ elements: [...nodes, house] });
    const bare = plinthRamps((await osmReply()).res);
    expect(bare).toHaveLength(24);

    osmTs++;
    osmJson = JSON.stringify({ elements: [...nodes, house, residential] });
    const rgb = [143, 132, 121] as const;
    const areaStyles = { ...DEFAULT_AREA_STYLES, residential: { colour: rgb, mode: 'normal' as const, strength: 1 } };
    expect(Array.from(bare, rgbOf)).not.toContainEqual(rgb);
    const styled = plinthRamps((await osmReply('full', { areaStyles })).res);
    expect(Array.from(styled, rgbOf)).toEqual(Array(24).fill(rgb));

    const live = plinthRamps((await osmReply('full', { liveAreaColours: true })).res);
    const kind = AREA_KINDS.findIndex(({ kind }) => kind === 'residential');
    expect(live).toHaveLength(24);
    expect(live.every((ramp) => isLiveAreaRamp(ramp) && ((ramp >>> LIVE_AREA_KIND_SHIFT) & LIVE_AREA_KIND_MASK) === kind)).toBe(true);
  });

  it('emits standalone tanks, towers and pipeline wires with their existing structure kinds', async () => {
    const { points } = road({}, [[31, 31], [32, 32], [33, 32], [34, 33]]);
    const nodes = points.map(([lon, lat], i) => ({ type: 'node', id: i + 1, lon, lat,
      tags: i === 0 ? { man_made: 'storage_tank' } : i === 1 ? { man_made: 'water_tower' } : undefined }));
    const pipe = { type: 'way', id: 5, nodes: [3, 4], tags: { man_made: 'pipeline', location: 'overhead' } };
    osmJson = JSON.stringify({ elements: [...nodes, pipe] });
    const { res } = await osmReply();
    const kinds = new Uint32Array(res.bKinds).filter((_, i) => i % 2 === 1);
    expect(kinds).toContain(STRUCTURE.TANK);
    expect(kinds).toContain(STRUCTURE.TOWER);
    expect(kinds).toContain(STRUCTURE.MAN_MADE);
    expect(res.wires.byteLength).toBeGreaterThan(0);
    expect(res.bCore).toBeGreaterThan(0);
  });

  it('emits radio telescope dishes in bCore under STRUCTURE.MAN_MADE with no mast vertices', async () => {
    const dishRing = road({}, [[28, 28], [34, 28], [34, 34], [28, 34]]);
    const nodes = dishRing.points.map(([lon, lat], i) => ({ type: 'node', id: i + 1, lon, lat }));
    const telescope = {
      type: 'way',
      id: 4908046,
      nodes: [1, 2, 3, 4, 1],
      tags: { area: 'yes', man_made: 'telescope', 'telescope:type': 'radio', 'telescope:diameter': '76', 'tower:construction': 'dish' },
    };
    osmJson = JSON.stringify({ elements: [...nodes, telescope] });
    const { res } = await osmReply();
    const kinds = new Uint32Array(res.bKinds);
    const vertexCount = new Uint32Array(res.bIndex).length || new Uint32Array(res.bRamps).length;
    expect(shownRanges(kinds, vertexCount, 1 << STRUCTURE.MAN_MADE)).toEqual([[0, vertexCount]]);
    expect(shownRanges(kinds, vertexCount, 1 << STRUCTURE.MAST)).toEqual([]);
    expect(res.bCore).toBe(vertexCount);
    expect(res.mastLines.byteLength).toBe(0);
  });

  it('preserves building textures, eave shading and window spill through welding and the mesh cache', async () => {
    const tags = {
      building: 'house', 'building:material': 'cement_block', 'roof:material': 'tar_paper', 'roof:colour': '#547a8b',
      'roof:shape': 'gabled', 'roof:height': '2',
    };
    const { points } = road(tags, [[29, 20], [34, 20], [34, 24], [29, 24]]);
    const neighbour = road(tags, [[29, 24.6], [34, 24.6], [34, 28.6], [29, 28.6]]);
    const nodes = [...points, ...neighbour.points].map(([lon, lat], id) => ({ type: 'node', id: id + 1, lon, lat }));
    const wall = { type: 'way', id: 9, nodes: [1, 2], tags: { barrier: 'wall' } };
    const house = { type: 'way', id: 10, nodes: [1, 2, 3, 4, 1], tags };
    const facing = { type: 'way', id: 11, nodes: [5, 6, 7, 8, 5], tags };
    osmJson = JSON.stringify({ elements: [...nodes, wall, house, facing] });
    const { res } = await osmReply();
    const ramps = new Uint32Array(res.bRamps), textures = new Float32Array(res.bTextures);
    expect(textures.length).toBe(ramps.length);
    expect(new Set(textures)).toEqual(new Set([0, BUILDING_TEXTURE.CEMENT_BLOCK, BUILDING_TEXTURE.ROOF_FELT]));
    expect(rgbOf(ramps[textures.indexOf(BUILDING_TEXTURE.ROOF_FELT)])).toEqual([84, 122, 139]);
    const eaveShade = new Float32Array(res.bEaveShade);
    expect(eaveShade.length).toBe(ramps.length);
    expect(eaveShade.some((v) => v > 0)).toBe(true);
    for (let i = 0; i < eaveShade.length; i++) if (eaveShade[i] !== 0) expect(textures[i]).toBe(BUILDING_TEXTURE.CEMENT_BLOCK);
    const spill = new Uint32Array(res.bWindowLight);
    expect(spill).toHaveLength(ramps.length);
    expect(spill.some((v) => v > 0)).toBe(true);
    const kinds = new Uint32Array(res.bKinds);
    const orderedSpill = unweld(spill, 1, new Uint32Array(res.bIndex));
    for (let i = 0; i < kinds.length; i += 2) {
      if (kinds[i + 1] === STRUCTURE.WALL) {
        expect(orderedSpill.subarray(kinds[i], kinds[i + 2] ?? orderedSpill.length).every((v) => v === 0)).toBe(true);
      }
    }
    const cached = (await osmReply()).res;
    expect(new Float32Array(cached.bTextures)).toEqual(textures);
    expect(new Float32Array(cached.bEaveShade)).toEqual(eaveShade);
    expect(new Uint32Array(cached.bWindowLight)).toEqual(spill);
  });

  it('streams a mapped hedge as an unthinned shrub row and caches it without a solid wall', async () => {
    const { points } = road({}, [[31, 31], [31 + 15 * M, 31]]);
    const nodes = points.map(([lon, lat], id) => ({ type: 'node', id: id + 1, lon, lat }));
    osmJson = JSON.stringify({ elements: [...nodes, { type: 'way', id: 3, nodes: [1, 2], tags: { barrier: 'hedge' } }] });
    const { res } = await osmReply();
    const row = new Float32Array(res.trees);
    expect(row.length).toBeGreaterThan(TREE_STRIDE * 10);
    expect(res.bVertices.byteLength).toBe(0);
    for (let i = 0; i < row.length; i += TREE_STRIDE) {
      expect(row[i + 5]).toBe(INSTANCE.HEDGE);
      expect(row[i + 3]).toBeGreaterThan(1.3);
      expect(row[i + 3]).toBeLessThanOrEqual(1.55);
    }
    expect(new Float32Array((await osmReply()).res.trees)).toEqual(row);
    expect(new Float32Array((await osmReply('full', { treeDensity: 0 })).res.trees)).toEqual(row);
  });

  it('keeps barrier surface attributes with the coloured vertices through welding and caching', async () => {
    const tags = { barrier: 'wall', material: 'brick', colour: '#46644f', height: '3' };
    const { points } = road(tags, [[30, 20], [34, 20]]);
    const nodes = points.map(([lon, lat], id) => ({ type: 'node', id: id + 1, lon, lat }));
    const bollard = { type: 'node', id: 3, lon: points[1][0], lat: points[1][1], tags: { barrier: 'bollard', colour: '#4a6878' } };
    osmJson = JSON.stringify({ elements: [...nodes, bollard, { type: 'way', id: 3, nodes: [1, 2], tags }] });
    const { res } = await osmReply();
    const ramps = new Uint32Array(res.bRamps), attrs = new Float32Array(res.bWindows);
    expect(attrs.length).toBe(ramps.length * WINDOW_ATTR_FLOATS);
    const brick = ramps.findIndex((_, i) => attrs[i * WINDOW_ATTR_FLOATS + 4] === -BARRIER_TEXTURE.BRICK);
    expect(brick).toBeGreaterThanOrEqual(0);
    expect(rgbOf(ramps[brick])).toEqual([70, 100, 79]);
    const post = ramps.findIndex((ramp) => (ramp & 0xffffff) === 0x4a6878);
    expect(post).toBeGreaterThanOrEqual(0);
    expect(attrs.slice(post * WINDOW_ATTR_FLOATS, (post + 1) * WINDOW_ATTR_FLOATS)).toEqual(new Float32Array(WINDOW_ATTR_FLOATS));
    const cached = (await osmReply()).res;
    expect(new Float32Array(cached.bWindows)).toEqual(attrs);
  });

  it('a full cache fails no tile: both workers send their meshes', async () => {
    cacheFull = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await osmReply()).res.bVertices).toBeInstanceOf(ArrayBuffer);
    expect(await terrainTin()).toBeDefined();
    expect(store.size).toBe(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('builds identical road surfaces when IndexedDB cannot store the downloaded OSM or terrain', async () => {
    const json = townOverpassJson();
    osmJson = undefined;
    cacheFull = true;
    const download = vi.spyOn(PmtilesOsm.prototype, 'fetchJson').mockResolvedValue(json);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { res, tin } = await osmReply();
      expect(res.terrainSource?.json).toBe(json);
      expect(tin?.cover).toBeDefined();
      const terrain = await terrainTin(res.terrainSource);
      expect(terrain.cover).toEqual(tin!.cover);
      expect(terrain.tris).toEqual(tin!.tris);
      expect(terrain.vh).toEqual(tin!.vh);
      expect(download).toHaveBeenCalledTimes(1);
      expect(store.size).toBe(0);
    } finally {
      download.mockRestore();
      warn.mockRestore();
    }
  });

  it('leaves the z14 terrain mesh on its surface in the terrain\'s cache: the same bytes, no surface built again', async () => {
    osmTs = 7;
    const o = await osmReply();
    const shared = cachedOf('dem/')!;
    expect(shared.key).toMatch(/\/op@7$|\/o@7$/);
    // the terrain worker takes it: a mesh, no surface built
    expect(await terrainTin()).toBeUndefined();
    expect(new Uint8Array(posted[0].vertices)).toEqual(new Uint8Array(shared.vertices));
    // and it is what the terrain worker builds itself
    store.delete(shared.key);
    const t = await terrainTin();
    expect(t.tris).toEqual(o.tin!.tris);
    const own = cachedOf('dem/')!;
    for (const k of ['vertices', 'ramps', 'morph']) expect(own[k] && new Uint8Array(own[k])).toEqual(shared[k] && new Uint8Array(shared[k]));
    expect([own.nearCount, own.farCount]).toEqual([shared.nearCount, shared.farCount]);
  });

  it('leaves no terrain mesh below the detail zoom, nor over one already cached', async () => {
    await osmReply('large');
    expect(cachedOf('dem/')).toBeUndefined();
    await terrainTin();
    const before = cachedOf('dem/')!;
    for (const k of [...store.keys()]) if (k.startsWith('osmmesh')) store.delete(k);
    await osmReply();
    expect(cachedOf('dem/')).toBe(before);
  });

  it('bakes water on a shared TIN when only the terrain mesh remains cached', async () => {
    const lake = JSON.parse(parkOverpassJson());
    lake.elements.at(-1).tags = { natural: 'water', water: 'lake' };
    osmJson = JSON.stringify(lake);
    const cold = (await osmReply()).res;
    const shared = cachedOf('dem/')!;
    expect(shared).not.toHaveProperty('waterEdges');
    expect(shared.waterDistances).toBeInstanceOf(ArrayBuffer);
    expect(cold.waterDistances).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(cold.waterDistances).some(Boolean)).toBe(true);
    expect((await osmReply()).tin).toBeUndefined();

    store.delete(cachedOf('osmmesh')!.key);
    const rebuilt = (await osmReply()).res;
    expect(tins).toHaveLength(1);
    expect(cachedOf('dem/')).toBe(shared);
    expect(new Uint8Array(rebuilt.waterDistances)).toEqual(new Uint8Array(cold.waterDistances));
    expect(rebuilt.landDistances).toEqual(cold.landDistances);

    store.clear();
    await terrainTin();
    const own = cachedOf('dem/')!;
    expect(own).not.toHaveProperty('waterEdges');
    expect(own).not.toHaveProperty('groundEdges');
    expect(shared).not.toHaveProperty('groundEdges');
    expect(own.transitions).toEqual(shared.transitions);
    expect(own.waterDistances).toEqual(shared.waterDistances);
    expect((await osmReply()).res.waterDistances).toEqual(cold.waterDistances);
  });

  it('adds intermediate indices to an existing cached OSM mesh without rebuilding its terrain', async () => {
    const { res } = await osmReply();
    const cached = cachedOf('osmmesh')!;
    delete cached.midIndex;
    delete cached.rMidIndex;
    delete cached.surfaceLodVersion;
    const upgraded = await osmReply();
    expect(upgraded.tin).toBeUndefined();
    for (const k of ['index', 'rIndex', 'midIndex', 'rMidIndex']) {
      expect(new Uint32Array(upgraded.res[k])).toEqual(new Uint32Array(res[k]));
    }
    expect(cachedOf('osmmesh')!.surfaceLodVersion).toBeGreaterThan(0);
  });

  it('builds the drape on the same surface and covers as the terrain worker', async () => {
    const t = await terrainTin();
    store.clear();
    const o = (await osmReply()).tin!;
    expect(t.cover).toBeDefined();
    expect(o.tris).toEqual(t.tris);
    expect(o.cover).toEqual(t.cover);
  });

  it('builds the covers for a z14 tile with a park and no roads, and says the terrain needs a rebuild', async () => {
    osmJson = parkOverpassJson();
    const { res, tin } = await osmReply();
    expect(tin!.cover).toBeDefined();
    expect(res.roads).toBe(true);
    // from the cache the flag is false
    const again = await osmReply();
    expect(again.res.roads).toBe(false);
  });

  it('builds again once the raw OSM was downloaded anew, on the surface the terrain worker builds from it', async () => {
    const first = await osmReply();
    expect(first.tin).toBeDefined();
    expect((await osmReply()).tin).toBeUndefined();
    // the raw was fetched again (by whoever): neither worker serves the mesh of the old one
    osmJson = parkOverpassJson();
    osmTs = 1000;
    const { res, tin } = await osmReply();
    expect(tin).toBeDefined();
    expect(res.roads).toBe(true);
    // the terrain mesh of the new raw is the OSM worker's, cached on its surface: no surface built again
    expect(await terrainTin()).toBeUndefined();
    // and the terrain worker builds that surface itself without it
    for (const k of [...store.keys()]) if (k.startsWith('dem/')) store.delete(k);
    const t = await terrainTin();
    expect(t.tris).toEqual(tin!.tris);
    expect(t.cover).toEqual(tin!.cover);
    // and both from the cache after
    expect((await osmReply()).tin).toBeUndefined();
    expect(await terrainTin()).toBeUndefined();
  });

  it('builds no cover below the detail zoom', async () => {
    const { tin, res } = await osmReply('large');
    expect(tin!.cover).toBeUndefined();
    expect(res.roads).toBe(false);
  });

  it('sends no glow ground', async () => {
    const { res } = await osmReply();
    expect('glowVertices' in res).toBe(false);
    expect('glowRamps' in res).toBe(false);
    const cached = cachedOf('osmmesh')!;
    expect('glowVertices' in cached).toBe(false);
  });

  it('sends and caches the structure kinds of the building vertices: ascending runs on whole triangles', async () => {
    const { res } = await osmReply();
    const cached = cachedOf('osmmesh') as Record<string, ArrayBuffer>;
    for (const m of [res, cached]) {
      const runs = new Uint32Array(m.bKinds);
      const vertexCount = m.bRamps.byteLength / 4;
      expect(runs.length % 2).toBe(0);
      if (vertexCount > 0) expect(runs[0]).toBe(0);
      for (let i = 0; i < runs.length; i += 2) {
        expect(runs[i] % 3).toBe(0);
        expect(runs[i]).toBeLessThanOrEqual(vertexCount);
        if (i) expect(runs[i]).toBeGreaterThan(runs[i - 2]);
      }
    }
  });

  it('sends and caches the depth levels of the drape, the roads and the water, per vertex or none', async () => {
    const { res } = await osmReply();
    const cached = cachedOf('osmmesh') as Record<string, ArrayBuffer>;
    for (const m of [res, cached]) {
      for (const [levels, ramps] of [['levels', 'ramps'], ['rLevels', 'rRamps'], ['wLevels', 'wRamps']]) {
        expect(m[levels]).toBeInstanceOf(ArrayBuffer);
        expect([0, m[ramps].byteLength]).toContain(m[levels].byteLength);
      }
    }
    // from the cache the same
    const again = await osmReply();
    for (const k of ['levels', 'rLevels', 'wLevels']) expect(again.res[k].byteLength).toBe(res[k].byteLength);
  });

  it('rebuilds road geometry when only a pre-turnout mesh is cached', async () => {
    const { res } = await osmReply();
    const cached = cachedOf('osmmesh')!;
    const oldKey = cached.key.replace(`/${OSM_MESH_SCHEMA}/t`, '/130/t');
    expect(oldKey).not.toBe(cached.key);
    store.delete(cached.key);
    store.set(oldKey, { ...cached, key: oldKey, rAttrs: new ArrayBuffer(0) });

    const rebuilt = await osmReply();
    expect(rebuilt.tin).toBeDefined();
    expect(rebuilt.res.rAttrs.byteLength).toBeGreaterThan(0);
    expect(new Float32Array(rebuilt.res.rAttrs)).toEqual(new Float32Array(res.rAttrs));
    expect(store.has(cached.key)).toBe(true);

    const warm = await osmReply();
    expect(warm.tin).toBeUndefined();
    expect(new Float32Array(warm.res.rAttrs)).toEqual(new Float32Array(rebuilt.res.rAttrs));
  });

  it('rebuilds a traffic mesh without junction splits and restores traffic buffers from the new cache', async () => {
    await osmReply();
    const cached = cachedOf('osmmesh')!;
    const oldKey = cached.key.replace('/' + OSM_MESH_SCHEMA + '/t', '/198/t');
    expect(oldKey).not.toBe(cached.key);
    store.delete(cached.key);
    store.set(oldKey, { ...cached, key: oldKey, trafficWays: undefined, trafficCars: undefined });

    const rebuilt = await osmReply();
    expect(rebuilt.tin).toBeDefined();
    expect(rebuilt.res.trafficWays.byteLength).toBeGreaterThan(0);
    expect(rebuilt.res.trafficCars.byteLength).toBeGreaterThan(0);

    const warm = await osmReply();
    expect(warm.tin).toBeUndefined();
    expect(new Float32Array(warm.res.trafficWays)).toEqual(new Float32Array(rebuilt.res.trafficWays));
    expect(new Float32Array(warm.res.trafficCars)).toEqual(new Float32Array(rebuilt.res.trafficCars));
  });
});
