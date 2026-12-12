import { liftKind } from './aerialway-mesher';
import { type Tile } from './geodesy';
import type { MvtFeature, MvtLayer } from './mvt';
import type { LonLat, OsmPoint } from './osm-types';

/** MVT buffer used by SimProfile.java for lines, as a fraction of a tile. */
export const LINE_BUFFER = 32 / 256;
/** Maximum tiles inspected per clipped lift so malformed paths cannot stall a worker. */
export const MAX_LIFT_TILES = 32;

export type GlobalPt = { gx: number; gy: number; clipped: boolean };

export interface RestoredAerialways {
  lines: Map<number, LonLat[][]>;
  points: OsmPoint[];
}

const r7 = (v: number) => Math.round(v * 1e7) / 1e7;

/** Convert global MVT pixel coordinates (z, extent) to rounded [lon, lat], matching mvtLonLat. */
export function globalMvtLonLat(z: number, extent: number): (p: readonly [number, number]) => LonLat {
  const n = 2 ** z;
  return ([gx, gy]) => [
    r7(((gx / extent) / n) * 360 - 180),
    r7((Math.atan(Math.sinh(Math.PI * (1 - (2 * (gy / extent)) / n))) * 180) / Math.PI),
  ];
}

const strTags = (props: Record<string, string | number | boolean>): Record<string, string> =>
  Object.fromEntries(Object.entries(props).map(([k, v]) => [k, String(v)]));

const ptKey = (gx: number, gy: number) => `${gx},${gy}`;

const isClippedPt = ([px, py]: readonly [number, number], extent: number): boolean => {
  const lo = -extent * LINE_BUFFER;
  const hi = extent - lo;
  return px <= lo || px >= hi || py <= lo || py >= hi;
};

const pieceLen = (p: ReadonlyArray<GlobalPt>): number => {
  let len = 0;
  for (let i = 1; i < p.length; i++) len += Math.hypot(p[i].gx - p[i - 1].gx, p[i].gy - p[i - 1].gy);
  return len;
};

const coreSlice = (p: ReadonlyArray<GlobalPt>): GlobalPt[] => {
  let start = 0;
  let end = p.length;
  if (start < end && p[start].clipped) start++;
  if (end > start && p[end - 1].clipped) end--;
  return p.slice(start, end);
};

const samePt = (a: GlobalPt, b: GlobalPt): boolean => a.gx === b.gx && a.gy === b.gy;

const pointOnForwardSegment = (c: GlobalPt, a: GlobalPt, b: GlobalPt): { perp: number; t: number; len: number } => {
  const dx = b.gx - a.gx;
  const dy = b.gy - a.gy;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) return { perp: Infinity, t: NaN, len: 0 };
  const t = ((c.gx - a.gx) * dx + (c.gy - a.gy) * dy) / (len * len);
  const perp = Math.abs(dx * (c.gy - a.gy) - dy * (c.gx - a.gx)) / len;
  return { perp, t, len };
};

function findCoreSubsequence(aCore: ReadonlyArray<GlobalPt>, bCore: ReadonlyArray<GlobalPt>): number {
  const limit = aCore.length - bCore.length;
  for (let idx = 0; idx <= limit; idx++) {
    let match = true;
    for (let k = 0; k < bCore.length; k++) {
      if (!samePt(aCore[idx + k], bCore[k])) {
        match = false;
        break;
      }
    }
    if (match) return idx;
  }
  return -1;
}

