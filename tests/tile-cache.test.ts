import { describe, expect, it, vi } from 'vitest';
import { cacheBudget, CACHE_BYTES, cachedMeshTileKey, meshBytes, packTransitions, unpackTransitions, pickEvictions, putCachedMesh, putOsmRaw } from '../src/world/tile-cache';

const entries = [
  { key: 'a', ts: 300, bytes: 400 },
  { key: 'b', ts: 100, bytes: 400 },
  { key: 'c', ts: 200, bytes: 400 },
];

describe('pickEvictions', () => {
  it('keeps everything under quota', () => {
    expect(pickEvictions(entries, 10, 10000)).toEqual([]);
  });
  it('evicts oldest first for entry quota', () => {
    expect(pickEvictions(entries, 2, 10000)).toEqual(['b']);
    expect(pickEvictions(entries, 1, 10000)).toEqual(['b', 'c']);
  });
  it('evicts oldest first for byte quota', () => {
    expect(pickEvictions(entries, 10, 800)).toEqual(['b']);
    expect(pickEvictions(entries, 10, 400)).toEqual(['b', 'c']);
  });
  it('handles empty cache', () => {
    expect(pickEvictions([], 0, 0)).toEqual([]);
  });
});
describe('meshBytes', () => {
  it('counts the mesh buffers; a stale glow ground of an old record is not one of them', () => {
    const buf = (n: number) => new ArrayBuffer(n);
    const old = { vertices: buf(8), ramps: buf(4), rVertices: buf(16), glowVertices: buf(100), glowRamps: buf(50) };
    expect(meshBytes(old)).toBe(28);
  });
});

describe('cachedMeshTileKey', () => {
  it('matches terrain, PMTiles and other OSM meshes for the selected tile', () => {
    for (const key of [
      'dem/14/9910/5119/167/1/op@17',
      'osmmesh/14/9910/5119/130/t167/full@17',
      'osmmesh-pm/14/9910/5119/131/t167/full@19',
      'farosm/14/9910/5119/7',
    ]) expect(cachedMeshTileKey(key)).toBe('14/9910/5119');
  });

  it('leaves neighbouring meshes and raw sources outside the reset', () => {
    expect(cachedMeshTileKey('osmmesh-pm/14/9911/5119/131/t167/full@19')).toBe('14/9911/5119');
    expect(cachedMeshTileKey('dem/14/9910/51190/167/1/op@17')).toBe('14/9910/51190');
    expect(cachedMeshTileKey('osm-pm/14/9910/5119/45/full')).toBeUndefined();
  });
});

describe('cacheBudget', () => {
  it('half the quota, from 1 to 8 GB', () => {
    expect(cacheBudget(undefined)).toBe(CACHE_BYTES.MIN);
    expect(cacheBudget(1e9)).toBe(CACHE_BYTES.MIN);
    expect(cacheBudget(4.3e9)).toBe(2.15e9);
    expect(cacheBudget(100e9)).toBe(CACHE_BYTES.MAX);
  });
});

it('rejects cache writes when quota aborts the transaction after successful put requests', async () => {
  const error = new DOMException('Cache is full', 'QuotaExceededError');
  const db = {
    transaction() {
      const transaction = {
        error,
        onabort: undefined as (() => void) | undefined,
        objectStore: () => ({
          put() {
            const request = { result: 'tile', onsuccess: undefined as (() => void) | undefined };
            queueMicrotask(() => request.onsuccess?.());
            return request;
          },
        }),
      };
      setTimeout(() => transaction.onabort?.(), 0);
      return transaction;
    },
  };
  vi.stubGlobal('indexedDB', {
    open() {
      const request = { result: db, onsuccess: undefined as (() => void) | undefined };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
  try {
    const empty = new ArrayBuffer(0);
    await Promise.all([
      expect(putCachedMesh({ key: 'mesh', ts: 0, vertices: empty, ramps: empty })).rejects.toBe(error),
      expect(putOsmRaw({ key: 'raw', ts: 0, json: '{}' })).rejects.toBe(error),
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('round-trips both transition bands across empty vertices and changes of material', () => {
  const words = new Uint16Array([
    0, 210, 12, 65535, 0x4400, 253, 34, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0x4400, 210, 12, 65535, 0, 253, 34, 0,
    0, 210, 34, 0, 0xbc00, 0x8000, 0x3c00, 0xc000,
    0, 78, 34, 0, 0, 0, 0, 0,
  ]);
  const packed = packTransitions(words.buffer);
  expect(packed.byteLength).toBeLessThan(words.byteLength);
  expect(new Uint16Array(unpackTransitions(packed))).toEqual(words);
});
