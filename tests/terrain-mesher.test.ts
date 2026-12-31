import { describe, expect, it } from 'vitest';
import { colourOf, LUT_SIZE, RAMP, rampGlowLevel, rampIndex, snowy, withGlow } from '../src/engine/palette';
import { VEGETATION } from '../src/engine/grass';
import { DEFAULT_AREA_STYLES, filterColour, halfFilter } from '../src/world/area-styles';
import { buildGroundCover, coverRamp } from '../src/world/ground-cover';
import { buildOsmMesh, LIT_PITCH_LINE_INDEX, PITCH_LINE_INDEX } from '../src/world/osm-mesher';
import { buildTerrainTin } from '../src/world/terrain-tin';
import { classifyArea, classifyLine, PITCH_GLOW } from '../src/world/way-styles';
import { LIT_ROAD_GLOW, SHOULDER_RAMP } from '../src/world/way-styles';
import { areaOf, data as osmData, GRID as GRID_TOWN, kindsInRange, lattice, M, park, pond, rail, road, square, TILE as TOWN_TILE, townFixture, townMesh, vertexOfFace } from './roads-helpers';
import { isSeaFace } from '../src/world/terrain-tin';
import { tileSizeMeters, type Tile } from '../src/world/geodesy';
import { buildTerrainMesh, latticeToWorld, terrainMeshBuffers } from '../src/world/terrain-mesher';
import { CROP_ROWS_KIND, CROP_ROWS_SIZE, writeCropRows } from '../src/world/crop-rows';
import { CROP_EDGE_GRID, CROP_SETBACK_M, CROP_SHARED_EDGE } from '../src/world/crop-edges';
import { buildSurfaceTin } from '../src/world/surface-tin';

const TILE: Tile = { z: 12, x: 2140, y: 1420 };
const GRID = 16;

function heights(fn: (i: number, j: number) => number): Float32Array {
  const side = GRID + 1;
  const h = new Float32Array(side * side);
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) h[j * side + i] = fn(i, j);
  return h;
}

function tris(m: { vertices: Float32Array; ramps: Uint32Array; vertexCount: number }) {
  const out: Array<{ pos: number[]; normal: number[]; ramp: number }> = [];
  for (let v = 0; v < m.vertexCount; v += 3) {
    const pos: number[] = [];
    const normal: number[] = [];
    for (let k = 0; k < 3; k++) {
      pos.push(m.vertices[(v + k) * 6], m.vertices[(v + k) * 6 + 1], m.vertices[(v + k) * 6 + 2]);
      normal.push(m.vertices[(v + k) * 6 + 3], m.vertices[(v + k) * 6 + 4], m.vertices[(v + k) * 6 + 5]);
    }
    out.push({ pos, normal, ramp: m.ramps[v] });
  }
  return out;
}

function area(t: { pos: number[] }): number {
  const [a, b, c] = [t.pos.slice(0, 3), t.pos.slice(3, 6), t.pos.slice(6, 9)];
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cr = [
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0],
  ];
  return Math.hypot(...cr) / 2;
}

function planArea1(t: { pos: number[] }): number {
  const [ax, , az, bx, , bz, cx, , cz] = t.pos;
  return Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
}

/** land faces have planar footprint; skirts are vertical (zero footprint) */
function split(ts: ReturnType<typeof tris>) {
  const land = ts.filter((t) => planArea1(t) > 1e-3);
  const skirts = ts.filter((t) => planArea1(t) <= 1e-3);
  return { land, skirts };
}

