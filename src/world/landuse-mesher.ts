import { colourOf, snowy, type RGB } from '../engine/palette';
import { SolidMesh } from './crane-mesher';
import { dockFrame } from './dock-mesher';
import { enuToLatLon, latLonToEnu, tileBounds, tileCenter, type Tile, type Vec3 } from './geodesy';
import type { LonLat, OsmArea } from './osm-types';
import type { HeightSampler } from './terrain-source';

const VINE_LEAVES: RGB[] = [[90, 122, 64], [104, 132, 71], [85, 113, 60]];
const GARDEN_BEDS: RGB[] = [[132, 113, 84], [118, 139, 84], [156, 138, 104], [110, 127, 74]];

/** Intersections of a row with the outer and inner rings, in alternating entry/exit order. */
function rowLimits(rings: LonLat[][], v: number): number[] {
  const limits: number[] = [];
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if ((ay > v) !== (by > v)) limits.push(ax + (bx - ax) * (v - ay) / (by - ay));
  }
  return limits.sort((a, b) => a - b);
}

export function buildLandUse(tile: Tile, areas: ReadonlyArray<OsmArea>, ground: HeightSampler) {
  const mesh = new SolidMesh();
  const center = tileCenter(tile), bounds = tileBounds(tile);
  const toXZ = ([lon, lat]: LonLat): LonLat => {
    const [e, n] = latLonToEnu(center, lat, lon, 0);
    return [e, -n];
  };
  const owns = ({ lon, lat }: { lon: number; lat: number }) =>
    lon >= bounds.west && lon < bounds.east && lat > bounds.south && lat <= bounds.north;
  const vines = VINE_LEAVES.map((c) => snowy(colourOf(c)));
  const beds = GARDEN_BEDS.map((c) => snowy(colourOf(c)));
  for (const { tags, rings } of areas) {
    const vineyard = tags.landuse === 'vineyard';
    if ((!vineyard && tags.landuse !== 'allotments') || !rings[0] || rings[0].length < 3) continue;
    const projected = rings.map((r) => r.map(toXZ));
    const f = dockFrame(projected[0]);
    const span = Math.max(0, f.u1 - f.u0) * Math.max(0, f.v1 - f.v0);
    const scale = Math.max(1, Math.sqrt(span / (vineyard ? 33000 : 120000)));
    const spacing = (vineyard ? 3 : 13) * scale;
    const strip = (u0: number, u1: number, v: number, half: number, height: number, ramp: number): void => {
      if (u1 - u0 < 0.4) return;
      const xyz = (u: number, v: number, h: number): Vec3 => {
        const x = f.c[0] + u * f.u[0] + v * f.v[0], z = f.c[1] + u * f.u[1] + v * f.v[1];
        const { lon, lat } = enuToLatLon(center, x, -z, 0);
        return [x, ground(lon, lat) + h, z];
      };
      const centerX = f.c[0] + (u0 + u1) / 2 * f.u[0] + v * f.v[0];
      const centerZ = f.c[1] + (u0 + u1) / 2 * f.u[1] + v * f.v[1];
      if (!owns(enuToLatLon(center, centerX, -centerZ, 0))) return;
      const a = xyz(u0, v - half, height), b = xyz(u1, v - half, height);
      const c = xyz(u1, v + half, height), d = xyz(u0, v + half, height);
      mesh.face([a, b, c, d], [0, 1, 0], ramp);
      if (!vineyard) return;
      const foot = (p: Vec3): Vec3 => [p[0], p[1] - height - 0.1, p[2]];
      mesh.face([foot(a), foot(b), b, a], [-f.v[0], 0, -f.v[1]], ramp);
      mesh.face([foot(d), foot(c), c, d], [f.v[0], 0, f.v[1]], ramp);
      mesh.face([foot(a), foot(d), d, a], [-f.u[0], 0, -f.u[1]], ramp);
      mesh.face([foot(b), foot(c), c, b], [f.u[0], 0, f.u[1]], ramp);
    };
    const uv = projected.map((r) => r.map(([x, z]): LonLat => [
      (x - f.c[0]) * f.u[0] + (z - f.c[1]) * f.u[1],
      (x - f.c[0]) * f.v[0] + (z - f.c[1]) * f.v[1],
    ]));
    for (let i = Math.ceil(f.v0 / spacing); i * spacing < f.v1; i++) {
      const row = i * spacing;
      for (const offset of vineyard ? [0] : [-3, 0, 3]) {
        const v = row + offset;
        const half = vineyard ? 0.43 : 1.1;
        const limits = rowLimits(uv, v);
        const step = (vineyard ? 8 : 17) * scale;
        for (let j = 0; j + 1 < limits.length; j += 2) {
          for (let k = Math.floor(limits[j] / step); k * step < limits[j + 1]; k++) {
            const a = Math.max(limits[j] + half, k * step + 0.12);
            const b = Math.min(limits[j + 1] - half, (k + 1) * step - (vineyard ? 0 : 1.4));
            const palette = vineyard ? vines : beds;
            const shade = palette[Math.abs(i * 131 + k * 13 + offset) % palette.length];
            strip(a, b, v, half, vineyard ? 0.95 : 0.07, shade);
          }
        }
      }
    }
  }
  return { vertices: new Float32Array(mesh.verts), ramps: new Uint32Array(mesh.ramps) };
}
