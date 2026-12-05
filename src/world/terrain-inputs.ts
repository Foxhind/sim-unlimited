import { parseOverpass } from './overpass';
import { coastlineWays } from './coast';
import type { LonLat } from './osm-types';
import { applyPads, loadPads, type Pad } from './aerodrome';
import { applyPeaks, groundPeaks, peaksOf } from './peaks';
import { fetchRoadSurface, type RoadSurface, type SurfaceTin } from './surface-tin';
import { DETAIL_Z } from './chunks';
import { buildGroundCover, type GroundCover } from './ground-cover';
import { clipTileData } from './clip';
import { tinLocator } from './terrain-tin';
import { buildingCoverage, glowLevels } from './night-glow';
import type { Tile } from './geodesy';
import { climateFaceColor } from './climate-colour';
import { loadTileDem } from './terrain-source';

/** Prepare the lattice, surface constraints and colours for one rendered terrain tile. */
export async function loadTerrainInputs(tile: Tile, grid: number, osmRaw?: { json: string }) {
  const dem = await loadTileDem(tile, grid);
  const { heights, borders } = dem;
  let coast: LonLat[][] | undefined;
  let pads: Pad[] = [];
  let roads: RoadSurface | undefined;
  let cover: GroundCover | undefined;
  let glow: ((tin: SurfaceTin) => Uint8Array) | undefined;
  if (osmRaw) {
    let data: ReturnType<typeof parseOverpass> | undefined;
    try {
      data = parseOverpass(JSON.parse(osmRaw.json));
    } catch {
      // corrupt raw cache: fall back to unflattened relief and the DEM's shoreline
    }
    if (data) {
      // aerodromes on their pads (a DEM outage fails the tile as retryable, like its own DEM)
      pads = await loadPads(data);
      applyPads(dem, tile, grid, pads);
      // mapped summits up to their height (peaks.ts)
      applyPeaks(dem, tile, grid, await groundPeaks(peaksOf(data.points), tile.z));
      coast = coastlineWays(data.lines);
      // the roads with their heights (z14): the surface is built under them
      roads = await fetchRoadSurface(tile, data, pads);
      if (tile.z === DETAIL_Z) {
        // z14 with its OSM, roads or not: every ground cover in the surface, the faces coloured by their cover
        const raw = data;
        cover = buildGroundCover(tile, grid, raw, roads);
        glow = (tin) => glowLevels(buildingCoverage(tin, tile, clipTileData(raw, tile).buildings, tinLocator(tin, tile)));
      }
    }
  }
  return { tile, grid, heights, borders, coast, pads, roads, cover, glow, faceColor: climateFaceColor(tile, grid, heights) };
}
