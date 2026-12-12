import { describe, expect, it, vi } from 'vitest';
import { globalMvtLonLat, restoreAerialways, stitchLiftParts, type GlobalPt } from '../src/world/archive-aerialways';
import type { Tile } from '../src/world/geodesy';
import type { MvtFeature, MvtLayer } from '../src/world/mvt';

const EXTENT = 4096;
const TILE_BASE: Tile = { z: 14, x: 8709, y: 5742 };

function layersOf(
  lineFeatures: MvtFeature[] = [],
  pointFeatures: MvtFeature[] = [],
): MvtLayer[] {
  const out: MvtLayer[] = [];
  if (lineFeatures.length) out.push({ name: 'lines', extent: EXTENT, features: lineFeatures });
  if (pointFeatures.length) out.push({ name: 'points', extent: EXTENT, features: pointFeatures });
  return out;
}

describe('stitchLiftParts', () => {
  it('merges a 2-vertex cable car across 3 tiles where two tiles clip different ends', () => {
    // True line: V0=(8709*4096+3714, 5742*4096+682) -> V1=(8710*4096+323, 5741*4096+3287)
    const v0: GlobalPt = { gx: 8709 * EXTENT + 3714, gy: 5742 * EXTENT + 682, clipped: false };
    const v1: GlobalPt = { gx: 8710 * EXTENT + 323, gy: 5741 * EXTENT + 3287, clipped: false };
    // Clipped intermediates along the exact line
    const cSouthTileNorthClip: GlobalPt = { gx: 8709 * EXTENT + 4278, gy: 5742 * EXTENT - 512, clipped: true };
    const cNorthTileSouthClip: GlobalPt = { gx: 8709 * EXTENT + 3794, gy: 5741 * EXTENT + 4608, clipped: true };

    const stitched = stitchLiftParts([
      [v0, cSouthTileNorthClip],
      [cNorthTileSouthClip, v1],
      [cNorthTileSouthClip, v1], // identical global path in 8710/5741
    ]);
    expect(stitched).toEqual([[v0, v1]]);
  });

  it('merges a 2-vertex cable car crossing 3 tiles with a doubly-clipped middle tile', () => {
    const v0: GlobalPt = { gx: 1000, gy: 2000, clipped: false };
    const c1: GlobalPt = { gx: 4608, gy: 2000, clipped: true };
    const c2w: GlobalPt = { gx: 3584, gy: 2000, clipped: true };
    const c2e: GlobalPt = { gx: 8704, gy: 2000, clipped: true };
    const c3: GlobalPt = { gx: 7680, gy: 2000, clipped: true };
    const v1: GlobalPt = { gx: 10000, gy: 2000, clipped: false };

    const stitched = stitchLiftParts([
      [v0, c1],
      [c2w, c2e],
      [c3, v1],
    ]);
    expect(stitched).toEqual([[v0, v1]]);
  });

  it('drops shorter clipped duplicate on diagonal corner and preserves longest reach to merge', () => {
    const v0: GlobalPt = { gx: 3900, gy: 4000, clipped: false };
    const v1: GlobalPt = { gx: 4500, gy: 4600, clipped: false };
    const shortClip: GlobalPt = { gx: 4100, gy: 4200, clipped: true };
    const longClip: GlobalPt = { gx: 4400, gy: 4500, clipped: true };
    const fromOther: GlobalPt = { gx: 4250, gy: 4350, clipped: true };

    const stitched = stitchLiftParts([
      [v0, shortClip],
      [v0, longClip],
      [fromOther, v1],
    ]);
    expect(stitched).toEqual([[v0, v1]]);
  });
});

