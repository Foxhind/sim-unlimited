import { describe, expect, it } from 'vitest';
import { colour, SELF_LIT_FLAG } from '../src/engine/palette';
import { enuToLatLon, tileBounds, tileCenter, type Tile } from '../src/world/geodesy';
import type { LonLat, OsmLine, OsmPoint } from '../src/world/osm-types';
import { buildRailInfrastructure } from '../src/world/rail-infrastructure';

const tile: Tile = { z: 14, x: 8710, y: 5744 };
const center = tileCenter(tile);
const point = (x: number, z = 0): LonLat => {
  const { lon, lat } = enuToLatLon(center, x, -z, 0);
  return [lon, lat];
};
const rail = (points: LonLat[], tags: OsmLine['tags'] = {}): OsmLine => ({ points, tags: { railway: 'rail', ...tags } });
const build = (lines: OsmLine[], points: OsmPoint[] = []) =>
  buildRailInfrastructure(tile, lines, points, (line) => line.tags.bridge ? 112 : 100, () => 100);
const lightFaces = (mesh: ReturnType<typeof build>) => Array.from(mesh.ramps.entries())
  .filter(([, ramp]) => ramp & SELF_LIT_FLAG)
  .map(([i]) => Array.from(mesh.vertices.subarray(i * 6, i * 6 + 6)));

describe('overhead railway wires', () => {
  it('follows a bridge deck and leaves the third rail and tunnels free of overhead infrastructure', () => {
    const path = [point(-100), point(100)];
    const electrified = { electrified: 'contact_line' };
    const elevated = build([rail(path, { ...electrified, bridge: 'yes' })]);
    const heights = [...elevated.wires].filter((_, i) => i % 4 === 1);
    expect(Math.min(...heights)).toBeCloseTo(117.5);
    expect(Math.max(...heights)).toBeCloseTo(118.75);
    expect(elevated.vertices[1]).toBeCloseTo(111.95);
    for (const tags of [{ electrified: 'rail' }, { electrified: '4th_rail' }, { electrified: 'no' },
      { ...electrified, tunnel: 'yes' }, { ...electrified, location: 'underground' }]) {
      const hidden = build([rail(path, tags)]);
      expect(hidden.wires).toHaveLength(0);
      expect(hidden.vertices).toHaveLength(0);
    }
  });

  it('uses one bridge-mounted mast at each joint with an electrified approach', () => {
    const electrified = { electrified: 'contact_line' };
    const west = point(-45), east = point(45);
    const mesh = build([
      rail([point(-130), west], electrified),
      rail([east, west], { ...electrified, bridge: 'yes', layer: '1' }),
      rail([point(130), east], electrified),
    ]);
    for (const joint of [-45, 45]) {
      const mastHeights = Array.from(mesh.ramps.entries()).flatMap(([i, ramp]) => {
        const [x, y] = mesh.vertices.subarray(6 * i, 6 * i + 2);
        return ramp === colour(159, 158, 149) && Math.abs(x - joint) < 0.25 ? [y] : [];
      });
      expect(mastHeights).toHaveLength(24);
      expect(Math.min(...mastHeights)).toBeCloseTo(111.95);
    }
  });

  it('meets at the same height at a tile border with differently clipped track inputs', () => {
    const { east } = tileBounds(tile);
    const other = { ...tile, x: tile.x + 1 };
    const across = (west: number, east: number) => rail(
      [[west, center.lat - 0.00002], [east, center.lat - 0.00002]], { electrified: 'contact_line' },
    );
    const buildAt = (t: Tile, line: OsmLine) => buildRailInfrastructure(t, [line], [], () => 100, () => 100);
    const westMesh = buildAt(tile, across(east - 0.012, east + 0.001));
    const eastMesh = buildAt(other, across(east - 0.001, east + 0.012));
    expect(westMesh.wires.length).toBeGreaterThan(0);
    expect(eastMesh.wires.length).toBeGreaterThan(0);
    expect(westMesh.wires.at(-3)).toBeCloseTo(eastMesh.wires[9], 4);
    expect(westMesh.wires.at(-11)).toBeCloseTo(eastMesh.wires[1], 4);
  });

  it('places droppers when every mapped segment is shorter than the dropper spacing', () => {
    const path = Array.from({ length: 31 }, (_, i) => point(-30 + i * 2));
    const catenary = build([rail(path, { electrified: 'contact_line' })]).wires;
    const trolley = build([rail(path, { electrified: 'contact_line', 'electrified:contact_line': 'trolley-type' })]).wires;
    const hasDropper = (wires: Float32Array) => wires.some((x, i) =>
      i % 8 === 0 && x === wires[i + 4] && wires[i + 2] === wires[i + 6] && wires[i + 1] < wires[i + 5]);
    expect(hasDropper(catenary)).toBe(true);
    expect(hasDropper(trolley)).toBe(false);
  });
});

