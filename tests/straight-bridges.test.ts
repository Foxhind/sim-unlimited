import { describe, expect, it } from 'vitest';
import type { LonLat, OsmLine } from '../src/world/osm-types';
import { buildRoadNet } from '../src/world/road-net';
import { BRIDGE_SAG_M, straightBridges } from '../src/world/surface-tin';

const LAT0 = 51.501, LON0 = -0.1215, M_LAT = 111320, M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);
const at = (x: number): LonLat => [LON0 + x / M_LON, LAT0];

/**
 * Westminster Bridge as OSM has it: its approach on each bank, the bridge in three ways end to end
 * (one drawn against the others), its heights from a relief that sags towards the middle
 */
function westminster(sag: number) {
  const tags = { highway: 'primary', lanes: '4' }, bridge = { ...tags, bridge: 'yes', layer: '1' };
  const lines: OsmLine[] = [
    { tags, points: [at(-300), at(-140)] },
    { tags: bridge, points: [at(-140), at(-100)] },
    { tags: bridge, points: [at(-30), at(-100)] },
    { tags: bridge, points: [at(-30), at(110)] },
    { tags, points: [at(110), at(300)] },
  ];
  const net = buildRoadNet(lines);
  const xOf = (i: number) => (net.samples[i].lon - LON0) * M_LON;
  // 10 m on the west bank, 6.5 m on the east; the bridge on the line between them less `sag` at its
  // middle (x = -15), none at its ends
  const chord = (x: number) => 10 + ((6.5 - 10) * (x + 140)) / 250;
  const height = (x: number) => (x <= -140 ? 10 : x >= 110 ? 6.5 : chord(x) - sag * (1 - Math.abs(x + 15) / 125));
  const z = Float64Array.from(net.samples, (_, i) => height(xOf(i)));
  const lift = new Float64Array(z.length);
  return { net, z, lift, xOf, chord };
}

describe('a bridge straight from end to end (Westminster Bridge)', () => {
  it('its three ways one deck on the line between its ends, never lower than it was, its ends where they were', () => {
    const { net, z, lift, xOf, chord } = westminster(3);
    const before = Float64Array.from(z);
    straightBridges(net, z, lift);
    net.samples.forEach((s, i) => {
      const x = xOf(i), bridge = net.ways[s.way].bridge;
      expect(z[i]).toBeGreaterThanOrEqual(before[i] - 1e-9);
      if (!bridge) expect(z[i]).toBe(before[i]);
      else expect(z[i], `${x}`).toBeCloseTo(chord(x), 6);
      expect(lift[i]).toBeCloseTo(z[i] - before[i], 9);
    });
  });

  it('one that sags less than BRIDGE_SAG_M is left as it is', () => {
    const { net, z, lift } = westminster(BRIDGE_SAG_M / 2);
    const before = Float64Array.from(z);
    straightBridges(net, z, lift);
    expect(Array.from(z)).toEqual(Array.from(before));
  });
});