function trySubsume(a: GlobalPt[], b: GlobalPt[]): GlobalPt[] | undefined {
  const aCore = coreSlice(a);
  const bCore = coreSlice(b);
  if (bCore.length > 0 && aCore.length >= bCore.length) {
    const idx = findCoreSubsequence(aCore, bCore);
    if (idx < 0) return undefined;
    const out = a.map((p) => ({ ...p }));
    if (idx === 0 && out[0].clipped) {
      if (b[0].clipped) {
        const ra = Math.hypot(aCore[0].gx - out[0].gx, aCore[0].gy - out[0].gy);
        const rb = Math.hypot(bCore[0].gx - b[0].gx, bCore[0].gy - b[0].gy);
        if (ra < rb) return undefined;
      } else {
        out.shift();
      }
    }
    const lastCore = aCore[aCore.length - 1];
    if (idx + bCore.length === aCore.length && out[out.length - 1].clipped) {
      if (b[b.length - 1].clipped) {
        const ra = Math.hypot(lastCore.gx - out[out.length - 1].gx, lastCore.gy - out[out.length - 1].gy);
        const rb = Math.hypot(bCore[bCore.length - 1].gx - b[b.length - 1].gx, bCore[bCore.length - 1].gy - b[b.length - 1].gy);
        if (ra < rb) return undefined;
      } else {
        out.pop();
      }
    }
    return out;
  }
  if (bCore.length === 0 && b.length === 2 && a.length >= 2) {
    const [c0, c1] = b;
    for (let s = 0; s + 1 < a.length; s++) {
      const p0 = pointOnForwardSegment(c0, a[s], a[s + 1]);
      const p1 = pointOnForwardSegment(c1, a[s], a[s + 1]);
      if (p0.len <= 1e-6) continue;
      const slack = 2.5 / p0.len;
      if (p0.perp <= 2.5 && p1.perp <= 2.5 && p0.t >= -slack && p1.t <= 1 + slack && p0.t <= p1.t) {
        return a;
      }
    }
  }
  return undefined;
}

function tryMergeSharedCore(a: ReadonlyArray<GlobalPt>, b: ReadonlyArray<GlobalPt>): GlobalPt[] | undefined {
  if (!a[a.length - 1].clipped || !b[0].clipped) return undefined;
  const aTrim = a.slice(0, -1);
  const bTrim = b.slice(1);
  const maxK = Math.min(aTrim.length, bTrim.length);
  for (let k = maxK; k >= 1; k--) {
    let ok = true;
    for (let t = 0; t < k; t++) {
      const pa = aTrim[aTrim.length - k + t];
      const pb = bTrim[t];
      if (pa.clipped || pb.clipped || !samePt(pa, pb)) {
        ok = false;
        break;
      }
    }
    if (ok) return [...aTrim, ...bTrim.slice(k)];
  }
  return undefined;
}

function tryMergeCollinearClip(a: ReadonlyArray<GlobalPt>, b: ReadonlyArray<GlobalPt>): GlobalPt[] | undefined {
  if (a.length < 2 || b.length < 2 || !a[a.length - 1].clipped || !b[0].clipped) return undefined;
  const a0 = a[a.length - 2];
  const a1 = a[a.length - 1];
  const b0 = b[0];
  const b1 = b[1];
  const dax = a1.gx - a0.gx;
  const day = a1.gy - a0.gy;
  const dbx = b1.gx - b0.gx;
  const dby = b1.gy - b0.gy;
  const la = Math.hypot(dax, day);
  const lb = Math.hypot(dbx, dby);
  if (la <= 1e-6 || lb <= 1e-6) return undefined;
  const dot = (dax * dbx + day * dby) / (la * lb);
  if (dot <= 0.995) return undefined;
  const onA = pointOnForwardSegment(b0, a0, a1);
  const onB = pointOnForwardSegment(a1, b0, b1);
  if (onA.perp > 2.5 || onB.perp > 2.5) return undefined;
  if (onA.t < -2.5 / la || onA.t > 1 + 2.5 / la) return undefined;
  if (onB.t < -2.5 / lb || onB.t > 1 + 2.5 / lb) return undefined;
  const projB1 = ((b1.gx - a0.gx) * dax + (b1.gy - a0.gy) * day) / la;
  if (projB1 < la - 2.5) return undefined;
  return [...a.slice(0, -1), ...b.slice(1)];
}

