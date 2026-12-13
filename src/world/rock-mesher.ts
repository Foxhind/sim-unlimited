import earcut from 'earcut';
import { colourOf } from '../engine/palette';
import { buildingAnchor } from './clip';
import { SolidMesh } from './crane-mesher';
import { enuToLatLon, gridLatLon, latLonToEnu, tileBounds, tileCenter, tileLattice, type Tile, type Vec3 } from './geodesy';
import { parseLength } from './osm-length';
import type { LonLat, OsmArea, OsmPoint } from './osm-types';
import { demHeights, type HeightSampler } from './terrain-source';
import type { TerrainTin } from './terrain-tin';
import { emitRockMassif } from './rock-massif';

export const isRock = (tags: Record<string, string>): boolean => tags.natural === 'rock' || tags.natural === 'stone';

const PHASES = [0, 0.35, 0.72, 1];
const ROCK_RAMPS = [[147, 138, 125], [165, 155, 141], [180, 168, 151], [155, 147, 135], [190, 181, 163]]
  .map(([r, g, b]) => colourOf([r, g, b]));
const TOP = ROCK_RAMPS[2];

function openRing(ring: LonLat[]): LonLat[] {
  return ring.filter(([x, y], i) => {
    const last = ring[(i + ring.length - 1) % ring.length];
    return x !== last[0] || y !== last[1];
  });
}

function inside([x, y]: LonLat, rings: LonLat[][]): boolean {
  let hit = false;
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) hit = !hit;
  }
  return hit;
}

function widthOf(tags: Record<string, string>, key: string): number | undefined {
  const value = parseLength(tags[key]);
  return value !== undefined && value > 0 ? value : undefined;
}