describe('buildTerrainMesh (isoline belts)', () => {
  it('keeps the grass material classification in coarse tiles without blade geometry', () => {
    const lowland = buildTerrainMesh({ tile: TILE, grid: GRID, heights: heights(() => 100) });
    const alpine = buildTerrainMesh({ tile: TILE, grid: GRID, heights: heights(() => 3000) });
    expect(lowland.grassCorners).toHaveLength(0);
    expect(lowland.vegetation).toHaveLength(lowland.vertexCount);
    expect(lowland.vegetation?.every((plants) => plants === VEGETATION.grass)).toBe(true);
    expect(alpine.vegetation).toBeUndefined();
  });

  it('keeps crop rows aligned across tiles and leaves setbacks at parcels, ways, water and houses', () => {
    const outer: [number, number][] = [[70, 14], [72, 45], [10, 40], [12, 8]];
    const allotments = { ...park(outer, square(23, 25, 3)), tags: { landuse: 'allotments' } };
    const water = pond();
    const way = road({ highway: 'residential' }, [[43, 5], [43, 48]]);
    const stream = road({ waterway: 'stream' }, [[48, 17], [60, 17]]);
    const acrossBorder = { highway: 'service' };
    const halfRoad = (tags: Record<string, string>) => {
      const style = classifyLine(tags)!;
      return style.width / 2 + (style.shoulder ?? 0);
    };
    const outsideX = GRID_TOWN + (halfRoad(acrossBorder) + 6.5) * M;
    const outside = road(acrossBorder, [[outsideX, 32], [outsideX, 42]]);
    const house = { ...park(square(53, 25, 3), square(53, 25, 1)), tags: { building: 'house' } };
    const raised = { ...park(square(57, 35, 2)), tags: { 'building:part': 'yes', min_height: '3 m' } };
    const canopy = { ...park(square(59, 24, 1)), tags: { building: 'roof' } };
    const data = { ...osmData([way, stream, outside], [allotments, water]), buildings: [house, raised, canopy] };
    const tile = TOWN_TILE, grid = GRID_TOWN;
    const cover = buildGroundCover(tile, grid, data, undefined, false);
    const neighbour = buildGroundCover({ ...tile, x: tile.x + 1 }, grid, data, undefined, false);
    const shape = cover.shapes.findIndex((s) => s.source === allotments);
    const frame = cover.shapes[shape].cropRows!;
    const other = neighbour.shapes.find((s) => s.source === allotments)!.cropRows!;
    const seam: number[] = [], next: number[] = [], alongEdge: number[] = [];
    writeCropRows(seam, 0, frame, grid, 27);
    writeCropRows(next, 0, other, 0, 27);
    writeCropRows(alongEdge, 0, frame, ...outer[2]);
    expect(seam[0]).toBeCloseTo(next[0], 7);
    expect(seam[1]).toBeCloseTo(next[1], 7);
    expect(alongEdge[1]).toBeCloseTo(0, 7);
    expect(cover.shapes[cover.locate(32, 32)].kind).toBe('water');
    expect(cover.shapes[cover.locate(43, 33)].kind).toBe('carriageway');
    expect(cover.locate(23, 25)).toBe(-1);

    const h = lattice(() => 30);
    const surface = buildSurfaceTin(tile, grid, h, { cover });
    const mesh = buildTerrainMesh({ tile, grid, heights: h, cover, surface });
    const buffers = terrainMeshBuffers(mesh, true);
    const rows = new Float32Array(buffers.cropRows!);
    const indices = new Uint32Array(buffers.index);
    const kindAt = (i: number) => rows[indices[i] * CROP_ROWS_SIZE + 2];
    expect(Array.from(rows).includes(CROP_ROWS_KIND.allotments)).toBe(true);
    const edges = new Float32Array(buffers.cropEdges!);
    const world = latticeToWorld(tile, grid);
    const distanceInCell = (gx: number, gy: number) => {
      const [x, y] = world(gx, gy), half = edges[0];
      const cell = (p: number) => Math.min(CROP_EDGE_GRID - 1, Math.floor((p + half) * CROP_EDGE_GRID / (2 * half)));
      const header = 4 * (1 + cell(y) * CROP_EDGE_GRID + cell(x));
      let best = Infinity;
      for (let i = edges[header]; i < edges[header + 1]; i++) {
        const area = edges[4 * i + 1];
        if (area !== frame.area && area !== CROP_SHARED_EDGE) continue;
        const [ax, ay, bx, by] = edges.subarray(4 * edges[4 * i], 4 * edges[4 * i] + 4);
        const dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
        best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      }
      return best;
    };
    expect(distanceInCell(...outer[2])).toBeLessThan(0.02);
    expect(distanceInCell(23, 22)).toBeLessThan(0.02);
    expect(distanceInCell(43 + (halfRoad(way.tags) + 1) * M, 36)).toBeCloseTo(1, 1);
    expect(distanceInCell(32, 32 + 5.5 + M)).toBeCloseTo(1, 2);
    expect(distanceInCell(54, 17 + (halfRoad(stream.tags) + 1) * M)).toBeCloseTo(1, 1);
    expect(cover.shapes.some((s) => s.source === outside)).toBe(false);
    expect(distanceInCell(64, 36)).toBeCloseTo(6.5, 1);
    expect(distanceInCell(64, 27)).toBeGreaterThan(CROP_SETBACK_M.allotments);
    expect(distanceInCell(50 - M, 25)).toBeCloseTo(1, 2);
    expect(distanceInCell(52 + M, 25)).toBeCloseTo(1, 2);
    expect(distanceInCell(55, 35)).toBeGreaterThan(CROP_SETBACK_M.allotments);
    expect(distanceInCell(58, 24)).toBeGreaterThan(CROP_SETBACK_M.allotments);
    for (let i = mesh.nearCount!; i < mesh.lodFirst!; i++) expect(kindAt(i)).toBe(0);
    expect(Array.from(indices.subarray(mesh.lodFirst, mesh.lodFirst! + mesh.lodCount!), (i) => rows[i * CROP_ROWS_SIZE + 2]))
      .toContain(CROP_ROWS_KIND.allotments);

    // Exercise the drape used when the surface's triangulation budget drops the parcel edges.
    const trimmed = buildGroundCover(tile, grid, { ...data, areas: [water] }, undefined, false);
    const cropped = buildSurfaceTin(tile, grid, h, { cover: trimmed });
    const original = trimmed.shapes.map(({ source, kind }) => cover.shapes.findIndex((s) => s.source === source && s.kind === kind));
    const looseSurface = { ...cropped, cover: cropped.cover!.map((i) => i < 0 ? i : original[i]), looseShapes: [shape] };
    const drape = buildOsmMesh({ tile, detail: 'full', data, sampleHeight: () => 30, tin: looseSurface, cover });
    expect(drape.cropRows?.length).toBe(drape.vertexCount * CROP_ROWS_SIZE);
    expect(drape.cropRows?.some((value, i) => i % CROP_ROWS_SIZE === 2 && value === CROP_ROWS_KIND.allotments)).toBe(true);
    expect(drape.cropEdges).toEqual(edges);
  });
  it('flat tile collapses to two land triangles plus skirts, no NaN/degenerates', () => {
    const m = buildTerrainMesh({ tile: TILE, grid: GRID, heights: heights(() => 100), skirtDepth: 50 });
    const ts = tris(m);
    expect(split(ts).land).toHaveLength(2);
    expect(split(ts).skirts).toHaveLength(4 * 2);
    for (const t of ts) {
      for (const v of [...t.pos, ...t.normal]) expect(Number.isFinite(v)).toBe(true);
      expect(area(t)).toBeGreaterThan(0);
    }
    for (const t of split(ts).land) {
      expect(t.normal[1]).toBeCloseTo(1, 5);
      expect(t.ramp).toBe(snowy(RAMP.GRASS));
    }
    const minY = Math.min(...split(ts).skirts.flatMap((t) => [t.pos[1], t.pos[4], t.pos[7]]));
    expect(minY).toBe(50);
  });

  it('covers the whole tile footprint exactly once', () => {
    const size = tileSizeMeters(TILE);
    const h = heights((i, j) => 300 + 200 * Math.sin(i / 2.5) * Math.cos(j / 3));
    const { land } = split(tris(buildTerrainMesh({ tile: TILE, grid: GRID, heights: h, skirtDepth: 10 })));
    const total = land.reduce((s, t) => s + planArea1(t), 0);
    expect(total / (size * size)).toBeGreaterThan(0.995);
    expect(total / (size * size)).toBeLessThan(1.005);
  });

  it('is far lighter than the old dense grid on smooth terrain and honors the belt step', () => {
    const h = heights((i, j) => 500 + 12 * i + 6 * j); // gentle plane
    const m = buildTerrainMesh({ tile: TILE, grid: GRID, heights: h, step: 20 });
    expect(m.vertexCount / 3).toBeLessThan(GRID * GRID * 2);
  });

  it('is deterministic', () => {
    const h = heights((i, j) => 400 + 150 * Math.sin(i / 2) + 90 * Math.cos(j / 1.7));
    const a = buildTerrainMesh({ tile: TILE, grid: GRID, heights: h });
    const b = buildTerrainMesh({ tile: TILE, grid: GRID, heights: h });
    expect(Array.from(a.vertices)).toEqual(Array.from(b.vertices));
    expect(Array.from(a.ramps)).toEqual(Array.from(b.ramps));
  });

  it('floods h<=0 to a flat sea surface at 0 m (Q13), with no snow on it', () => {
    const m = buildTerrainMesh({ tile: TILE, grid: GRID, heights: heights(() => -50) });
    const { land } = split(tris(m));
    expect(land).toHaveLength(2);
    for (const t of land) {
      expect(t.ramp).toBe(RAMP.SEA);
      for (let k = 1; k < 9; k += 3) expect(t.pos[k]).toBe(0);
    }
  });

  it('places a coastline on the sea-level isoline and keeps both classes', () => {
    const m = buildTerrainMesh({ tile: TILE, grid: GRID, heights: heights((i) => (i < GRID / 2 ? -10 : 10)) });
    const ts = split(tris(m)).land;
    const rampSet = new Set(ts.map((t) => t.ramp));
    expect(rampSet.has(RAMP.SEA)).toBe(true);
    expect(rampSet.has(snowy(RAMP.GRASS))).toBe(true);
    for (const t of ts) for (let k = 1; k < 9; k += 3) expect(t.pos[k]).toBeGreaterThanOrEqual(0);
  });

  it('colors by height and slope', () => {
    const snow = buildTerrainMesh({ tile: TILE, grid: GRID, heights: heights(() => 3000) });
    expect(split(tris(snow)).land[0].ramp).toBe(snowy(RAMP.SNOW));
    const forest = buildTerrainMesh({ tile: TILE, grid: GRID, heights: heights(() => 800) });
    expect(split(tris(forest)).land[0].ramp).toBe(snowy(RAMP.FOREST));
    const cell = tileSizeMeters(TILE) / GRID;
    const steep = buildTerrainMesh({ tile: TILE, grid: GRID, heights: heights((i) => 500 + i * cell) });
    expect(split(tris(steep)).land[0].ramp).toBe(snowy(RAMP.ROCK));
  });

  it('skirts inherit the adjacent land face ramp and normal, and hang by skirtDepth', () => {
    const h = heights((i) => 500 + i * 30);
    const m = buildTerrainMesh({ tile: TILE, grid: GRID, heights: h, skirtDepth: 50, step: 20 });
    const { land, skirts } = split(tris(m));
    expect(skirts.length).toBeGreaterThanOrEqual(8);
    for (const sk of skirts) {
      expect(sk.normal[1]).toBeGreaterThan(0);
      const match = land.some((t) => t.ramp === sk.ramp && t.normal.every((v, k) => Math.abs(v - sk.normal[k]) < 1e-9));
      expect(match).toBe(true);
    }
  });

  it('skirt triangles end on a top-edge vertex (flat shading takes fog from it)', () => {
    const h = heights((i) => 500 + i * 30);
    const { skirts } = split(tris(buildTerrainMesh({ tile: TILE, grid: GRID, heights: h, skirtDepth: 50, step: 20 })));
    for (const sk of skirts) {
      const ys = [sk.pos[1], sk.pos[4], sk.pos[7]];
      expect(ys[2] - Math.min(...ys)).toBeGreaterThan(25); // not on the bottom edge (skirtDepth 50)
    }
  });

  it('caps default skirt depth at 2000 m on coarse tiles', () => {
    const coarse: Tile = { z: 8, x: 133, y: 88 };
    const m = buildTerrainMesh({ tile: coarse, grid: GRID, heights: heights(() => 100) });
    const { skirts } = split(tris(m));
    const minY = Math.min(...skirts.flatMap((t) => [t.pos[1], t.pos[4], t.pos[7]]));
    expect(minY).toBe(-1900);
  });

  it('rejects mismatched height grids', () => {
    expect(() => buildTerrainMesh({ tile: TILE, grid: GRID, heights: new Float32Array(10) })).toThrow();
  });
});

