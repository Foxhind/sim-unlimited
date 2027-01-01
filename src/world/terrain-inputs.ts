import { parseOverpass } from './overpass';
import { coastlineWays } from './coast';
import type { LonLat, OsmTileData } from './osm-types';
import { applyPads, loadPads } from './aerodrome';
import { applyPeaks, groundPeaks, peaksOf } from './peaks';
import { fetchRoadSurface, type RoadSurface, type SurfaceTin } from './surface-tin';
import { DETAIL_Z } from './chunks';
import { loadGroundCover } from './ground-cover';
import { clipTileData } from './clip';
import { tinLocator } from './terrain-tin';
import { buildingCoverage, glowLevels } from './night-glow';
import type { Tile } from './geodesy';
import { climateFaceColor } from './climate-colour';
import { loadTileDem } from './terrain-source';
import { applyQuarryBenches } from './quarry-benches';

/** Prepare the lattice, surface constraints and colours for one rendered terrain tile. */
export async function loadTerrainInputs(tile: Tile, grid: number, osmRaw?: { json: string }, coarsePads?: Pick<OsmTileData, 'areas' | 'foundations'>) {
  const dem = await loadTileDem(tile, grid);
  const { heights, borders, aspect } = dem;
  let coast: LonLat[][] | undefined;
  let roads: RoadSurface | undefined;
  let glow: ((tin: SurfaceTin) => Uint8Array) | undefined;
  let data: ReturnType<typeof parseOverpass> | undefined;
  if (osmRaw) {
    try {
      data = parseOverpass(JSON.parse(osmRaw.json));
    } catch {
      // A corrupt raw cache leaves the DEM's shoreline and any coarse indexed outlines.
    }
  }
  const pads = await loadPads({
    areas: [...(data?.areas ?? []), ...(coarsePads?.areas ?? [])], lines: data?.lines ?? [], arenas: data?.arenas,
    foundations: [...(data?.foundations ?? []), ...(coarsePads?.foundations ?? [])],
  });
  if (data) applyQuarryBenches(tile, grid, heights, data.areas, data.lines);
  applyPads(dem, tile, grid, pads);
  if (data) {
    // mapped summits up to their height (peaks.ts)
    applyPeaks(dem, tile, grid, await groundPeaks(peaksOf(data.points), tile.z));
    coast = coastlineWays(data.lines);
    // the roads with their heights (z14): the surface is built under them
    roads = await fetchRoadSurface(tile, data, pads);
    if (tile.z === DETAIL_Z) {
      // z14 with its OSM, roads or not: every ground cover in the surface, the faces coloured by their cover
      const raw = data;
      glow = (tin) => glowLevels(buildingCoverage(tin, tile, clipTileData(raw, tile).buildings, tinLocator(tin, tile)));
    }
  }
  const cover = await loadGroundCover(tile, grid, tile.z === DETAIL_Z ? data : undefined, roads, coarsePads?.areas);
  return { tile, grid, heights, borders, aspect, slopes: dem.slopes, coast, pads, roads, cover, glow, faceColor: climateFaceColor(tile, grid, heights) };
}
