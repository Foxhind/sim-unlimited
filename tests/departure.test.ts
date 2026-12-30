import { describe, expect, it } from 'vitest';
import { departureArea, departureProgress } from '../src/world/departure';
import { selectLeaves, shownTiles, type Chunk } from '../src/world/chunks';
import { FULL_DETAIL, REDUCED_DETAIL, setDetail } from '../src/world/detail';
import { tileForLatLon, type Tile } from '../src/world/geodesy';

const start = { lat: 47.2603, lon: 11.3439 };
const area = departureArea(start);
const id = (t: Tile) => `${t.z}/${t.x}/${t.y}`;

describe('departure selection', () => {
  it('orders all nine tiles north up and wraps across the date line', () => {
    const { keys, tiles } = departureArea({ lat: 0, lon: 180 });
    expect(new Set(keys).size).toBe(9);
    expect(tiles[4]).toEqual(tileForLatLon(0, 180, 14));
    expect(tiles[2]).toEqual({ z: 14, x: 0, y: tiles[4].y - 1 });
  });

  it.each([0, 10000])('keeps full families and preloads the normal LOD at %i m', alt => {
    setDetail(REDUCED_DETAIL);
    try {
      const standby: Tile[] = [];
      const leaves = selectLeaves(start, alt, undefined, area.split, standby);
      const shown = shownTiles(leaves, () => true);
      expect(shown.every(t => t.drawn)).toBe(true);
      const keys = new Set(leaves.map(id));
      expect(area.keys.every(k => keys.has(k))).toBe(true);
      const usual = selectLeaves(start, alt);
      expect(standby.map(id).sort()).toEqual(usual.map(id).filter(k => !keys.has(k)).sort());
      expect(standby.length).toBeGreaterThan(0);
    } finally {
      setDetail(FULL_DETAIL);
    }
  });
});

function setup() {
  type Record = Pick<Chunk, 'status' | 'terrainSource' | 'stale'>;
  const ready: Record = { status: 'ready', terrainSource: { ts: 5, json: '{"elements":[]}' } };
  const osm = new Map(area.keys.map(key => [key, ready]));
  const terrain = new Map(osm);
  const shown = new Set(area.keys);
  const ground = new Set(shown);
  const progress = () => departureProgress(area, osm, terrain, shown, key => ground.has(key));
  return { osm, terrain, shown, ground, progress, ready, key: area.keys[8] };
}

describe('departure readiness', () => {
  it('requires both uploads for each tile, including the last corner', () => {
    const { osm, terrain, progress, ready, key } = setup();
    expect(progress()).toMatchObject({ ready: true, osmCount: 9, terrainCount: 9 });
    osm.delete(key);
    expect(progress()).toMatchObject({ ready: false, osmCount: 8, terrainCount: 8 });
    osm.set(key, ready);
    terrain.set(key, { status: 'pending' });
    expect(progress()).toMatchObject({ ready: false, osmCount: 9, terrainCount: 8 });
  });

  it('blocks stale geometry, covered children and outdated collision surfaces', () => {
    const { terrain, shown, ground, progress, ready, key } = setup();
    terrain.set(key, { ...ready, stale: 1 });
    expect(progress().ready).toBe(false);
    terrain.set(key, { ...ready, terrainSource: { ts: 3, json: '{}' } });
    expect(progress().ready).toBe(false);
    terrain.set(key, ready);
    shown.delete(key);
    expect(progress().ready).toBe(false);
    shown.add(key);
    ground.delete(key);
    expect(progress().ready).toBe(false);
  });

  it('distinguishes retryable failure from an uncovered location', () => {
    const { osm, progress, key } = setup();
    osm.set(key, { status: 'error' });
    expect(progress()).toMatchObject({ ready: false, missing: false, retrying: true });
    osm.set(key, { status: 'ready', terrainSource: null });
    expect(progress()).toMatchObject({ ready: false, missing: true, retrying: false });
  });
});
