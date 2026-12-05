import { latLonToEnu, type LatLon } from './geodesy';
import { MapFeatureSource } from './map-features';
import { PmtilesOsm } from './osm-pmtiles';

export const CLOUD_GLOW_SOURCES = 12;
const REACH_M = 24000;
const REFRESH_MS = 500;
const SETTLEMENT = {
  city: { radius: 15000, intensity: 0.48 },
  town: { radius: 4500, intensity: 0.32 },
  village: { radius: 1300, intensity: 0.17 },
} as const;

/** The strongest nearby settlement lights, in the terrain's world frame. */
export class CloudGlow {
  readonly sources = new Float32Array(CLOUD_GLOW_SOURCES * 4);
  count = 0;
  ground = 0;
  private origin?: LatLon;
  private nextUpdate = 0;
  private readonly places: MapFeatureSource;

  constructor() {
    const archives = new PmtilesOsm();
    this.places = new MapFeatureSource((box) => archives.placesUrls(box));
  }

  update(enabled: boolean, at: LatLon, origin: LatLon, ground: number, now: number): void {
    this.ground = ground;
    if (!enabled) {
      this.count = 0;
      this.nextUpdate = 0;
      return;
    }
    if (this.origin?.lat === origin.lat && this.origin.lon === origin.lon && now < this.nextUpdate) return;
    this.origin = origin;
    this.nextUpdate = now + REFRESH_MS;
    const degreesLat = REACH_M / 111195;
    const degreesLon = degreesLat / Math.max(0.01, Math.cos(at.lat * Math.PI / 180));
    const box = { west: at.lon - degreesLon, east: at.lon + degreesLon, south: at.lat - degreesLat, north: at.lat + degreesLat };
    // The vector archives use longitudes in [-180, 180]. Query the full strip across the seam.
    if (box.west < -180 || box.east > 180) { box.west = -180; box.east = 180; }
    const lights = [];
    const seen = new Set<string>();
    for (const place of this.places.features(box, 'local')) {
      if (place.kind !== 'city' && place.kind !== 'town' && place.kind !== 'village') continue;
      if (Math.abs(((place.lon - at.lon + 540) % 360) - 180) > degreesLon) continue;
      const key = `${place.lat},${place.lon}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const { radius, intensity } = SETTLEMENT[place.kind];
      const [e, n] = latLonToEnu(at, place.lat, place.lon, 0);
      const distance = Math.hypot(e, n);
      if (distance > REACH_M) continue;
      const [x, north] = latLonToEnu(origin, place.lat, place.lon, 0);
      lights.push({ x, z: -north, radius, intensity, score: distance / radius });
    }
    lights.sort((a, b) => a.score - b.score);
    this.count = Math.min(CLOUD_GLOW_SOURCES, lights.length);
    for (let i = 0; i < this.count; i++) {
      const { x, z, radius, intensity } = lights[i];
      this.sources.set([x, z, radius, intensity], i * 4);
    }
  }
}
