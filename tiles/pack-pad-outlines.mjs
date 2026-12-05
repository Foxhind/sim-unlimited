import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const SHARD_Z = 11;
const SHARD_AXIS = 2 ** SHARD_Z;
const HEADER_BYTES = 12;
const DIRECTORY_ROW_BYTES = 12;

function shard(lon, lat) {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const sin = Math.sin(clamped * Math.PI / 180);
  const x = (lon + 180) / 360;
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  const index = (fraction) => Math.max(0, Math.min(SHARD_AXIS - 1, Math.floor(fraction * SHARD_AXIS)));
  return [index(x), index(y)];
}

async function pack(input) {
  if (!/\.(water|footings)\.json$/.test(input)) throw new Error(`Unknown outline index: ${input}`);
  const output = input.replace(/\.json$/, '.pack');
  const source = await stat(input);
  try {
    if ((await stat(output)).mtimeMs >= source.mtimeMs) return;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const records = JSON.parse(await readFile(input, 'utf8'));
  const groups = new Map();
  for (const [ordinal, record] of records.entries()) {
    const { id, rings } = record;
    if (!rings[0] || rings[0].length < 4) continue;
    let west = Infinity, north = -Infinity, east = -Infinity, south = Infinity;
    for (const [lon, lat] of rings[0]) {
      west = Math.min(west, lon); east = Math.max(east, lon);
      south = Math.min(south, lat); north = Math.max(north, lat);
    }
    const [x0, y0] = shard(west, north), [x1, y1] = shard(east, south);
    const entry = [ordinal, input.endsWith('.footings.json') ? { id, rings } : record];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const key = y * SHARD_AXIS + x;
        const bucket = groups.get(key);
        if (bucket) bucket.push(entry);
        else groups.set(key, [entry]);
      }
    }
  }

  // PAD1, shard zoom, directory byte length. Each directory row is key, absolute offset, length.
  const directory = Buffer.alloc(HEADER_BYTES + DIRECTORY_ROW_BYTES * groups.size);
  directory.write('PAD1');
  directory.writeUInt32LE(SHARD_Z, 4);
  directory.writeUInt32LE(directory.length - HEADER_BYTES, 8);
  const chunks = [directory];
  let offset = directory.length, row = HEADER_BYTES;
  for (const [key, entries] of groups) {
    const chunk = gzipSync(JSON.stringify(entries), { level: 4 });
    directory.writeUInt32LE(key, row);
    directory.writeUInt32LE(offset, row + 4);
    directory.writeUInt32LE(chunk.length, row + 8);
    chunks.push(chunk);
    offset += chunk.length;
    row += DIRECTORY_ROW_BYTES;
  }

  const temporary = `${output}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, Buffer.concat(chunks), { flag: 'wx' });
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`${output}: ${records.length} outlines, ${groups.size} shards, ${offset} bytes`);
}

for (const input of process.argv.slice(2)) await pack(input);
