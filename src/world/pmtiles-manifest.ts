import type { TileBounds } from './geodesy';

export const COVERAGE_ZOOM = 14;
const Z14_TILE_COUNT = 4 ** COVERAGE_ZOOM;
export const Z14_FIRST_TILE_ID = (Z14_TILE_COUNT - 1) / 3;
export const Z14_END_TILE_ID = Z14_FIRST_TILE_ID + Z14_TILE_COUNT;

/** Optional defaults for generated road features in one archive. */
export interface RoadRules {
  pedestrianPhase?: 'exclusive' | 'parallel';
  markingColor?: 'white' | 'yellow';
  zebraColor?: 'white' | 'yellow' | 'white-yellow';
  minorRoadSign?: 'giveWay' | 'stop';
  priorityRoadSigns?: boolean;
}

export function validateRoadRules(rules: RoadRules | undefined, url: string): void {
  if (rules === undefined) return;
  if (!rules || typeof rules !== 'object' || Array.isArray(rules) ||
      (rules.pedestrianPhase !== undefined && !['exclusive', 'parallel'].includes(rules.pedestrianPhase)) ||
      (rules.markingColor !== undefined && !['white', 'yellow'].includes(rules.markingColor)) ||
      (rules.zebraColor !== undefined && !['white', 'yellow', 'white-yellow'].includes(rules.zebraColor)) ||
      (rules.minorRoadSign !== undefined && !['giveWay', 'stop'].includes(rules.minorRoadSign)) ||
      (rules.priorityRoadSigns !== undefined && typeof rules.priorityRoadSigns !== 'boolean')) {
    throw new Error(`pmtiles: invalid roadRules for ${url}`);
  }
}

export interface PmtilesManifestArchive {
  url: string;
  bounds: TileBounds;
  roadRules?: RoadRules;
  /** Pairs of gap from the previous run's end and run length, starting at the first z14 ID. */
  z14: number[];
}

export interface PmtilesManifest {
  version: 1;
  build: string;
  archives: PmtilesManifestArchive[];
}

/** Expand the gaps into absolute [start, end) pairs for binary search. */
export function decodeZ14Coverage(pairs: number[]): number[] {
  if (!Array.isArray(pairs) || pairs.length % 2) throw new Error('pmtiles: invalid z14 coverage');
  const runs: number[] = [];
  let end = Z14_FIRST_TILE_ID;
  for (let i = 0; i < pairs.length; i += 2) {
    const gap = pairs[i], length = pairs[i + 1];
    const start = end + gap;
    end = start + length;
    if (!Number.isSafeInteger(gap) || gap < 0 || !Number.isSafeInteger(length) || length <= 0 || end > Z14_END_TILE_ID) {
      throw new Error('pmtiles: invalid z14 coverage run');
    }
    runs.push(start, end);
  }
  return runs;
}

export function coversZ14(runs: number[], tileId: number): boolean {
  let low = 0, high = runs.length / 2;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (runs[2 * mid + 1] <= tileId) low = mid + 1;
    else high = mid;
  }
  return low < runs.length / 2 && runs[2 * low] <= tileId;
}
