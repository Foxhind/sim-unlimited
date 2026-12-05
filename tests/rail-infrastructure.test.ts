import { describe, expect, it } from 'vitest';
import { colour, SELF_LIT_FLAG } from '../src/engine/palette';
import { enuToLatLon, latLonToEnu, tileBounds, tileCenter, type Tile } from '../src/world/geodesy';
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
  const crossovers = () => {
    const west = point(-65), east = point(20);
    const westParallel = point(-20, 5), eastParallel = point(65, 5);
    return [
      rail([point(-180), west, point(-40), east, point(180)]),
      rail([point(-180, 5), westParallel, eastParallel, point(180, 5)]),
      rail([west, westParallel]), rail([east, eastParallel]),
    ];
  };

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

  it('protects the four outer approaches of successive crossovers and leaves their links clear', () => {
    const faces = lightFaces(build(crossovers()));
    expect(faces).toHaveLength(4 * 24);
    for (const [x, facing] of [[-110, -1], [-65, -1], [65, 1], [110, 1]]) {
      expect(faces.filter(([px, , , nx]) => Math.abs(px - x) < 1 && nx * facing > 0.99)).toHaveLength(24);
    }
  });

  it('leaves enough room for independently protected turnouts on a longer connecting track', () => {
    const west = point(-75), east = point(75);
    const faces = lightFaces(build([
      rail([point(-180), west, point(0), east, point(180)]),
      rail([west, point(-10, 12)], { service: 'siding' }),
      rail([east, point(140, 12)], { service: 'siding' }),
    ]));
    expect(faces).toHaveLength(4 * 24);
    for (const x of [-120, -30, 30, 120]) {
      expect(faces.filter(([px]) => Math.abs(px - x) < 1)).toHaveLength(24);
    }
  });

  it('keeps mapped signals throughout a throat and only replaces the matching approach and direction', () => {
    const faces = lightFaces(build(crossovers(), [
      { at: point(-140), tags: { ...main, 'railway:signal:direction': 'forward' } },
      { at: point(-95, 5), tags: { ...main, 'railway:signal:direction': 'backward' } },
      { at: point(0), tags: { ...main, 'railway:signal:direction': 'forward' } },
    ]));
    expect(faces).toHaveLength(6 * 24);
    expect(faces.filter(([x]) => Math.abs(x + 110) < 1)).toHaveLength(0);
    expect(faces.filter(([x, , , nx]) => Math.abs(x + 65) < 1 && nx < -0.99)).toHaveLength(24);
    for (const x of [-140, -95, 0]) {
      expect(faces.filter(([px]) => Math.abs(px - x) < 1)).toHaveLength(24);
    }
  });

  it('respects mapped main semaphores and keeps repeaters alongside the inferred main signal', () => {
    const lines = crossovers();
    const semaphore = lightFaces(build(lines, [{ at: point(-140), tags: { ...main, 'railway:signal:main:form': 'semaphore' } }]));
    expect(semaphore).toHaveLength(3 * 24);
    expect(semaphore.some(([x]) => Math.abs(x + 110) < 1)).toBe(false);

    const repeater = lightFaces(build(lines, [{ at: point(-140), tags: {
      railway: 'signal', 'railway:signal:main_repeated': 'yes', 'railway:signal:main_repeated:form': 'light',
    } }]));
    expect(repeater).toHaveLength(5 * 24);
    expect(repeater.some(([x]) => Math.abs(x + 110) < 1)).toBe(true);
  });

  it.each(['FR:C', 'GB-NR:main', 'DE-ESO:ks'])('uses the approach network %s and preserves the explicit OSM side', (code) => {
    const lines = crossovers();
    lines[0].tags['railway:preferred_direction'] = 'backward';
    const faces = lightFaces(build(lines, [{ at: point(-140), tags: {
      ...main, 'railway:signal:main': code, 'railway:signal:direction': 'backward', 'railway:signal:position': 'right',
    } }]));
    expect(faces.filter(([x, , z]) => Math.abs(x + 110) < 1 && z < -2)).toHaveLength(24);
    expect(faces.filter(([x, , z]) => Math.abs(x + 140) < 1 && z > 2)).toHaveLength(24);
  });

  it('prefers the outside of a double track on a known Polish approach', () => {
    const faces = lightFaces(build(crossovers(), [-140, -90].map((x, i) => ({ at: point(x, i * 5), tags: {
      ...main, 'railway:signal:main': 'PL-PKP:semafor', 'railway:signal:direction': 'backward',
    } }))));
    expect(faces.filter(([x, , z]) => Math.abs(x + 110) < 1 && z < -2)).toHaveLength(24);
    expect(faces.filter(([x, , z]) => Math.abs(x + 65) < 1 && z > 7)).toHaveLength(24);
  });

  it('skips a synthetic signal under a low slab while keeping a mapped head at its recorded site', () => {
    const lines = crossovers();
    const points = [{ at: point(-140), tags: { ...main, 'railway:signal:position': 'right' } }];
    const blocked = () => true;
    expect(lightFaces(buildRailInfrastructure(tile, lines, [], () => 100, () => 100, blocked))).toHaveLength(0);
    const faces = lightFaces(buildRailInfrastructure(tile, lines, points, () => 100, () => 100, blocked));
    expect(faces).toHaveLength(24);
    expect(faces.every(([x]) => Math.abs(x + 140) < 1)).toBe(true);
  });

  it('places each external signal once when a throat crosses the tile boundary', () => {
    const { east } = tileBounds(tile);
    const other = { ...tile, x: tile.x + 1 };
    const seamPoint = (x: number, z = 0): LonLat => {
      const p = enuToLatLon({ lon: east, lat: center.lat }, x, -z, 0);
      return [p.lon, p.lat];
    };
    const west = seamPoint(20), eastSwitch = seamPoint(100);
    const buildAt = (t: Tile, start: number, end: number, points: OsmPoint[] = []) => buildRailInfrastructure(t, [
      rail([seamPoint(start), west, seamPoint(40), eastSwitch, seamPoint(end)]),
      rail([west, seamPoint(50, 14)], { service: 'siding' }),
      rail([eastSwitch, seamPoint(130, 14)], { service: 'siding' }),
    ], points, () => 100, () => 100);
    const offset = (t: Tile) => latLonToEnu(tileCenter(t), center.lat, east, 0)[0];
    const westFaces = lightFaces(buildAt(tile, -180, 160)), eastFaces = lightFaces(buildAt(other, -140, 220));
    expect(westFaces).toHaveLength(24);
    expect(eastFaces).toHaveLength(24);
    expect(westFaces.every(([x]) => Math.abs(x - offset(tile) + 25) < 1)).toBe(true);
    expect(eastFaces.every(([x]) => Math.abs(x - offset(other) - 145) < 1)).toBe(true);
    const mapped = [{ at: seamPoint(5), tags: { ...main, 'railway:signal:direction': 'forward' } }];
    expect(lightFaces(buildAt(tile, -180, 160, mapped))).toHaveLength(0);
    const eastWithMapped = lightFaces(buildAt(other, -140, 220, mapped));
    expect(eastWithMapped).toHaveLength(48);
    expect(eastWithMapped.filter(([x]) => Math.abs(x - offset(other) - 5) < 1)).toHaveLength(24);
  });

  it('does not infer signals where different layers or a diamond crossing meet', () => {
    const x = rail([point(-120), point(0), point(120)]);
    const across = [point(0, -120), point(0), point(0, 120)];
    expect(build([x, rail(across)]).ramps).toHaveLength(0);
    expect(build([x, rail([point(-120, -30), point(0), point(120, 30)])]).ramps).toHaveLength(0);
    expect(build([x, rail(across.slice(1), { layer: '1', bridge: 'yes' })]).ramps).toHaveLength(0);
  });
});
