import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { PadOutlines } from '../src/world/pad-outlines';

it('reads only the spatial shards in reach and deduplicates outlines across their boundary', async () => {
  const blocks = [gzipSync('[[2,"shared"],[3,"west"]]'), gzipSync('[[2,"shared"],[4,"east"]]'), gzipSync('[[5,"far"]]')];
  const header = Buffer.alloc(12 + 3 * 12);
  header.write('PAD1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(36, 8);
  const starts: number[] = [];
  let offset = header.length;
  for (const [i, key] of [5, 6, 15].entries()) {
    const row = 12 + i * 12;
    starts.push(offset);
    header.writeUInt32LE(key, row);
    header.writeUInt32LE(offset, row + 4);
    header.writeUInt32LE(blocks[i].length, row + 8);
    offset += blocks[i].length;
  }
  const data = Buffer.concat([header, ...blocks]);
  const asked: number[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    expect(url).toBe('east.water.pack');
    const [start, end] = new Headers(init?.headers).get('Range')!.slice(6).split('-').map(Number);
    asked.push(start);
    return new Response(new Uint8Array(data.subarray(start, end + 1)), { status: 206 });
  };
  const source = new PadOutlines<string>('east.water', fetchImpl);
  expect(await source.near({ west: -0.1, east: 0.1, south: 1, north: 2 })).toEqual(['shared', 'west', 'east']);
  expect(asked).toEqual([0, 12, starts[0], starts[1]]);
  expect(await source.near({ west: 0.1, east: 1, south: 1, north: 2 })).toEqual(['shared', 'east']);
  expect(asked).toHaveLength(4);
});

it('cancels a large legacy index without decoding it', async () => {
  let cancelled = false;
  const fetchImpl: typeof fetch = async (url) => String(url).endsWith('.pack')
    ? new Response(null, { status: 404 })
    : new Response(new ReadableStream({ cancel: () => { cancelled = true; } }), {
      status: 206, headers: { 'Content-Range': 'bytes 0-1048575/25000000' },
    });
  const source = new PadOutlines('east.water', fetchImpl);
  expect(await source.near({ west: 0, east: 1, south: 1, north: 2 })).toEqual([]);
  expect(cancelled).toBe(true);
});
