import { material, snowy, TULIP_MATERIALS } from '../engine/palette';
import { tileForLatLon, tileBounds, type Tile, type TileBounds } from './geodesy';
import type { LonLat, OsmArea } from './osm-types';

const DETAIL_Z = 14;
// A gzip payload served as an opaque asset; the loader decodes it on any static host.
const SOURCE_URL = `${import.meta.env.BASE_URL}tulip-fields-2025.bin`;
const NETHERLANDS: TileBounds = { west: 3.25, south: 50.7, east: 7.3, north: 53.7 };

type BandRecord = [colour: number, rings: LonLat[][]];

export interface TulipBand {
  source: OsmArea;
  ramp: number;
}

interface IndexedBand extends TulipBand {
  bounds: TileBounds;
}

const keyOf = (x: number, y: number): number => y * (1 << DETAIL_Z) + x;

function overlaps(a: TileBounds, b: TileBounds): boolean {
  return a.west < b.east && a.east > b.west && a.south < b.north && a.north > b.south;
}

function indexBands(records: BandRecord[]): Map<number, IndexedBand[]> {
  const index = new Map<number, IndexedBand[]>();
  for (const [colour, rings] of records) {
    const bounds = { west: Infinity, east: -Infinity, south: Infinity, north: -Infinity };
    for (const [lon, lat] of rings[0]) {
      bounds.west = Math.min(bounds.west, lon);
      bounds.east = Math.max(bounds.east, lon);
      bounds.south = Math.min(bounds.south, lat);
      bounds.north = Math.max(bounds.north, lat);
    }
    const band = { source: { rings, tags: {} }, ramp: snowy(material(TULIP_MATERIALS[colour])), bounds };
    const nw = tileForLatLon(bounds.north, bounds.west, DETAIL_Z);
    const se = tileForLatLon(bounds.south, bounds.east, DETAIL_Z);
    for (let y = nw.y; y <= se.y; y++) {
      for (let x = nw.x; x <= se.x; x++) {
        const key = keyOf(x, y);
        let list = index.get(key);
        if (!list) index.set(key, list = []);
        list.push(band);
      }
    }
  }
  return index;
}

let shared: Promise<Map<number, IndexedBand[]>> | undefined;

async function loadIndex(): Promise<Map<number, IndexedBand[]>> {
  const response = await fetch(SOURCE_URL);
  if (!response.ok || !response.body) throw new Error(`Tulip field archive: HTTP ${response.status}`);
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return indexBands(await new Response(stream).json() as BandRecord[]);
}

/** Return whole beds, so a field keeps the same colours and outlines across tile boundaries. */
export async function tulipBands(tile: Tile): Promise<TulipBand[]> {
  if (tile.z < DETAIL_Z - 1 || tile.z > DETAIL_Z) return [];
  const bounds = tileBounds(tile);
  if (!overlaps(bounds, NETHERLANDS)) return [];
  try {
    const index = await (shared ??= loadIndex().catch((err) => {
      shared = undefined;
      console.warn('[terrain] Dutch tulip fields could not be loaded', err);
      throw err;
    }));
    const scale = 1 << (DETAIL_Z - tile.z);
    const bands = new Set<TulipBand>();
    for (let y = tile.y * scale; y < (tile.y + 1) * scale; y++) {
      for (let x = tile.x * scale; x < (tile.x + 1) * scale; x++) {
        for (const band of index.get(keyOf(x, y)) ?? []) {
          if (overlaps(band.bounds, bounds)) bands.add(band);
        }
      }
    }
    return [...bands];
  } catch {
    return [];
  }
}
