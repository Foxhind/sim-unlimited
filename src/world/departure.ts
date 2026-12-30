import { DETAIL_Z, MIN_Z, type Chunk, type ChunkStatus } from './chunks';
import { tileForLatLon, type LatLon, type Tile } from './geodesy';
import type { OsmTerrainSource } from './osm-source';

export function departureArea(at: LatLon) {
  const z = DETAIL_Z;
  const n = 2 ** z;
  const center = tileForLatLon(at.lat, at.lon, z);
  const tiles: Tile[] = [];
  const split = new Set<string>();
  // Row-major, north up. Split whole quadtree branches so no parent overlaps its children.
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = (center.x + dx + n) % n, y = center.y + dy;
      tiles.push({ z, x, y });
      for (let level = MIN_Z; level < z; level++) {
        split.add(`${level}/${x >> (z - level)}/${y >> (z - level)}`);
      }
    }
  }
  return { tiles, split, keys: tiles.map(t => `${t.z}/${t.x}/${t.y}`) };
}

export function departureProgress(
  area: ReturnType<typeof departureArea>,
  osm: ReadonlyMap<string, { status: ChunkStatus; terrainSource?: OsmTerrainSource }>,
  terrain: ReadonlyMap<string, Pick<Chunk, 'status' | 'stale' | 'terrainSource'>>,
  shown: ReadonlySet<string>,
  groundReady: (key: string) => boolean,
) {
  let missing = false, retrying = false;
  const cells = area.keys.map(key => {
    const data = osm.get(key), mesh = terrain.get(key);
    if (data?.status === 'error' || mesh?.status === 'error') retrying = true;
    // A successfully processed empty archive response can still mean no OSM coverage.
    if (data?.status === 'ready' && data.terrainSource === null) missing = true;
    if (data?.status !== 'ready' || !data.terrainSource) return 0;
    if (mesh?.status !== 'ready' || mesh.stale || mesh.terrainSource?.ts !== data.terrainSource.ts) return 1;
    return 2;
  });
  const osmCount = cells.filter(c => c >= 1).length;
  const terrainCount = cells.filter(c => c === 2).length;
  const ready = terrainCount === cells.length && area.keys.every(key => shown.has(key) && groundReady(key));
  return { cells, osmCount, terrainCount, ready, missing, retrying };
}

export type DepartureProgress = ReturnType<typeof departureProgress>;
