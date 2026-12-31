import { PAVING_DIRECTION_SHIFT, PAVING_DIRECTION_STEPS, RAMP } from '../engine/palette';
import { tileBounds, type Tile } from './geodesy';
import type { LonLat, OsmArea, OsmLine } from './osm-types';
import { waterAxes } from './water-reference';

type Point = [number, number];
export type FlowAt = (x: number, z: number) => number;

// Water shares the 15 heading bits with paving. Zero is standing water, one is
// a channel with no mapped axis. The remaining codes span a full turn, east to south.
export const CHANNEL_RAMP = RAMP.WATER | (1 << PAVING_DIRECTION_SHIFT);
export function flowRamp(dx: number, dz: number): number {
  if (!dx && !dz) return CHANNEL_RAMP;
  const bins = PAVING_DIRECTION_STEPS - 2;
  const step = Math.round(Math.atan2(dz, dx) * bins / (2 * Math.PI));
  const code = 2 + (step + bins) % bins;
  return RAMP.WATER | (code << PAVING_DIRECTION_SHIFT);
}

export function flowingWater(tags: Record<string, string>): boolean {
  const kind = tags.waterway ?? tags.water;
  return kind === 'river' || kind === 'riverbank' || kind === 'stream' || kind === 'brook' || kind === 'waterfall';
}

/** An axis can also pass through a tagged lake or reservoir. Keep its still surface. */
export function channelArea(area: OsmArea): boolean {
  const { tags, waterReference } = area;
  return flowingWater(tags) || (!tags.water && !tags.waterway && !!waterReference?.axes.length);
}

/** The channel's nearest directed segment, never the winding of its shoreline. */
export function channelFlow(axes: LonLat[][], project: (p: LonLat) => Point): FlowAt {
  const segments: { x: number; z: number; dx: number; dz: number; length2: number; ramp: number }[] = [];
  for (const run of axes) {
    const points = run.map(project);
    for (let i = 1; i < points.length; i++) {
      const [x, z] = points[i - 1], dx = points[i][0] - x, dz = points[i][1] - z;
      const length2 = dx * dx + dz * dz;
      if (length2) segments.push({ x, z, dx, dz, length2, ramp: flowRamp(dx, dz) });
    }
  }
  return (x, z) => {
    let nearest = Infinity, ramp = CHANNEL_RAMP;
    for (const s of segments) {
      const u = x - s.x, v = z - s.z;
      const t = Math.max(0, Math.min(1, (u * s.dx + v * s.dz) / s.length2));
      const d = (u - t * s.dx) ** 2 + (v - t * s.dz) ** 2;
      if (d < nearest) { nearest = d; ramp = s.ramp; }
    }
    return ramp;
  };
}

export function areaFlow(area: OsmArea, tile: Tile, lines: OsmLine[], project: (p: LonLat) => Point): FlowAt | undefined {
  if (!channelArea(area)) return;
  const axes = area.waterReference?.axes;
  return channelFlow(axes?.length ? axes : waterAxes(area, lines, tileBounds(tile)), project);
}