/** Reconstruct whole lift polylines from clipped per-tile MVT line pieces. */
export function stitchLiftParts(rawPieces: ReadonlyArray<ReadonlyArray<GlobalPt>>): GlobalPt[][] {
  const realCoords = new Set<string>();
  for (const piece of rawPieces) {
    for (const p of piece) if (!p.clipped) realCoords.add(ptKey(p.gx, p.gy));
  }
  const seenSig = new Set<string>();
  const pieces: GlobalPt[][] = [];
  for (const raw of rawPieces) {
    const cleaned: GlobalPt[] = [];
    for (const pt of raw) {
      const normalized: GlobalPt = {
        gx: pt.gx,
        gy: pt.gy,
        clipped: realCoords.has(ptKey(pt.gx, pt.gy)) ? false : pt.clipped,
      };
      const prev = cleaned[cleaned.length - 1];
      if (!prev || !samePt(prev, normalized)) cleaned.push(normalized);
      else if (!normalized.clipped) prev.clipped = false;
    }
    if (cleaned.length < 2) continue;
    const sig = cleaned.map((p) => `${p.gx},${p.gy}:${p.clipped ? 1 : 0}`).join(';');
    if (seenSig.has(sig)) continue;
    seenSig.add(sig);
    pieces.push(cleaned);
  }
  const pieceSig = (p: ReadonlyArray<GlobalPt>) => p.map((pt) => `${pt.gx},${pt.gy}`).join(';');
  const unclippedCount = (p: ReadonlyArray<GlobalPt>) => p.reduce((n, pt) => n + (pt.clipped ? 0 : 1), 0);
  pieces.sort(
    (a, b) =>
      unclippedCount(b) - unclippedCount(a) ||
      pieceLen(b) - pieceLen(a) ||
      pieceSig(a).localeCompare(pieceSig(b)),
  );

  let changed = true;
  while (changed) {
    changed = false;
    // 1. Subsumption pass
    for (let i = 0; i < pieces.length && !changed; i++) {
      for (let j = 0; j < pieces.length; j++) {
        if (i === j) continue;
        const subsumed = trySubsume(pieces[i], pieces[j]);
        if (subsumed) {
          pieces[i] = subsumed;
          pieces.splice(j, 1);
          changed = true;
          break;
        }
      }
    }
    if (changed) continue;

    // 2. Shared unclipped vertex overlap
    for (let i = 0; i < pieces.length && !changed; i++) {
      for (let j = 0; j < pieces.length; j++) {
        if (i === j) continue;
        const merged = tryMergeSharedCore(pieces[i], pieces[j]);
        if (merged) {
          pieces[i] = merged;
          pieces.splice(j, 1);
          changed = true;
          break;
        }
      }
    }
    if (changed) continue;

    // 3. Collinear clipped segment overlap across an intermediate tile
    for (let i = 0; i < pieces.length && !changed; i++) {
      for (let j = 0; j < pieces.length; j++) {
        if (i === j) continue;
        const merged = tryMergeCollinearClip(pieces[i], pieces[j]);
        if (merged) {
          pieces[i] = merged;
          pieces.splice(j, 1);
          changed = true;
          break;
        }
      }
    }
  }
  return pieces;
}

