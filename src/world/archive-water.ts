import { tileBounds, tileForLatLon, type Tile } from './geodesy';
import { type MvtLayer, ringArea } from './mvt';
import { STANDING_WATER_TAG, type LonLat, type OsmArea, type OsmLine } from './osm-types';
import { compactWaterReference, interiorWaterSamples, substantialWater, waterAxes, waterBounds, type WaterReference } from './water-reference';

/** MVT coordinates rounded the same way as the OSM tile decoder. */
export function mvtLonLat(tile: Tile, extent: number): (p: LonLat) => LonLat {
  const n = 2 ** tile.z;
  const r7 = (v: number) => Math.round(v * 1e7) / 1e7;
  return ([x, y]) => [r7((tile.x + x / extent) / n * 360 - 180),
    r7(Math.atan(Math.sinh(Math.PI * (1 - 2 * (tile.y + y / extent) / n))) * 180 / Math.PI)];
}

export interface WaterTile {
  areas: Map<number, OsmArea[]>;
  lines: OsmLine[];
  coast: Set<string>;
}

export function archiveWaterTile(tile: Tile, layers: MvtLayer[]): WaterTile {
  const areas = new Map<number, OsmArea[]>(), lines: OsmLine[] = [], coast = new Set<string>();
  for (const layer of layers) {
    const project = mvtLonLat(tile, layer.extent);
    for (const f of layer.features) {
      const t = f.props;
      if (layer.name === 'areas' && f.id && !t[STANDING_WATER_TAG] &&
        (t.natural === 'water' || t.man_made === 'tailings_pond' || t.waterway === 'riverbank' || t.waterway === 'river' || t.waterway === 'canal') &&
        t.intermittent !== 'yes') {
        const parts = areas.get(f.id) ?? [];
        let area: OsmArea | undefined;
        for (const ring of f.parts) {
          if (ringArea(ring) > 0) {
            area = { tags: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, String(v)])), rings: [] };
            parts.push(area);
          }
          area?.rings.push(ring.map(project));
        }
        areas.set(f.id, parts);
      } else if (layer.name === 'lines' && (t.waterway || t.natural === 'coastline')) {
        for (const part of f.parts) {
          const points = part.map(project);
          if (t.natural === 'coastline') for (const p of points) coast.add(p.toString());
          else lines.push({ points, tags: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, String(v)])) });
        }
      }
    }
  }
  return { areas, lines, coast };
}

/** Resolve a water body's reference independently of which fragment was requested first. */
export async function archiveWaterReference(
  id: number, start: Tile, read: (t: Tile) => Promise<WaterTile>,
): Promise<WaterReference | undefined> {
  const queue = [start], seen = new Set([`${start.x}/${start.y}`]);
  const sources: { tile: Tile; area: OsmArea; data: WaterTile }[] = [];
  for (let i = 0; i < queue.length; i++) {
    const tile = queue[i], data = await read(tile), core = tileBounds(tile);
    for (const area of data.areas.get(id) ?? []) {
      const box = waterBounds(area.rings[0]);
      const nw = tileForLatLon(box.north, box.west, tile.z), se = tileForLatLon(box.south, box.east, tile.z);
      for (let y = nw.y; y <= se.y; y++) for (let x = nw.x; x <= se.x; x++) {
        const key = `${x}/${y}`;
        if (!seen.has(key)) { queue.push({ z: tile.z, x, y }); seen.add(key); }
      }
      if (box.east > core.west && box.west < core.east && box.north > core.south && box.south < core.north)
        sources.push({ tile, area, data });
    }
    // Never stall a terrain worker chasing a continental water body through an old archive.
    if (sources.length && queue.length > 64) return undefined;
  }
  sources.sort((a, b) => a.tile.x - b.tile.x || a.tile.y - b.tile.y);
  const ref = referenceFromPieces(sources);
  return ref && compactWaterReference(ref);
}

export function referenceFromPieces(sources: { tile: Tile; area: OsmArea; data: WaterTile }[]): WaterReference | undefined {
  const ref: WaterReference = { samples: [], axes: [], mouths: [] };
  for (const { area, data, tile } of sources) {
    const ring = area.rings[0];
    if (!substantialWater(ring)) continue;
    const samples = interiorWaterSamples(area.rings);
    if (samples.length > ref.samples.length) ref.samples = samples;
    const tags = area.tags;
    if (tags.man_made !== 'tailings_pond' && !['lake', 'reservoir', 'pond', 'lagoon'].includes(tags.water)) {
      ref.axes.push(...waterAxes(area, data.lines, tileBounds(tile)));
    }
    for (const p of ring) if (data.coast.has(p.toString())) ref.mouths.push(p);
  }
  return ref.axes.length || ref.samples.length || ref.mouths.length ? ref : undefined;
}
