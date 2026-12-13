import { colourOf } from '../engine/palette';
import { FUEL_SITE_TAG } from './building-amenities';
import { isCanopy } from './building-mesher';
import { SolidMesh } from './crane-mesher';
import { dockFrame } from './dock-mesher';
import { enuToLatLon, latLonToEnu, tileCenter, type Tile } from './geodesy';
import { signedOutlineDistance } from './level-outline';
import type { LonLat, OsmBuilding } from './osm-types';
import type { HeightSampler } from './terrain-source';

export function buildFuelPumps(tile: Tile, buildings: ReadonlyArray<OsmBuilding>, ground: HeightSampler) {
  const center = tileCenter(tile);
  const mesh = new SolidMesh();
  const island = colourOf([155, 147, 135]), cabinet = colourOf([207, 211, 211]), face = colourOf([55, 70, 72]);
  for (const { rings, tags } of buildings) {
    if (!isCanopy(tags) || !(tags[FUEL_SITE_TAG] || tags.amenity === 'fuel') || !rings[0] || rings[0].length < 4) continue;
    const projected = rings.map((ring) => ring.map(([lon, lat]): LonLat => {
      const [x, n] = latLonToEnu(center, lat, lon, 0);
      return [x, -n];
    }));
    const f = dockFrame(projected[0]);
    const length = f.u1 - f.u0;
    const across = (f.v0 + f.v1) / 2;
    const count = Math.max(1, Math.min(8, Math.floor(length / 5.5)));
    for (let i = 0; i < count; i++) {
      const u = f.u0 + length * (i + 0.5) / count;
      const x = f.c[0] + u * f.u[0] + across * f.v[0];
      const z = f.c[1] + u * f.u[1] + across * f.v[1];
      if (signedOutlineDistance(projected, x, z) > -1.2) continue;
      const { lon, lat } = enuToLatLon(center, x, -z, 0);
      const y = ground(lon, lat);
      mesh.block(x, z, f.u[0], f.u[1], 2.2, 0.85, y - 0.1, y + 0.13, island);
      mesh.block(x, z, f.u[0], f.u[1], 0.8, 0.55, y + 0.13, y + 1.25, cabinet);
      mesh.block(x, z, f.u[0], f.u[1], 0.86, 0.61, y + 1.02, y + 1.27, face);
    }
  }
  return { vertices: new Float32Array(mesh.verts), ramps: new Uint32Array(mesh.ramps) };
}