describe('buildTerrainMesh (faces by their cover)', () => {
  const relief = () => 100;
  const town = townMesh(townFixture(), relief);
  const faceWhere = (pick: (kind: string, tags: Record<string, string>) => boolean): number =>
    town.tin.tris.findIndex((_, f) => {
      const c = town.tin.cover![f];
      return c >= 0 && pick(town.cover.shapes[c].kind, town.cover.shapes[c].source.tags);
    });

  it('colours a park face by its filter and a shoulder face by the shoulder', () => {
    const m = buildTerrainMesh({ ...town.opts, areaStyles: DEFAULT_AREA_STYLES });
    const park = faceWhere((k, t) => k === 'area' && t.leisure === 'park');
    const shoulder = faceWhere((k) => k === 'shoulder');
    expect(park).toBeGreaterThanOrEqual(0);
    expect(shoulder).toBeGreaterThanOrEqual(0);
    const parkShape = town.cover.shapes[town.tin.cover![park]];
    expect(m.ramps[vertexOfFace(m, town.tin, park)]).toBe(coverRamp(parkShape, DEFAULT_AREA_STYLES, town.imagery));
    // the primary road is street-lit: its shoulder glows as its ribbon does
    expect(m.ramps[vertexOfFace(m, town.tin, shoulder)]).toBe(withGlow(SHOULDER_RAMP, LIT_ROAD_GLOW));
  });

  it('keeps at-grade rail surfaces in the ground range and puts the water last', () => {
    const m = buildTerrainMesh({ ...town.opts });
    expect(kindsInRange(m, town.tin, town.cover, 0, m.nearCount!)).not.toContain('carriageway');
    expect(kindsInRange(m, town.tin, town.cover, 0, m.nearCount!)).toContain('ballast');
    expect(kindsInRange(m, town.tin, town.cover, m.nearCount!, m.farCount!)).toEqual(new Set(['carriageway']));
    expect(kindsInRange(m, town.tin, town.cover, m.farCount!, m.vertexCount)).toEqual(new Set(['water']));
  });

  it('packs grass faces on parks and open ground while excluding roads, rail and water', () => {
    const m = buildTerrainMesh(town.opts);
    const corners = new Set(m.grassCorners);
    const park = faceWhere((kind, tags) => kind === 'area' && tags.leisure === 'park');
    expect(corners.has(vertexOfFace(m, town.tin, park))).toBe(true);
    for (const kind of ['carriageway', 'ballast', 'water']) {
      const face = faceWhere((candidate) => candidate === kind);
      const corner = vertexOfFace(m, town.tin, face);
      expect(corner).toBeGreaterThanOrEqual(0);
      expect(corners.has(corner)).toBe(false);
      expect(m.vegetation?.[corner]).toBe(VEGETATION.none);
    }
    const packed = terrainMeshBuffers(m, true);
    const index = new Uint32Array(packed.index);
    expect(packed.grassCount).toBe(corners.size * 3);
    expect(Array.from(index.subarray(m.vertexCount, m.vertexCount + packed.grassCount!))).toEqual(
      [...corners].flatMap((corner) => [index[corner], index[corner + 1], index[corner + 2]]),
    );
  });

  it('keeps grass on green ground in the transition belt of a residential zone', () => {
    const residential = areaOf({ landuse: 'residential' }, square(26, 32, 8));
    const street = road({ highway: 'primary', surface: 'asphalt' }, [[34.6, 18], [34.6, 46]]);
    const model = townMesh(osmData([street], [residential]), relief);
    const green = buildTerrainMesh({ ...model.opts, surface: model.tin, faceColor: () => colourOf([60, 66, 54]) });
    const dry = buildTerrainMesh({ ...model.opts, surface: model.tin, faceColor: () => colourOf([126, 114, 84]) });

    for (const kind of ['belt', 'zone', 'shoulder', 'carriageway']) {
      const face = model.tin.cover!.findIndex((i) => model.cover.shapes[i]?.kind === kind);
      expect(face).toBeGreaterThanOrEqual(0);
      const corner = vertexOfFace(green, model.tin, face);
      expect(corner).toBeGreaterThanOrEqual(0);
      expect(green.vegetation?.[corner]).toBe(kind === 'belt' ? VEGETATION.grass : VEGETATION.none);
      const dryCorner = vertexOfFace(dry, model.tin, face);
      expect(dry.grassCorners).not.toContain(dryCorner);
    }
  });

  it('grows grass on a wetland shore up to the mapped water', () => {
    const shore = areaOf({ natural: 'wetland' }, square(32, 32, 12));
    const water = pond();
    const paved = areaOf({ natural: 'wetland', surface: 'asphalt' }, square(51, 32, 4));
    const model = townMesh(osmData([], [shore, water, paved]), relief);
    const mesh = buildTerrainMesh({ ...model.opts, surface: model.tin });
    const grass = new Set(mesh.grassCorners);

    for (const [area, kind, planted] of [[shore, 'area', true], [water, 'water', false], [paved, 'area', false]] as const) {
      const face = model.tin.cover!.findIndex((i) => model.cover.shapes[i]?.source === area && model.cover.shapes[i].kind === kind);
      expect(face).toBeGreaterThanOrEqual(0);
      const corner = vertexOfFace(mesh, model.tin, face);
      expect(corner).toBeGreaterThanOrEqual(0);
      expect(grass.has(corner)).toBe(planted);
      expect(mesh.vegetation?.[corner]).toBe(planted ? VEGETATION.grass : VEGETATION.none);
    }
  });

  it('packs field and woodland materials into both vegetation representations', () => {
    const field = areaOf({ landuse: 'farmland' }, square(17, 22, 8));
    const wood = areaOf({ natural: 'wood' }, square(44, 22, 8));
    const model = townMesh(osmData([], [field, wood]), relief);
    const mesh = buildTerrainMesh(model.opts);
    const packed = terrainMeshBuffers(mesh, true);
    const indices = new Uint32Array(packed.index);
    const vegetation = new Uint8Array(packed.vegetation!);
    const grass = new Set(mesh.grassCorners);
    for (const [area, kind] of [[field, VEGETATION.crop], [wood, VEGETATION.woodland]] as const) {
      const face = model.tin.cover!.findIndex((cover) => model.cover.shapes[cover]?.source === area &&
        model.cover.shapes[cover].kind === 'area');
      const corner = vertexOfFace(mesh, model.tin, face);
      expect(corner).toBeGreaterThanOrEqual(0);
      expect(grass.has(corner)).toBe(true);
      expect([0, 1, 2].map((i) => vegetation[indices[corner + i]])).toEqual([kind, kind, kind]);
    }
  });

  it('keeps the underlying terrain and park ramps where metro and railway masks overlap', () => {
    const lines = [rail([[5, 32], [59, 32]]), rail([[32, 5], [32, 59]], { railway: 'subway' })];
    const park = areaOf({ leisure: 'park' }, [[32, 12], [54, 12], [54, 48], [32, 48]]);
    const tile = townMesh(osmData(lines, [park]), relief);
    const faceRamps = new Uint32Array(tile.tin.tris.length);
    buildTerrainMesh({ ...tile.opts, faceRamps });
    const seen = new Set<number>();
    tile.tin.cover!.forEach((si, f) => {
      if (si < 0 || !['ballast', 'railZone'].includes(tile.cover.shapes[si].kind)) return;
      const base = tile.tin.groundCover![f];
      const ramp = base < 0 ? snowy(colourOf(tile.imagery)) : coverRamp(tile.cover.shapes[base], DEFAULT_AREA_STYLES, tile.imagery);
      expect(faceRamps[f]).toBe(ramp);
      seen.add(ramp);
    });
    expect(seen).toContain(snowy(colourOf(tile.imagery)));
    const parkShape = tile.cover.shapes.find((shape) => shape.source === park && shape.kind === 'area')!;
    expect(seen).toContain(coverRamp(parkShape, DEFAULT_AREA_STYLES, tile.imagery));
  });

  it('keeps the morph rows with their vertices through the reordering', () => {
    const side = GRID_TOWN + 1;
    const coarse = { n: new Float32Array(side).fill(5), e: new Float32Array(side).fill(-3) };
    const m = buildTerrainMesh({ ...town.opts, borders: { ...town.opts.borders!, coarse } });
    expect(m.morph).toHaveLength(m.vertexCount * 2);
    // a point has one morph however many faces and skirts share it
    const seen = new Map<string, string>();
    let moving = 0;
    for (let v = 0; v < m.vertexCount; v++) {
      if (m.vertices[v * 6 + 1] < 0) continue; // a skirt's bottom
      const key = `${m.vertices[v * 6]},${m.vertices[v * 6 + 2]}`, row = `${m.morph![v * 2]},${m.morph![v * 2 + 1]}`;
      expect(seen.get(key) ?? row).toBe(row);
      seen.set(key, row);
      if (m.morph![v * 2 + 1] !== 0) moving++;
    }
    expect(moving).toBeGreaterThan(0);
  });

  it('is drawn whole without a cover', () => {
    const m = buildTerrainMesh({ tile: TILE, grid: GRID, heights: heights(() => 100), skirtDepth: 50 });
    expect(m.nearCount).toBe(m.vertexCount);
    expect(m.farCount).toBe(m.vertexCount);
  });
});

