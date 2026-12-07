import { RetryableError } from '../engine/queue';
import { tileForLatLon, type TileBounds } from './geodesy';

const HEADER_BYTES = 12;
const DIRECTORY_ROW_BYTES = 12;
const MAX_DIRECTORY_BYTES = 2 * 1024 * 1024;
const MAX_SHARD_BYTES = 4 * 1024 * 1024;
const MAX_LEGACY_BYTES = 1024 * 1024;
const SHARD_CACHE_SIZE = 8;

type Range = { offset: number; length: number };
type RecordWithOrdinal<T> = [number, T];

/** A region's outlines, fetched in small spatial chunks. The prefix is the path without its extension. */
export class PadOutlines<T> {
  private directory?: Promise<{ z: number; shards: Map<number, Range> } | undefined>;
  private legacy?: Promise<T[]>;
  private chunks = new Map<number, Promise<RecordWithOrdinal<T>[]>>();

  constructor(private readonly prefix: string, private readonly fetchImpl: typeof fetch, private readonly legacyJson = true) {}

  private async bytes(offset: number, length: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const response = await this.fetchImpl(`${this.prefix}.pack`, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
    if (response.status !== 206) {
      await response.body?.cancel();
      if (response.status === 404 || response.status === 403 || response.status === 200) return undefined;
      throw new RetryableError(5000, `Outline pack ${response.status}`);
    }
    const bytes = await limitedBody(response, length);
    if (bytes?.byteLength !== length) throw new Error('Truncated outline pack');
    return bytes;
  }

  private readDirectory() {
    this.directory ??= (async () => {
      const header = await this.bytes(0, HEADER_BYTES);
      if (!header) return undefined;
      if (new TextDecoder().decode(header.subarray(0, 4)) !== 'PAD1') throw new Error('Unknown outline pack format');
      const view = new DataView(header.buffer);
      const z = view.getUint32(4, true), length = view.getUint32(8, true);
      if (z > 14 || length > MAX_DIRECTORY_BYTES || length % DIRECTORY_ROW_BYTES) throw new Error('Invalid outline directory');
      const shards = new Map<number, Range>();
      if (length) {
        const data = await this.bytes(HEADER_BYTES, length);
        if (!data) throw new Error('Missing outline directory');
        const rows = new DataView(data.buffer);
        for (let i = 0; i < length; i += DIRECTORY_ROW_BYTES) {
          const offset = rows.getUint32(i + 4, true), size = rows.getUint32(i + 8, true);
          if (offset < HEADER_BYTES + length || !size || size > MAX_SHARD_BYTES) throw new Error('Invalid outline shard');
          shards.set(rows.getUint32(i, true), { offset, length: size });
        }
      }
      return { z, shards };
    })().catch((err) => {
      this.directory = undefined;
      throw err;
    });
    return this.directory;
  }

  private chunk(key: number, range: Range) {
    let pending = this.chunks.get(key);
    if (pending) this.chunks.delete(key);
    else {
      pending = (async () => {
        const bytes = await this.bytes(range.offset, range.length);
        if (!bytes) throw new Error('Missing outline shard');
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        const json = await limitedBody(new Response(stream), MAX_SHARD_BYTES);
        if (!json) throw new Error('Outline shard exceeds decoded size limit');
        return JSON.parse(new TextDecoder().decode(json)) as RecordWithOrdinal<T>[];
      })();
      pending.catch(() => { if (this.chunks.get(key) === pending) this.chunks.delete(key); });
    }
    this.chunks.set(key, pending);
    if (this.chunks.size > SHARD_CACHE_SIZE) this.chunks.delete(this.chunks.keys().next().value!);
    return pending;
  }

  private smallLegacyIndex(): Promise<T[]> {
    this.legacy ??= (async () => {
      const reply = await this.fetchImpl(`${this.prefix}.json`, { headers: { Range: `bytes=0-${MAX_LEGACY_BYTES - 1}` } });
      if (reply.status === 404 || reply.status === 403) return [];
      if (!reply.ok) throw new RetryableError(5000, `Outline index ${reply.status}`);
      const total = Number(reply.headers.get('Content-Range')?.split('/')[1]);
      if (reply.status === 206 && (!Number.isFinite(total) || total > MAX_LEGACY_BYTES)) {
        await reply.body?.cancel();
        return [];
      }
      const data = await limitedBody(reply, MAX_LEGACY_BYTES);
      if (!data) return [];
      return JSON.parse(new TextDecoder().decode(data)) as T[];
    })().catch((err) => {
      this.legacy = undefined;
      throw err;
    });
    return this.legacy;
  }

  async near(bounds: TileBounds): Promise<T[]> {
    const directory = await this.readDirectory();
    if (!directory) return this.legacyJson ? this.smallLegacyIndex() : [];
    const { z, shards } = directory;
    const nw = tileForLatLon(bounds.north, bounds.west, z);
    const se = tileForLatLon(bounds.south, bounds.east, z);
    const requests = [];
    for (let y = nw.y; y <= se.y; y++) {
      for (let x = nw.x; x <= se.x; x++) {
        const key = y * 2 ** z + x;
        const range = shards.get(key);
        if (range) requests.push(this.chunk(key, range));
      }
    }
    const unique = new Map<number, T>();
    for (const chunk of await Promise.all(requests)) for (const [ordinal, record] of chunk) unique.set(ordinal, record);
    return [...unique.values()];
  }
}

/** Reject an uncontrolled response before buffering the entire regional object. */
async function limitedBody(response: Response, maximum: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (Number(response.headers.get('Content-Length')) > maximum) {
    await response.body?.cancel();
    return undefined;
  }
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximum) {
      await reader.cancel();
      return undefined;
    }
    parts.push(value);
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.byteLength; }
  return out;
}
