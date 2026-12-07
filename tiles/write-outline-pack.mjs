import { rename, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const HEADER_BYTES = 12;
const DIRECTORY_ROW_BYTES = 12;

export async function writeOutlinePack(output, zoom, groups, count) {
  // PAD1, shard zoom, directory byte length. Each directory row is key, absolute offset, length.
  const directory = Buffer.alloc(HEADER_BYTES + DIRECTORY_ROW_BYTES * groups.size);
  directory.write('PAD1');
  directory.writeUInt32LE(zoom, 4);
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
  console.log(`${output}: ${count} outlines, ${groups.size} shards, ${offset} bytes`);
}