describe('coverRamp: the colours the ribbons and areas have today', () => {
  const imagery: [number, number, number] = [90, 140, 60];
  const flat = () => 100;
  const tin = buildTerrainTin(TOWN_TILE, GRID_TOWN, lattice(flat));
  const big = (cx: number, cy: number, tags: Record<string, string>) => areaOf(tags, [[cx - 12, cy - 8], [cx + 12, cy - 8], [cx + 12, cy + 8], [cx - 12, cy + 8]]);
  // a pitch's rectangle: 105 x 68 m is lit, 20 x 12 m is not
  const pitch = (w: number, h: number, tags: Record<string, string>) => areaOf({ leisure: 'pitch', ...tags }, [[30 - w * M / 2, 30 - h * M / 2], [30 + w * M / 2, 30 - h * M / 2], [30 + w * M / 2, 30 + h * M / 2], [30 - w * M / 2, 30 + h * M / 2]]);
  const cases: Array<[string, ReturnType<typeof osmData>, string[]]> = [
    ['lit road (residential)', osmData([road({ highway: 'residential' }, [[5, 30], [60, 30]])]), ['carriageway', 'shoulder']],
    ['unlit road (service)', osmData([road({ highway: 'service' }, [[5, 30], [60, 30]])]), ['carriageway', 'shoulder']],
    ['footway', osmData([road({ highway: 'footway' }, [[5, 30], [60, 30]])]), ['path']],
    ['railway: ballast and right-of-way', osmData([rail([[5, 30], [60, 30]])]), ['ballast', 'railZone']],
    ['runway line', osmData([road({ aeroway: 'runway' }, [[5, 30], [60, 30]])]), ['runway']],
    ['river line', osmData([road({ waterway: 'river' }, [[5, 30], [60, 30]])]), ['water']],
    ['taxiway area', osmData([], [big(30, 30, { aeroway: 'taxiway' })]), ['aeroArea']],
    ['car park', osmData([], [big(30, 30, { amenity: 'parking' })]), ['carPark']],
    ['lake', osmData([], [big(30, 30, { natural: 'water' })]), ['water']],
    ['park (filter)', osmData([], [big(30, 30, { leisure: 'park' })]), ['area', 'belt']],
    ['farmland (filter)', osmData([], [big(30, 30, { landuse: 'farmland' })]), ['area', 'belt']],
    ['lit grass pitch (filter)', osmData([], [pitch(105, 68, { sport: 'soccer' })]), ['pitch', 'pitchPaint', 'belt']],
    ['unlit grass pitch (filter)', osmData([], [pitch(20, 12, { sport: 'soccer' })]), ['pitch', 'pitchPaint', 'belt']],
    ['lit tarmac pitch', osmData([], [pitch(105, 68, { sport: 'tennis', surface: 'asphalt' })]), ['pitch', 'pitchPaint']],
    ['unlit tarmac pitch', osmData([], [pitch(20, 12, { sport: 'tennis', surface: 'asphalt' })]), ['pitch', 'pitchPaint']],
  ];
  for (const [name, d, kinds] of cases) {
    it(`${name}: coverRamp is a colour the OSM mesh draws it with`, () => {
      const cover = buildGroundCover(TOWN_TILE, GRID_TOWN, d);
      expect(cover.shapes.map((s) => s.kind).sort()).toEqual([...kinds].sort());
      const m = buildOsmMesh({
        tile: TOWN_TILE, detail: 'full', data: { ...d, buildings: [] }, sampleHeight: flat, tin,
        faceColor: () => colourOf(imagery), areaStyles: DEFAULT_AREA_STYLES,
      });
      const drawn = new Set([...m.ramps.subarray(0, m.vertexCount), ...m.roads?.ramps ?? [], ...m.water.ramps.subarray(0, m.water.vertexCount)]);
      for (const shape of cover.shapes) {
        const ramp = coverRamp(shape, DEFAULT_AREA_STYLES, imagery);
        if (shape.kind === 'pitchPaint') {
          // the paint is lines in the mesh: the snow ramp's brightest entry, street-lit on a floodlit pitch
          const lit = rampGlowLevel(ramp) === PITCH_GLOW;
          expect(withGlow(ramp, 0)).toBe(RAMP.SNOW);
          expect(m.pitchLines.length).toBeGreaterThan(0);
          expect(m.pitchLines[3]).toBe(lit ? LIT_PITCH_LINE_INDEX : PITCH_LINE_INDEX);
          expect(LIT_PITCH_LINE_INDEX).toBe(PITCH_GLOW * LUT_SIZE + rampIndex(RAMP.SNOW, 10));
        } else if (shape.kind === 'belt') {
          // new with the cover (the OSM mesh had none): the imagery halfway to the area's colour
          const f = classifyArea(shape.source.tags, DEFAULT_AREA_STYLES)!.filter!;
          expect(withGlow(ramp, 0)).toBe(snowy(colourOf(filterColour(imagery, halfFilter(f)))));
        } else if (shape.kind === 'railZone') {
          expect(m.railGround.length).toBeGreaterThan(0);
        } else if (shape.flowAt) {
          expect(ramp).toBe(RAMP.WATER);
          expect(drawn).toContain(shape.flowAt(30, 30));
        } else expect(drawn, shape.kind).toContain(ramp);
      }
    });
  }

  it('a pitch is lit by the same verdict in the mesh and the cover (the whole outline)', () => {
    for (const w of [15, 17, 17.4, 17.5, 18, 20, 40]) {
      const d = osmData([], [pitch(w, 17.2, { sport: 'tennis', surface: 'asphalt' })]);
      const shape = buildGroundCover(TOWN_TILE, GRID_TOWN, d).shapes.find((s) => s.kind === 'pitch')!;
      const m = buildOsmMesh({ tile: TOWN_TILE, detail: 'full', data: { ...d, buildings: [] }, sampleHeight: flat, tin });
      const meshLit = Array.from(m.ramps.subarray(0, m.vertexCount)).some((r) => rampGlowLevel(r) === PITCH_GLOW);
      expect(rampGlowLevel(coverRamp(shape, DEFAULT_AREA_STYLES, undefined)) === PITCH_GLOW, `${w} m`).toBe(meshLit);
    }
  });
});

