/** Build the regional manifest from PMTiles directories without reading tile payloads. */
import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { basename } from 'node:path';
import { decompress, parseDirectory, parseHeader } from '../src/world/pmtiles';
import { validateRoadRules, Z14_END_TILE_ID, Z14_FIRST_TILE_ID, type PmtilesManifest, type PmtilesManifestArchive, type RoadRules } from '../src/world/pmtiles-manifest';
import { roadRulesForArchive } from './road-rules';

async function scanArchive(file: string): Promise<PmtilesManifestArchive> {
  const fd = openSync(file, 'r');
  try {
    const read = (offset: number, length: number) => {
      const buffer = Buffer.allocUnsafe(length);
      if (readSync(fd, buffer, 0, length, offset) !== length) throw new Error(`Truncated archive: ${file}`);
      return buffer;
    };
    const headerBytes = read(0, 127);
    const header = parseHeader(headerBytes);
    if (BigInt(header.tileDataOffset) + headerBytes.readBigUInt64LE(64) > fstatSync(fd, { bigint: true }).size) {
      throw new Error(`Truncated archive: ${file}`);
    }

    const z14: number[] = [];
    let previousEnd = Z14_FIRST_TILE_ID;
    async function scan(offset: number, length: number, depth: number) {
      if (depth >= 4) throw new Error(`Directories nested too deep: ${file}`);
      const entries = parseDirectory(await decompress(read(offset, length), header.internalCompression));
      for (const entry of entries) {
        if (!entry.runLength) {
          await scan(header.leafOffset + entry.offset, entry.length, depth + 1);
          continue;
        }
        const start = Math.max(entry.tileId, Z14_FIRST_TILE_ID);
        const end = Math.min(entry.tileId + entry.runLength, Z14_END_TILE_ID);
        if (start >= end) continue;
        const gap = start - previousEnd;
        if (gap < 0) throw new Error(`Overlapping tile runs in ${file}`);
        if (gap === 0 && z14.length) z14[z14.length - 1] += end - start;
        else z14.push(gap, end - start);
        previousEnd = end;
      }
    }
    await scan(header.rootOffset, header.rootLength, 0);
    return { url: basename(file), bounds: header.bounds, z14 };
  } finally {
    closeSync(fd);
  }
}

const args = process.argv.slice(2);
if (args[0] === '--list') {
  const manifest = JSON.parse(readFileSync(args[1], 'utf8')) as PmtilesManifest | string[];
  const urls = Array.isArray(manifest) ? manifest : manifest.archives.map(({ url }) => url);
  for (const url of urls) {
    if (!url.endsWith('.pmtiles') || basename(url) !== url) throw new Error(`Expected a local archive name: ${url}`);
    process.stdout.write(`${url.slice(0, -'.pmtiles'.length)}\n`);
  }
} else {
  // Publishing rescans coverage but keeps per-archive settings from the local manifest.
  const settings = new Map<string, RoadRules>();
  if (args[0] === '--settings') {
    const source = JSON.parse(readFileSync(args[1], 'utf8')) as PmtilesManifest | string[];
    if (!Array.isArray(source)) for (const { url, roadRules } of source.archives) {
      validateRoadRules(roadRules, url);
      if (roadRules) settings.set(url, roadRules);
    }
    args.splice(0, 2);
  }
  if (!args.length || args.some((file) => !file.endsWith('.pmtiles'))) throw new Error('Expected regional .pmtiles files');
  const archives: PmtilesManifestArchive[] = [];
  for (const file of args) {
    const archive = await scanArchive(file);
    archive.roadRules = settings.get(archive.url) ?? roadRulesForArchive(archive.url);
    archives.push(archive);
  }
  const manifest: PmtilesManifest = { version: 1, build: randomUUID(), archives };
  process.stdout.write(`${JSON.stringify(manifest)}\n`);
}
