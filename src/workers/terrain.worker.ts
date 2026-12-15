import { RetryableError } from '../engine/queue';
import { getCachedMesh, getOsmRaw, putCachedMesh } from '../world/tile-cache';
import type { Tile } from '../world/geodesy';
import { buildTerrainMesh, terrainMeshBuffers, type TerrainTileBuffers } from '../world/terrain-mesher';
import { coarsePadInputs, osmRawKey, terrainMeshKey } from '../world/osm-source';
import { loadTerrainInputs } from '../world/terrain-inputs';
import { isDefaultAreaStyles, LIVE_AREA_COLOUR_CACHE_SUFFIX, type AreaStyles } from '../world/area-styles';
import { isNeutralGrade, NEUTRAL_GRADE, type ColourGrade } from '../world/landsat-process';

export interface TileRequest {
  type: 'tile';
  id: number;
  tile: Tile;
  grid: number;
  /** Landsat colour correction (relief inspector); a graded mesh is neither read from nor written to the cache */
  grade?: ColourGrade;
  /** the area filters (area styles editor); not the defaults: the mesh is neither read from nor written to the cache */
  areaStyles?: AreaStyles;
  liveAreaColours?: boolean;
}

export interface MeshResponse extends TerrainTileBuffers {
  type: 'mesh';
  id: number;
}

export interface ErrorResponse {
  type: 'error';
  id: number;
  retryable: boolean;
  message: string;
}

interface WorkerScope {
  onmessage: ((e: MessageEvent<TileRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const ctx = self as unknown as WorkerScope;

ctx.onmessage = async (e: MessageEvent<TileRequest>) => {
  const { id, tile, grid, liveAreaColours } = e.data;
  const grade = e.data.grade ?? NEUTRAL_GRADE;
  const areaStyles = e.data.areaStyles;
  const useCache = isNeutralGrade(grade) && (!areaStyles || isDefaultAreaStyles(areaStyles));
  try {
    // Q40: when OSM is cached for this tile, build with the aerodromes on their pads;
    // the '/o' suffix keeps pre-OSM and flattened meshes in separate cache slots
    const [osmRaw, coarsePads] = await Promise.all([
      tile.z >= 12 ? getOsmRaw(osmRawKey(tile)).catch(() => undefined) : undefined,
      coarsePadInputs(tile),
    ]);
    // meshes flattened by our own tiles' aerodromes (M6) are kept apart from Overpass-flattened ones;
    // and a mesh is of the raw OSM that built it (its download time): once that has expired and was
    // fetched anew the OSM mesh is built from the new one, on a surface this mesh must share face for
    // face (a cached mesh of the old one left holes and overlaps along the roads and the water)
    const key = terrainMeshKey(tile, osmRaw) + (coarsePads?.cacheSuffix ?? '') + (liveAreaColours && osmRaw ? LIVE_AREA_COLOUR_CACHE_SUFFIX : '');
    const cached = useCache ? await getCachedMesh(key) : undefined;
    if (cached) {
      const { vertices, ramps, index, morph, cropRows, cropEdges, vegetation, grassCount, nearCount, farCount, lodFirst, lodCount, shadowCount } = cached;
      const res: MeshResponse = { type: 'mesh', id, vertices, ramps, index, morph, cropRows, cropEdges, vegetation, grassCount, nearCount, farCount, lodFirst, lodCount, shadowCount };
      ctx.postMessage(res, [vertices, ramps, ...(index ? [index] : []), ...(morph ? [morph] : []), ...(cropRows ? [cropRows] : []), ...(cropEdges ? [cropEdges] : []), ...(vegetation ? [vegetation] : [])]);
      return;
    }
    const inputs = await loadTerrainInputs(tile, grid, osmRaw, coarsePads);
    const mesh = buildTerrainMesh({ ...inputs, areaStyles, liveAreaColours });
    const buffers = terrainMeshBuffers(mesh, inputs.cover !== undefined);
    // a cache that cannot take it (the quota) fails no tile: it is built again next time
    if (useCache) await putCachedMesh({ key, ts: Date.now(), ...buffers }).catch((err) => console.warn(`[terrain] ${key} not cached: ${err}`));
    const res: MeshResponse = { type: 'mesh', id, ...buffers };
    const { vertices, ramps, index, morph, cropRows, cropEdges, vegetation } = buffers;
    ctx.postMessage(res, [vertices, ramps, index, ...(morph ? [morph] : []), ...(cropRows ? [cropRows] : []), ...(cropEdges ? [cropEdges] : []), ...(vegetation ? [vegetation] : [])]);
  } catch (err) {
    const res: ErrorResponse = {
      type: 'error',
      id,
      retryable: err instanceof RetryableError,
      message: err instanceof Error ? err.message : String(err),
    };
    ctx.postMessage(res);
  }
};
