/** Build shared water references directly from an existing regional z14 PMTiles archive. */
import { closeSync, openSync, readSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { archiveWaterTile, referenceFromPieces } from '../src/world/archive-water';
import { parseDirectory, parseHeader } from '../src/world/pmtiles';
import { decodeMvt } from '../src/world/mvt';
import { compactWaterReference, nearbyWaterReference, waterBounds, type WaterReference } from '../src/world/water-reference';
import { tileBounds, type Tile } from '../src/world/geodesy';

import { writeOutlinePack } from './write-outline-pack.mjs';

const file = process.argv[2];
if (!file?.endsWith('.pmtiles')) throw new Error('Expected a regional .pmtiles file');
const fd = openSync(file, 'r');
const bytes = (offset: number, length: number) => {
  const buf = Buffer.allocUnsafe(length);
  if (readSync(fd, buf, 0, length, offset) !== length) throw new Error('Truncated archive');
  return buf;
};
const header = parseHeader(bytes(0, 127));
const unpack = (buf: Buffer, compression: number) => compression === 2 ? gunzipSync(buf) : buf;
const z = 14, first = (4 ** z - 1) / 3;
function tileAt(id: number): Tile {
  let d = id - first, x = 0, y = 0;
  for (let s = 1; s < 2 ** z; s *= 2) {
    const rx = 1 & (d >> 1), ry = 1 & (d ^ rx);
    if (ry === 0) {
      if (rx) { x = s - 1 - x; y = s - 1 - y; }
      [x, y] = [y, x];
    }
    x += rx * s; y += ry * s;
    d = Math.floor(d / 4);
  }
  return { z, x, y };
}

interface Body { id: number; shards: Map<number, Set<number>>; ref: WaterReference; best: number; }
const bodies = new Map<number, Body>();
const layers = new Set(['areas', 'lines']);
function scan(offset: number, length: number) {
  for (const e of parseDirectory(unpack(bytes(offset, length), header.internalCompression))) {
    if (!e.runLength) { scan(header.leafOffset + e.offset, e.length); continue; }
    if (e.tileId < first || e.tileId >= first + 4 ** z) continue;
    const raw = unpack(bytes(header.tileDataOffset + e.offset, e.length), header.tileCompression);
    if (!raw.includes('water') && !raw.includes('tailings_pond')) continue;
    const decoded = decodeMvt(raw, layers);
    for (let n = 0; n < e.runLength; n++) {
      const tile = tileAt(e.tileId + n), core = tileBounds(tile);
      const data = archiveWaterTile(tile, decoded);
      for (const [id, areas] of data.areas) {
        for (const area of areas) {
          const ring = area.rings[0];
          const b = waterBounds(ring);
          if (b.west > core.west && b.east < core.east && b.north < core.north && b.south > core.south) continue;
          if (b.east <= core.west || b.west >= core.east || b.north <= core.south || b.south >= core.north) continue;

          let body = bodies.get(id);
          if (!body) {
            body = { id, shards: new Map(), ref: { samples: [], axes: [], mouths: [] }, best: -1 };
            bodies.set(id, body);
          }
          const part = referenceFromPieces([{ tile, area, data }]);
          const shard = (tile.y >> 3) * 2048 + (tile.x >> 3);
          const tiles = body.shards.get(shard) ?? new Set<number>();
          tiles.add(tile.y * 16384 + tile.x);
          body.shards.set(shard, tiles);
          if (!part) continue;
          if (part.samples.length > body.best) {
            body.best = part.samples.length;
            body.ref.samples = part.samples;
          }
          body.ref.axes.push(...part.axes);
          body.ref.mouths.push(...part.mouths);
        }
      }
    }
  }
}
scan(header.rootOffset, header.rootLength);
closeSync(fd);
const groups = new Map<number, unknown[]>();
let ordinal = 0;
for (const { id, shards, ref } of bodies.values()) {
  if (shards.size === 1 && shards.values().next().value!.size === 1) continue;
  if (!(ref.axes.length || ref.mouths.length || ref.samples.length)) continue;
  const compact = compactWaterReference(ref);
  for (const [shard, tiles] of shards) {
    const bounds = tileBounds({ z: 11, x: shard % 2048, y: Math.floor(shard / 2048) });
    const bucket = groups.get(shard) ?? [];
    bucket.push([ordinal++, { id, tiles: [...tiles], ref: nearbyWaterReference(compact, bounds) }]);
    groups.set(shard, bucket);
  }
}
await writeOutlinePack(file.replace(/\.pmtiles$/, '.hydro.pack'), 11, groups, bodies.size);