function clippedNeighbours(tile: Tile, pt: readonly [number, number], extent: number): Tile[] {
  const [px, py] = pt;
  const lo = -extent * LINE_BUFFER;
  const hi = extent - lo;
  if (px > lo && px < hi && py > lo && py < hi) return [];
  const size = 2 ** tile.z;
  const dxSide = px <= lo ? -1 : px >= hi ? 1 : 0;
  const dySide = py <= lo ? -1 : py >= hi ? 1 : 0;
  const dxOwner = px < 0 ? -1 : px >= extent ? 1 : 0;
  const dyOwner = py < 0 ? -1 : py >= extent ? 1 : 0;
  const out: Tile[] = [];
  const seen = new Set<string>();
  const push = (dx: number, dy: number) => {
    const x = tile.x + dx;
    const y = tile.y + dy;
    if ((dx === 0 && dy === 0) || x < 0 || x >= size || y < 0 || y >= size) return;
    const k = `${x}/${y}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ z: tile.z, x, y });
  };
  if (dxOwner || dyOwner) push(dxOwner, dyOwner);
  if (dxSide) push(dxSide, 0);
  if (dySide) push(0, dySide);
  return out;
}

/**
 * Recover whole aerialway lines clipped by the MVT buffer in existing PMTiles archives, together
 * with any mapped pylon/station nodes belonging to off-tile portions of those lines.
 */
export async function restoreAerialways(
  layers: ReadonlyArray<MvtLayer>,
  tile: Tile,
  read: (tile: Tile) => Promise<MvtLayer[]>,
): Promise<RestoredAerialways> {
  const linesLayer = layers.find((l) => l.name === 'lines');
  if (!linesLayer) return { lines: new Map(), points: [] };

  const clippedIds = new Set<number>();
  for (const f of linesLayer.features) {
    if (f.type !== 2 || f.id === undefined || f.id === 0 || !liftKind(strTags(f.props))) continue;
    for (const part of f.parts) {
      if (part.some((p) => isClippedPt(p, linesLayer.extent))) {
        clippedIds.add(f.id);
        break;
      }
    }
  }
  if (!clippedIds.size) return { lines: new Map(), points: [] };

  const tileCache = new Map<string, Promise<MvtLayer[]>>([
    [`${tile.x}/${tile.y}`, Promise.resolve([...layers])],
  ]);
  const readCached = (t: Tile): Promise<MvtLayer[]> => {
    const key = `${t.x}/${t.y}`;
    let pending = tileCache.get(key);
    if (!pending) tileCache.set(key, (pending = read(t)));
    return pending;
  };

  const localPointKeys = new Set<string>();
  const localPointsLayer = layers.find((l) => l.name === 'points');
  if (localPointsLayer) {
    for (const f of localPointsLayer.features) {
      if (f.type !== 1) continue;
      const aw = f.props.aerialway;
      if (aw !== 'pylon' && aw !== 'station') continue;
      for (const part of f.parts) {
        for (const [px, py] of part) {
          localPointKeys.add(ptKey(tile.x * localPointsLayer.extent + px, tile.y * localPointsLayer.extent + py));
        }
      }
    }
  }

  const lines = new Map<number, LonLat[][]>();
  const extraPointsByKey = new Map<string, OsmPoint>();
  const fallbackExtent = linesLayer.extent;

  for (const id of clippedIds) {
    const queue: Tile[] = [tile];
    const seen = new Set<string>([`${tile.x}/${tile.y}`]);
    const rawPieces: GlobalPt[][] = [];
    const candidatePoints = new Map<string, { gx: number; gy: number; extent: number; tags: Record<string, string> }>();
    let liftExtent = fallbackExtent;

    for (let qi = 0; qi < queue.length; qi++) {
      const cur = queue[qi];
      const curLayers = await readCached(cur);
      const curLines = curLayers.find((l) => l.name === 'lines');
      if (curLines) {
        liftExtent = curLines.extent;
        for (const f of curLines.features as ReadonlyArray<MvtFeature>) {
          if (f.type !== 2 || f.id !== id) continue;
          for (const part of f.parts) {
            if (part.length < 2) continue;
            rawPieces.push(
              part.map(([px, py]) => ({
                gx: cur.x * curLines.extent + px,
                gy: cur.y * curLines.extent + py,
                clipped: isClippedPt([px, py], curLines.extent),
              })),
            );
            for (const p of part) {
              if (!isClippedPt(p, curLines.extent)) continue;
              for (const next of clippedNeighbours(cur, p, curLines.extent)) {
                if (seen.size >= MAX_LIFT_TILES) break;
                const key = `${next.x}/${next.y}`;
                if (seen.has(key)) continue;
                seen.add(key);
                queue.push(next);
              }
            }
          }
        }
      }
      const curPoints = curLayers.find((l) => l.name === 'points');
      if (curPoints) {
        for (const f of curPoints.features) {
          if (f.type !== 1) continue;
          const aw = f.props.aerialway;
          if (aw !== 'pylon' && aw !== 'station') continue;
          const tags = strTags(f.props);
          for (const part of f.parts) {
            for (const [px, py] of part) {
              const gx = cur.x * curPoints.extent + px;
              const gy = cur.y * curPoints.extent + py;
              const key = ptKey(gx, gy);
              if (!localPointKeys.has(key) && !candidatePoints.has(key)) {
                candidatePoints.set(key, { gx, gy, extent: curPoints.extent, tags });
              }
            }
          }
        }
      }
    }

    const stitched = stitchLiftParts(rawPieces);
    const project = globalMvtLonLat(tile.z, liftExtent);
    const vertexKeys = new Set<string>();
    const lonLatParts = stitched.map((part) =>
      part.map((pt) => {
        vertexKeys.add(ptKey(pt.gx, pt.gy));
        return project([pt.gx, pt.gy]);
      }),
    );
    lines.set(id, lonLatParts);

    for (const [key, pt] of candidatePoints) {
      if (!vertexKeys.has(key) || extraPointsByKey.has(key)) continue;
      const toLL = globalMvtLonLat(tile.z, pt.extent);
      extraPointsByKey.set(key, { at: toLL([pt.gx, pt.gy]), tags: pt.tags });
    }
  }

  return { lines, points: [...extraPointsByKey.values()] };
}
