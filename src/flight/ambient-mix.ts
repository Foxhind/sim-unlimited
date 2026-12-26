import type { mat4, vec3, vec4 } from 'gl-matrix';
import type { OsmManager } from '../world/osm-manager';
import { SoundField, type OsmSoundMaps, type PlantSoundMaps } from '../world/sound-map';
import { STRUCTURE } from '../world/structure-kinds';
import { CAR_STRIDE } from '../world/traffic';
import { TRAFFIC_HZ } from '../world/traffic-flow';
import type { CarBatch } from '../world/traffic-scene';
import type { Weather } from '../world/weather';
import type { TrafficAircraft } from './air-traffic-types';

export interface ListeningPoint {
  eye: vec3;
  view: mat4;
  velocity: vec3;
  agl: number;
  /** Aircraft state is independent of camera height, particularly in tower view. */
  airborne?: boolean;
  cockpit?: boolean;
  weather?: Weather;
  wetHere: number;
  sunElevationDeg: number;
  /** Mean wind towards east and north, m/s. */
  wind: readonly [number, number];
  chunks: {
    shownDetail: ReadonlySet<string>;
    chunks: ReadonlyMap<string, { offset: vec4; plants?: PlantSoundMaps }>;
  };
  osm?: Pick<OsmManager, 'layers' | 'structures' | 'audibleCars' | 'simSeconds' | 'localHour'> & {
    chunks: ReadonlyMap<string, { offset: vec4; sound?: OsmSoundMaps }>;
  };
  aircraft?: readonly TrafficAircraft[];
}

const unit = (v: number) => Math.max(0, Math.min(1, v));
export const BIRD_RANGE = 185;

/** One moving source, positioned relative to the camera. */
export class PassBy {
  level = 0;
  pan = 0;
  pitch = 1;
  speed = 0;
  prop = false;
  power = 0;
  id = -1;

  place(p: ListeningPoint, x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    const { view, velocity } = p;
    const d = Math.sqrt(x * x + y * y + z * z + 1);
    this.pan = (view[0] * x + view[4] * y + view[8] * z) / d;
    const listener = (velocity[0] * x + velocity[1] * y + velocity[2] * z) / d;
    const source = (vx * x + vy * y + vz * z) / d;
    // Limit extreme ratios during supersonic passes or a camera cut.
    this.pitch = Math.max(0.55, Math.min(1.85, (343 + listener) / Math.max(80, 343 + source)));
  }

  copyCar(other: PassBy): void {
    this.id = other.id;
    this.level = other.level;
    this.speed = other.speed;
    this.pan = other.pan;
    this.pitch = other.pitch;
  }

  planes(p: ListeningPoint, aircraft: readonly TrafficAircraft[]): void {
    const previous = this.id;
    let best = 0;
    for (const ac of aircraft) {
      if (ac.destroyed || ac.phase === 'parked' || ac.distM >= 3000) continue;
      const prop = ac.role === 'ga' || ac.role === 'warbird' || ac.role === 'regional';
      const range = prop ? 120 : 310;
      const level = (0.2 + ac.throttle) * (1 - ac.distM / 3000) / Math.sqrt(1 + (ac.distM / range) ** 2);
      const score = level * (ac.id === previous ? 1.25 : 1);
      if (score <= best) continue;
      best = score;
      this.id = ac.id;
      this.level = level;
      this.power = ac.throttle;
      this.prop = prop;
      this.place(p, ac.pos[0] - p.eye[0], ac.pos[1] - p.eye[1], ac.pos[2] - p.eye[2], ac.vel[0], ac.vel[1], ac.vel[2]);
    }
  }
}

export class AmbientMix {
  readonly trees = new SoundField(105);
  readonly grass = new SoundField(55);
  readonly city = new SoundField(330);
  readonly birds = new SoundField(BIRD_RANGE);
  readonly cars = Array.from({ length: 6 }, () => new PassBy());
  /** Power and energy-weighted stereo position of the diffuse traffic bed. */
  roadPower = 0;
  roadPan = 0;
  private readonly picks = this.cars.map(() => Object.assign(new PassBy(), { score: 0 }));
  readonly plane = new PassBy();
  ground = 0;
  breeze = 0;
  windPan = 0;
  rain = 0;
  rainLevel = 0;
  dropLevel = 0;

