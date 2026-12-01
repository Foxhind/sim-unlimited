import { describe, expect, it } from 'vitest';
import type { LonLat, OsmLine } from '../src/world/osm-types';
import { underbridges, UNDERPASS_SPAN_PAD_M } from '../src/world/underbridge';
import { classifyLine } from '../src/world/way-styles';

// metres east and north of a point in London as lon/lat
const LAT0 = 51.486, LON0 = -0.048, M_LAT = 111320, M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);
const at = (x: number, y: number): LonLat => [LON0 + x / M_LON, LAT0 + y / M_LAT];
const metres = (p: LonLat): [number, number] => [(p[0] - LON0) * M_LON, (p[1] - LAT0) * M_LAT];

/** a railway west to east along y = 0 into a tunnel from x = -len/2 to len/2, out again; tracks crossing over it north to south */
function scene(len: number, over: number, extra: Partial<Record<string, string>> = {}): OsmLine[] {
  const rail = { railway: 'rail' };
  const lines: OsmLine[] = [
    { tags: { ...rail }, points: [at(-200, 0), at(-len / 2, 0)] },
    { tags: { ...rail, tunnel: 'yes', layer: '-1', ...extra }, points: [at(-len / 2, 0), at(len / 2, 0)] },
    { tags: { ...rail }, points: [at(len / 2, 0), at(200, 0)] },
  ];
  for (let k = 0; k < over; k++) lines.push({ tags: { ...rail, layer: '1', name: `over ${k}` }, points: [at(-5 + 4 * k, 100), at(-5 + 4 * k, -100)] });
  return lines;
}

describe('a short passage mapped as a tunnel under ways (the East London line under Thameslink)', () => {
  it('runs on the ground under them, each crossing it on a short bridge', () => {
    const out = underbridges(scene(30, 3));
    // the passage: no tunnel any more, its own layer kept
    const passage = out.find((l) => l.tags.layer === '-1')!;
    expect(passage.tags.tunnel).toBeUndefined();
    const half = classifyLine({ railway: 'rail' })!.width / 2;
    for (let k = 0; k < 3; k++) {
      const pieces = out.filter((l) => l.tags.name === `over ${k}`);
      // north of it, over it, south of it: end to end at the same points
      expect(pieces.length).toBe(3);
      expect(pieces[0].points.at(-1)).toEqual(pieces[1].points[0]);
      expect(pieces[1].points.at(-1)).toEqual(pieces[2].points[0]);
      expect(pieces.map((p) => p.tags.bridge)).toEqual([undefined, 'yes', undefined]);
      // the bridge reaches past the passage's sides by the pad, at layer 1
      const [, y0] = metres(pieces[1].points[0]), [, y1] = metres(pieces[1].points.at(-1)!);
      expect(y0).toBeCloseTo(half + UNDERPASS_SPAN_PAD_M, 3);
      expect(y1).toBeCloseTo(-(half + UNDERPASS_SPAN_PAD_M), 3);
      expect(pieces[1].tags.layer).toBe('1');
    }
  });

  it('a tunnel longer than what is over it (a hill over it) stays one, and so do they', () => {
    const lines = scene(300, 1);
    expect(underbridges(lines)).toBe(lines);
  });

  it('a footway\'s underpass keeps its tunnel (its stairs and canopy)', () => {
    const lines = scene(20, 2).map((l, i) => (i < 3 ? { ...l, tags: { highway: 'footway', ...(i === 1 ? { tunnel: 'yes', layer: '-1' } : {}) } } : l));
    expect(underbridges(lines)).toBe(lines);
  });

  it('a tunnel with a closed end (into a station, a depot) stays one', () => {
    const lines = scene(30, 3).filter((_, i) => i !== 2);
    expect(underbridges(lines)).toBe(lines);
  });
});