describe('buildTerrainMesh (sea, bare ground, skirts, no cover)', () => {
  const sea = townMesh(townFixture(), () => -10);
  const seaMesh = buildTerrainMesh({ ...sea.opts });
  const kindOf = (f: number) => (sea.tin.cover![f] < 0 ? 'ground' : sea.cover.shapes[sea.tin.cover![f]].kind);

  it('a sea face with a water cover stays the sea', () => {
    const f = sea.tin.tris.findIndex((_, i) => kindOf(i) === 'water' && isSeaFace(sea.tin, i));
    expect(f).toBeGreaterThanOrEqual(0);
    expect(seaMesh.ramps[vertexOfFace(seaMesh, sea.tin, f)]).toBe(RAMP.SEA);
  });

  it('a causeway road across the sea keeps its cover colour', () => {
    const f = sea.tin.tris.findIndex((_, i) => kindOf(i) === 'carriageway' && isSeaFace(sea.tin, i));
    expect(f).toBeGreaterThanOrEqual(0);
    const shape = sea.cover.shapes[sea.tin.cover![f]];
    expect(seaMesh.ramps[vertexOfFace(seaMesh, sea.tin, f)]).toBe(coverRamp(shape, DEFAULT_AREA_STYLES, undefined));
  });

  it('a face of no cover is the ground colour of the imagery', () => {
    const town = townMesh(townFixture(), () => 100);
    const m = buildTerrainMesh({ ...town.opts });
    const bare = Array.from(town.tin.cover!, (c, f) => (c < 0 ? f : -1)).filter((f) => f >= 0);
    expect(bare.length).toBeGreaterThan(0);
    for (const f of bare) expect(m.ramps[vertexOfFace(m, town.tin, f)]).toBe(snowy(colourOf(town.imagery)));
  });

  it('a skirt takes the ramp of the face on its edge, a road face included', () => {
    const town = townMesh(townFixture(), () => 100);
    // a road across the tile border, so a skirt hangs off a road face
    const d = osmData([road({ highway: 'residential' }, [[0, 20], [40, 20]])]);
    const edge = townMesh(d, () => 100);
    for (const t of [town, edge]) {
      const m = buildTerrainMesh({ ...t.opts });
      const at = (v: number, k: number) => [m.vertices[(v + k) * 6], m.vertices[(v + k) * 6 + 1], m.vertices[(v + k) * 6 + 2]];
      const key = (p: number[]) => `${p[0]},${p[2]}`;
      const faces: Array<{ keys: Set<string>; ramp: number }> = [];
      const skirts: number[] = [];
      for (let v = 0; v + 2 < m.vertexCount; v += 3) {
        const p = [at(v, 0), at(v, 1), at(v, 2)];
        const footprint = Math.abs((p[1][0] - p[0][0]) * (p[2][2] - p[0][2]) - (p[2][0] - p[0][0]) * (p[1][2] - p[0][2]));
        if (footprint > 1e-3) faces.push({ keys: new Set(p.map(key)), ramp: m.ramps[v] });
        else skirts.push(v);
      }
      let checked = 0, onRoad = 0;
      for (const v of skirts) {
        const p = [at(v, 0), at(v, 1), at(v, 2)];
        const top = Math.max(...p.map((q) => q[1]));
        const tops = p.filter((q) => q[1] === top);
        if (tops.length !== 2) continue;
        const face = faces.find((f) => f.keys.has(key(tops[0])) && f.keys.has(key(tops[1])));
        expect(face).toBeDefined();
        expect(m.ramps[v]).toBe(face!.ramp);
        checked++;
        if (face!.ramp !== snowy(colourOf(t.imagery))) onRoad++;
      }
      expect(checked).toBeGreaterThan(0);
      if (t === edge) expect(onRoad).toBeGreaterThan(0);
    }
  });

  it('without a cover the mesh is what it was before covers existed, byte for byte', () => {
    const relief = (x: number, y: number) => 40 + 30 * Math.sin(x / 60) * Math.cos(y / 80) - y / 12;
    const town = townMesh(townFixture({ highway: 'residential', width: '7' }), relief);
    const side = GRID_TOWN + 1;
    const coarse = { n: new Float32Array(side).fill(4), w: new Float32Array(side).fill(-2) };
    const m = buildTerrainMesh({ ...town.opts, cover: undefined, borders: { ...town.opts.borders!, coarse } });
    expect(m.nearCount).toBe(m.vertexCount);
    expect(m.farCount).toBe(m.vertexCount);
    const fnv = (a: ArrayBufferView) => {
      let h = 0x811c9dc5;
      for (const b of new Uint8Array(a.buffer, a.byteOffset, a.byteLength)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
      return h;
    };
    // digests of the output of the code before Task 4 on this input, but for its sea: the relief
    // put no node in it since (69 water faces tilted up to 8.24 m before); and for its footway, a
    // way of the network since (the urban paths by the roads' rules), its ground pulled to its bed;
    // and for its relief: the z14 isolines every 25 m, to 0.1 cell, not inscribed (Z14_RELIEF);
    // and for its railway, a way of the network since (railways by the roads' rules)
    expect([m.vertexCount, fnv(m.vertices), fnv(m.ramps), fnv(m.morph!)]).toEqual(GOLDEN_NO_COVER);
  });
});

const GOLDEN_NO_COVER = [20487, 3663621844, 3307581183, 2725652150];