  private mixCars(p: ListeningPoint, batch: CarBatch, seconds: number): void {
    const tick = seconds * TRAFFIC_HZ, t = tick - Math.floor(tick);
    const { rows, count } = batch;
    // Keep the strongest passes in one scan, with a small bias for voices already playing.
    for (const pick of this.picks) pick.score = 0;
    for (let i = 0; i < count * CAR_STRIDE; i += CAR_STRIDE) {
      const x = rows[i] - p.eye[0], z = rows[i + 2] - p.eye[2];
      // The renderer keeps an 85 m margin even outside the frustum.
      if (x * x + z * z > 90 ** 2) continue;
      const start = rows[i + 3], span = rows[i + 7] - start;
      if (span <= 0 || t < start || t >= rows[i + 7]) continue;
      const u = (t - start) / span, k = rows[i + 19], f = u + k * u * (u - 1);
      const dx = rows[i + 4] - rows[i], dy = rows[i + 5] - rows[i + 1], dz = rows[i + 6] - rows[i + 2];
      const rx = x + dx * f, ry = rows[i + 1] + 0.6 - p.eye[1] + dy * f, rz = z + dz * f;
      const d2 = rx * rx + ry * ry + rz * rz;
      if (d2 >= 80 ** 2) continue;
      const rate = TRAFFIC_HZ * (1 + k * (2 * u - 1)) / span;
      const speed = Math.sqrt(dx * dx + dy * dy + dz * dz) * rate;
      const id = rows[i + 11] & 65535;
      const fade = 1 - d2 / 80 ** 2;
      // Every moving vehicle contributes to the wider road sound, even outside the
      // six direct voices. The bed falls off over 30 m, the direct passes over 7 m.
      const rolling = unit(speed / 17) * fade;
      const power = 0.1 * rolling * rolling / (1 + d2 / 30 ** 2);
      this.roadPower += power;
      this.roadPan += power * (p.view[0] * rx + p.view[4] * ry + p.view[8] * rz) / Math.sqrt(1 + d2);
      const level = (0.18 * fade + rolling) / Math.sqrt(1 + d2 / 7 ** 2);
      let weakest = this.picks[0], retained = false;
      for (let j = 0; j < this.cars.length; j++) {
        if (this.cars[j].id === id) retained = true;
        if (this.picks[j].score < weakest.score) weakest = this.picks[j];
      }
      const score = level * (retained ? 1.25 : 1);
      if (score <= weakest.score) continue;
      weakest.score = score;
      weakest.level = level;
      weakest.id = id;
      weakest.speed = speed;
      weakest.place(p, rx, ry, rz, dx * rate, dy * rate, dz * rate);
    }

    if (this.roadPower) this.roadPan /= this.roadPower;

    // Appearance persists across lane changes. Match it before filling vacant slots so
    // crossing cars keep their own oscillators even when the draw order changes.
    for (const car of this.cars) {
      for (const pick of this.picks) {
        if (pick.score && pick.id === car.id) {
          car.copyCar(pick);
          pick.score = 0;
          break;
        }
      }
    }
    let slot = 0;
    for (const pick of this.picks) {
      if (!pick.score) continue;
      while (this.cars[slot].level) slot++;
      this.cars[slot++].copyCar(pick);
    }
  }

  update(p: ListeningPoint, t: number): void {
    const { eye, agl, wind, view, weather, chunks, osm } = p;
    const gust = 0.5 + 0.3 * Math.sin(t * 0.83) + 0.2 * Math.sin(t * 1.61);
    const extra = weather ? Math.max(0, weather.gustMs - weather.windMs) : 0;
    const speed = Math.hypot(wind[0], wind[1]);
    const windMs = speed + gust * extra;
    // Keep a faint air bed in calm weather. Only actual wind moves vegetation.
    this.breeze = Math.max(0.05, unit(windMs / 17) ** 0.7);
    this.windPan = (wind[1] * view[8] - wind[0] * view[0]) / (speed + 2);
    this.rain = weather?.precipKind === 'rain' ? p.wetHere * Math.sqrt(unit((weather.precipMmH ?? 0) / 12)) : 0;
    // Cabin attenuation must not change the weather driving birdsong or drop timing.
    this.rainLevel = this.rain * (p.cockpit ? 0.5 : 1);
    this.dropLevel = p.airborne ? 0 : this.rainLevel;

    this.trees.reset();
    this.grass.reset();
    this.city.reset();
    this.birds.reset();
    this.roadPower = this.roadPan = 0;
    this.plane.level = 0;
    for (const car of this.cars) {
      if (!car.level) car.id = -1;
      car.level = 0;
    }
    const fade = unit((500 - agl) / 200);
    this.ground = fade * fade * (3 - 2 * fade);
    if (!this.ground) return;

    const daylight = unit((p.sunElevationDeg + 5) / 9);
    const birds = osm?.layers.trees && agl < 120 && daylight > 0;
    for (const key of chunks.shownDetail) {
      const terrain = chunks.chunks.get(key);
      if (terrain?.plants) {
        if (agl < 90) this.grass.sample(terrain.plants.grass, terrain.offset, eye, view);
        if (birds) this.birds.sample(terrain.plants.woodland, terrain.offset, eye, view);
      }
      const tile = osm?.chunks.get(key);
      if (!tile?.sound || !osm) continue;
      if (birds) this.birds.sample(tile.sound.woodland, tile.offset, eye, view);
      if (osm.layers.areas && agl < 90) this.grass.sample(tile.sound.grass, tile.offset, eye, view);
      if (osm.layers.trees && agl < 200) this.trees.sample(tile.sound.trees, tile.offset, eye, view);
      if (osm.structures & (1 << STRUCTURE.BUILDING)) this.city.sample(tile.sound.buildings, tile.offset, eye, view);
    }
    // Forest edges carry in still air, even when there is no leaf rustle.
    const shelter = (1 - 0.85 * this.rain) * (1 - unit(windMs / 18) ** 2);
    this.birds.finish(1.6, daylight * shelter * unit(1 - agl / 120) ** 2);
    const hour = osm?.localHour ?? 12;
    const activity = 0.42 + 0.58 * unit(Math.min(hour - 5, 24 - hour) / 3);
    this.city.finish(4, activity / (1 + agl / 230));
    // Only physical wind and gusts move vegetation. Keep the canopy audible over the city.
    const rustle = Math.sqrt(unit(windMs / 16));
    this.trees.finish(3, rustle * unit(1 - agl / 200) ** 3);
    if (!this.city.level) this.grass.finish(1, rustle * unit(1 - agl / 90) ** 3);
    const cars = osm?.audibleCars;
    if (cars && agl < 100) this.mixCars(p, cars, osm.simSeconds);
    if (p.aircraft) this.plane.planes(p, p.aircraft);
  }
}