describe('railway signals', () => {
  const main = { railway: 'signal', 'railway:signal:main': 'yes', 'railway:signal:main:form': 'light' };

  it('lowers a standard signal and uses the mapped height when present', () => {
    const line = rail([point(-80), point(80)]);
    const standard = build([line], [{ at: point(-25), tags: main }]);
    const measured = build([line], [{ at: point(-25), tags: { ...main, 'railway:signal:main:height': '4.5' } }]);
    const top = (mesh: ReturnType<typeof build>) => Math.max(...mesh.vertices.filter((_, i) => i % 6 === 1));
    expect(top(standard)).toBeCloseTo(102.88);
    expect(top(measured)).toBeCloseTo(105.58);
    expect(lightFaces(standard)).toHaveLength(24);
    const inactive = build([line], [{ at: point(-25), tags: { ...main, 'railway:signal:main:deactivated': 'yes' } }]);
    expect(top(inactive)).toBeCloseTo(top(standard));
    expect(lightFaces(inactive)).toHaveLength(0);
  });

  it('uses the OSM way direction, side and mounting type for mapped signals', () => {
    const line = rail([point(-80), point(0), point(80)]);
    const faces = lightFaces(build([line], [{ at: point(0), tags: {
      ...main, 'railway:signal:direction': 'backward', 'railway:signal:position': 'left', 'railway:signal:main:height': 'dwarf',
    } }]));
    expect(faces).toHaveLength(24);
    expect(faces.every(([, y, z, nx]) => y < 102 && z < 0 && nx > 0.99)).toBe(true);
    const both = lightFaces(build([line], [{ at: point(0), tags: {
      ...main, 'railway:signal:direction': 'both', 'railway:signal:position': 'overhead',
    } }]));
    expect(both).toHaveLength(48);
    expect(both.every(([, y, z]) => y > 107 && Math.abs(z) < 0.2)).toBe(true);
    expect(both.some(([, , , nx]) => nx < -0.99)).toBe(true);
    expect(both.some(([, , , nx]) => nx > 0.99)).toBe(true);
  });

  it('infers main-track approaches, walks through way splits, and gives mapped signals priority', () => {
    const junction = point(0);
    const lines = [
      rail([point(-130), point(-20)]), rail([point(-20), junction, point(130)]),
      rail([junction, point(70, 17)], { service: 'siding' }),
    ];
    const inferred = lightFaces(build(lines));
    expect(inferred).toHaveLength(48);
    expect(inferred.some(([x]) => x < -44 && x > -46)).toBe(true);
    const withMapped = lightFaces(build(lines, [{ at: point(-71), tags: { ...main, 'railway:signal:direction': 'forward' } }]));
    expect(withMapped).toHaveLength(48);
    expect(withMapped.some(([x]) => x < -70)).toBe(true);
    expect(withMapped.some(([x]) => x < -44 && x > -46)).toBe(false);
  });

  it('does not infer signals where different layers or a diamond crossing meet', () => {
    const x = rail([point(-120), point(0), point(120)]);
    const across = [point(0, -120), point(0), point(0, 120)];
    expect(build([x, rail(across)]).ramps).toHaveLength(0);
    expect(build([x, rail(across.slice(1), { layer: '1', bridge: 'yes' })]).ramps).toHaveLength(0);
  });
});