describe('restoreAerialways', () => {
  it('reconstructs identical unclipped Hafelekarbahn 2-point line from each of its 3 tiles', async () => {
    const tiles = new Map<string, MvtLayer[]>([
      ['8709/5742', layersOf(
        [{ id: 252822822, type: 2, props: { aerialway: 'cable_car' }, parts: [[[3714, 682], [4278, -512]]] }],
        [{ id: 1, type: 1, props: { aerialway: 'station', name: 'Seegrube' }, parts: [[[3714, 682]]] }],
      )],
      ['8709/5741', layersOf(
        [{ id: 252822822, type: 2, props: { aerialway: 'cable_car' }, parts: [[[3794, 4608], [4419, 3287]]] }],
      )],
      ['8710/5741', layersOf(
        [{ id: 252822822, type: 2, props: { aerialway: 'cable_car' }, parts: [[[-302, 4608], [323, 3287]]] }],
        [{ id: 2, type: 1, props: { aerialway: 'station', name: 'Hafelekar' }, parts: [[[323, 3287]]] }],
      )],
    ]);
    const read = async (t: Tile) => tiles.get(`${t.x}/${t.y}`) ?? [];
    const project = globalMvtLonLat(14, EXTENT);
    const expectedLine = [
      project([8709 * EXTENT + 3714, 5742 * EXTENT + 682]),
      project([8710 * EXTENT + 323, 5741 * EXTENT + 3287]),
    ];

    const fromSouth = await restoreAerialways(tiles.get('8709/5742')!, { z: 14, x: 8709, y: 5742 }, read);
    const fromNW = await restoreAerialways(tiles.get('8709/5741')!, { z: 14, x: 8709, y: 5741 }, read);
    const fromNE = await restoreAerialways(tiles.get('8710/5741')!, { z: 14, x: 8710, y: 5741 }, read);

    expect(fromSouth.lines.get(252822822)).toEqual([expectedLine]);
    expect(fromNW.lines.get(252822822)).toEqual([expectedLine]);
    expect(fromNE.lines.get(252822822)).toEqual([expectedLine]);
    // Neighbouring station points recovered without duplicating local points
    expect(fromSouth.points.map((p) => p.tags.name)).toEqual(['Hafelekar']);
    expect(fromNW.points.map((p) => p.tags.name).sort()).toEqual(['Hafelekar', 'Seegrube']);
    expect(fromNE.points.map((p) => p.tags.name)).toEqual(['Seegrube']);
  });

  it('recovers a multi-vertex lift across 3 tiles with off-tile pylons and skips redundant clipped piece', async () => {
    // Vertices V0 -> V1 -> V2 -> V3 in tiles 8710/5743, 8710/5742, 8709/5742
    // Global:
    //   V0 = (8710*E + 3201, 5743*E + 2189)
    //   V1 = (8710*E + 2903, 5743*E + 1728)
    //   V2 = (8710*E + 1600, 5742*E + 3807)
    //   V3 = (8709*E + 3706, 5742*E + 728)
    const tiles = new Map<string, MvtLayer[]>([
      ['8710/5743', layersOf(
        [{ id: 251705822, type: 2, props: { aerialway: 'cable_car' }, parts: [[[3201, 2189], [2903, 1728], [1600, -289], [1456, -512]]] }],
        [
          { id: 10, type: 1, props: { aerialway: 'station', name: 'Hungerburg' }, parts: [[[3201, 2189]]] },
          { id: 11, type: 1, props: { aerialway: 'pylon', ref: '1' }, parts: [[[2903, 1728]]] },
          { id: 12, type: 1, props: { aerialway: 'pylon', ref: '2' }, parts: [[[1600, -289]]] },
        ],
      )],
      ['8710/5742', layersOf(
        [{ id: 251705822, type: 2, props: { aerialway: 'cable_car' }, parts: [[[2117, 4608], [1600, 3807], [-390, 728]]] }],
        [
          { id: 12, type: 1, props: { aerialway: 'pylon', ref: '2' }, parts: [[[1600, 3807]]] },
          { id: 13, type: 1, props: { aerialway: 'station', name: 'Seegrube' }, parts: [[[-390, 728]]] },
        ],
      )],
      ['8709/5742', layersOf(
        [{ id: 251705822, type: 2, props: { aerialway: 'cable_car' }, parts: [[[4608, 2123], [3706, 728]]] }],
        [{ id: 13, type: 1, props: { aerialway: 'station', name: 'Seegrube' }, parts: [[[3706, 728]]] }],
      )],
    ]);
    const read = async (t: Tile) => tiles.get(`${t.x}/${t.y}`) ?? [];
    const restored = await restoreAerialways(tiles.get('8709/5742')!, TILE_BASE, read);
    const project = globalMvtLonLat(14, EXTENT);
    expect(restored.lines.get(251705822)).toEqual([[
      project([8710 * EXTENT + 3201, 5743 * EXTENT + 2189]),
      project([8710 * EXTENT + 2903, 5743 * EXTENT + 1728]),
      project([8710 * EXTENT + 1600, 5742 * EXTENT + 3807]),
      project([8709 * EXTENT + 3706, 5742 * EXTENT + 728]),
    ]]);
    // Local Seegrube station (8709/5742 [3706, 728]) is not duplicated; off-tile Hungerburg + pylons 1 & 2 are recovered
    const names = restored.points.map((p) => p.tags.name ?? `pylon:${p.tags.ref}`).sort();
    expect(names).toEqual(['Hungerburg', 'pylon:1', 'pylon:2']);
  });

  it('makes zero neighbour reads when all lifts stay within the tile buffer', async () => {
    const local = layersOf([
      { id: 99, type: 2, props: { aerialway: 'gondola' }, parts: [[[500, 500], [1500, 1500]]] },
    ]);
    const read = vi.fn(async () => []);
    const restored = await restoreAerialways(local, TILE_BASE, read);
    expect(read).not.toHaveBeenCalled();
    expect(restored.lines.size).toBe(0);
    expect(restored.points).toHaveLength(0);
  });
});