export async function buildRocks(tile: Tile, areas: ReadonlyArray<OsmArea>, points: ReadonlyArray<OsmPoint>,
  ground: HeightSampler, tin?: TerrainTin) {
  const b = tileBounds(tile);
  const center = tileCenter(tile);
  const owns = ([lon, lat]: LonLat) => lon >= b.west && lon < b.east && lat > b.south && lat <= b.north;
  const m = new SolidMesh();
  const areasOfRock = areas.filter((a) => isRock(a.tags) && a.rings[0]?.length >= 3);
  const rocks = areasOfRock.filter((a) => owns(a.rings[0][0]) && widthOf(a.tags, 'height') !== undefined);
  const groundVertices = rocks.length && tin ? Array.from(tin.vh, (h, i) => {
    const { lon, lat } = gridLatLon(tile, tin.vx[i], tin.vy[i], tin.grid);
    return { at: [lon, lat] as LonLat, height: Math.max(0, h) };
  }) : [];
  const models = rocks.map((a) => {
    const rings = a.rings.map(openRing).filter((r) => r.length >= 3);
    const height = widthOf(a.tags, 'height')!;
    const at = buildingAnchor(rings[0] ?? a.rings[0]);
    return { rings, height, at };
  }).filter((r) => r.rings.length);
  for (const p of points) {
    if (!isRock(p.tags) || !owns(p.at) || areasOfRock.some((a) => inside(p.at, a.rings))) continue;
    const h = widthOf(p.tags, 'height'), diameter = widthOf(p.tags, 'diameter');
    const w = widthOf(p.tags, 'width') ?? diameter ?? (h !== undefined ? h * 0.85 : undefined);
    const l = widthOf(p.tags, 'length') ?? w;
    if (w === undefined || l === undefined) continue;
    const lonScale = 111320 * Math.cos(p.at[1] * Math.PI / 180);
    const ring: LonLat[] = Array.from({ length: 7 }, (_, i) => {
      const theta = i * 2 * Math.PI / 7;
      return [p.at[0] + Math.cos(theta) * l / 2 / lonScale, p.at[1] + Math.sin(theta) * w / 2 / 111320];
    });
    models.push({ rings: [ring], height: h ?? Math.min(w, l) * 0.65, at: p.at });
  }

  const toXZ = ([lon, lat]: LonLat): LonLat => {
    const [e, n] = latLonToEnu(center, lat, lon, 0);
    return [e, -n];
  };
  const sampled = models.map(({ rings, height }) => {
    // Sample long perimeter edges for the footing and the break between the talus and the ground.
    const step = Math.max(2, Math.min(9, height / 12));
    return rings.map((ring) => ring.flatMap((a, i) => {
      const d = ring[(i + 1) % ring.length];
      const p = toXZ(a), q = toXZ(d);
      const n = Math.min(256, Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / step)));
      return Array.from({ length: n }, (_, k): LonLat => [a[0] + (d[0] - a[0]) * k / n, a[1] + (d[1] - a[1]) * k / n]);
    }));
  });
  const grid = tin?.grid ?? 64;
  const toGrid = tileLattice(tile, grid);
  const beyond = sampled.map((rings) => {
    const coords = rings.flat().map(toGrid);
    const [x0, y0, x1, y1] = coords.reduce(([a, b, c, d], [x, y]) =>
      [Math.min(a, x), Math.min(b, y), Math.max(c, x), Math.max(d, y)], [Infinity, Infinity, -Infinity, -Infinity]);
    if (x0 >= 0 && x1 <= grid && y0 >= 0 && y1 <= grid) return [];
    const step = Math.max(1, Math.ceil(Math.sqrt((x1 - x0) * (y1 - y0) / 2048)));
    const result: LonLat[] = [];
    for (let y = Math.ceil(y0); y <= y1; y += step) for (let x = Math.ceil(x0); x <= x1; x += step) {
      if (x >= 0 && x <= grid && y >= 0 && y <= grid) continue;
      const { lon, lat } = gridLatLon(tile, x, y, grid);
      const p: LonLat = [lon, lat];
      if (inside(p, rings)) result.push(p);
    }
    return result;
  });
  const outside = [...sampled.flat(2).filter((p) => !owns(p)), ...beyond.flat()];
  const external = new Map<LonLat, number>();
  if (outside.length) {
    const heights = await demHeights(outside, tile.z);
    outside.forEach((p, i) => { if (Number.isFinite(heights[i])) external.set(p, heights[i]); });
  }
  models.forEach(({ height, at }, model) => {
    const rings = sampled[model];
    const boundary = rings.flat();
    const west = boundary.reduce((v, p) => Math.min(v, p[0]), Infinity), east = boundary.reduce((v, p) => Math.max(v, p[0]), -Infinity);
    const south = boundary.reduce((v, p) => Math.min(v, p[1]), Infinity), north = boundary.reduce((v, p) => Math.max(v, p[1]), -Infinity);
    let base = Infinity;
    for (const p of boundary) base = Math.min(base, external.get(p) ?? ground(p[0], p[1]));
    for (const p of beyond[model]) base = Math.min(base, external.get(p) ?? Infinity);
    for (const { at: p, height: y } of groundVertices) {
      if (p[0] >= west && p[0] <= east && p[1] >= south && p[1] <= north && y < base && inside(p, rings)) base = y;
    }
    if (!Number.isFinite(base)) return;
    const seed = Math.round((at[0] + at[1]) * 1e5);
    const footprint = rings.map((ring) => ring.map(toXZ));
    if (height >= 25 && emitRockMassif(m, footprint, base, height, seed, (x, z) => {
      const { lon, lat } = enuToLatLon(center, x, -z, 0);
      return owns([lon, lat]) ? ground(lon, lat) : base;
    })) return;

    const top: Vec3[] = [], holes: number[] = [];
    for (let ri = 0; ri < footprint.length; ri++) {
      if (ri) holes.push(top.length);
      const ring = footprint[ri];
      const avg: LonLat = [ring.reduce((v, p) => v + p[0], 0) / ring.length, ring.reduce((v, p) => v + p[1], 0) / ring.length];
      const rim = ring.map(([x, z], i) => {
        const flank = (Math.sin(i * 2.4 + seed) + 1) / 2;
        const summit = (Math.sin(i * 1.55 + seed + ri) + 1) / 2;
        return PHASES.map((level, k): Vec3 => {
          const taper = [0, 0, 0.12, 0.3][k];
          const inset = taper * (0.5 + flank);
          return [x + (avg[0] - x) * inset, base + height * level * (k ? 0.74 + 0.26 * summit : 1), z + (avg[1] - z) * inset];
        });
      });
      // The highest crown vertex reaches the height in OSM.
      if (!ri) rim.reduce((best, r) => r[3][1] > best[3][1] ? r : best)[3][1] = base + height;
      top.push(...rim.map((r) => r[3]));
      const signed = ring.reduce((a, p, i) => {
        const q = ring[(i + 1) % ring.length];
        return a + p[0] * q[1] - q[0] * p[1];
      }, 0);
      const direction = (signed >= 0 ? 1 : -1) * (ri ? -1 : 1);
      for (let i = 0; i < rim.length; i++) {
        const j = (i + 1) % rim.length;
        const p = rim[i], q = rim[j];
        const out: Vec3 = [direction * (q[0][2] - p[0][2]), 0, direction * (p[0][0] - q[0][0])];
        const ramp = ROCK_RAMPS[(i + (i >> 1) + ri) % ROCK_RAMPS.length];
        for (let k = 1; k < PHASES.length; k++) {
          m.face([p[k - 1], q[k - 1], p[k]], out, ramp);
          m.face([q[k - 1], q[k], p[k]], out, ramp);
        }
      }
    }
    const triangles = earcut(top.flatMap(([x, , z]) => [x, z]), holes, 2);
    for (let i = 0; i < triangles.length; i += 3) {
      m.face(triangles.slice(i, i + 3).map((v) => top[v]), [0, 1, 0], TOP);
    }
  });
  return { vertices: new Float32Array(m.verts), ramps: new Uint32Array(m.ramps) };
}
