import { mat4, vec3, vec4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { VEGETATION } from '../src/engine/grass';
import { roadEngineIndex } from '../src/flight/road-engines';
import { AmbientMix, type ListeningPoint } from '../src/flight/ambient-mix';
import { BirdPerch } from '../src/flight/birdsong';
import type { TrafficAircraft } from '../src/flight/air-traffic-types';
import { addCover, plantCover, soundMap, SoundField } from '../src/world/sound-map';
import { CAR_STRIDE } from '../src/world/traffic';
import { CarBatch } from '../src/world/traffic-scene';
import { applyPreset } from '../src/world/weather-preset';

function listener(): ListeningPoint {
  return {
    eye: vec3.fromValues(0, 1002, 0), view: mat4.create(), velocity: vec3.create(), agl: 2,
    wind: [5, 0], wetHere: 1, sunElevationDeg: 30, weather: applyPreset(undefined, 'rain', { lat: 47, lon: 11 }, 0),
    chunks: { shownDetail: new Set(), chunks: new Map() },
  };
}

function neighbourhood(): NonNullable<ListeningPoint['osm']> {
  return {
    chunks: new Map(), layers: { trees: true, areas: true, lights: true, props: true, roads: true, water: true },
    structures: 1, localHour: 12, simSeconds: 0, audibleCars: undefined,
  };
}

function plane(): TrafficAircraft {
  return {
    id: 1, pos: vec3.fromValues(120, 1002, 0), vel: vec3.fromValues(-100, 0, 0),
    distM: 120, role: 'heavy', phase: 'approach', throttle: 0.65, destroyed: false,
  } as TrafficAircraft;
}

describe('camera ambience', () => {
  it('fades the local mix by AGL while wind and weather continue above 500 m', () => {
    const p = listener(), m = new AmbientMix();
    p.aircraft = [plane()];
    m.update(p, 0);
    expect(m.ground).toBe(1);
    expect(m.plane.level).toBeGreaterThan(0);
    const rain = m.rain;
    expect(rain).toBeGreaterThan(0);
    p.agl = 400;
    m.update(p, 0);
    expect(m.ground).toBeCloseTo(0.5);
    for (const height of [500, 1200]) {
      p.agl = height;
      m.update(p, 0);
      expect(m.ground).toBe(0);
      expect(m.plane.level).toBe(0);
      expect(m.breeze).toBeGreaterThan(0);
      expect(m.rain).toBe(rain);
    }
    p.wetHere = 0;
    m.update(p, 0);
    expect(m.rain).toBe(0);
    p.wetHere = 1;
    p.weather = applyPreset(undefined, 'snow', { lat: 47, lon: 11 }, 0);
    m.update(p, 0);
    expect(m.rain).toBe(0);
  });

  it('mutes impacts by aircraft state and attenuates cockpit rain independently of camera height', () => {
    const p = listener(), m = new AmbientMix();
    m.update(p, 0);
    const rain = m.rain;
    expect(rain).toBeGreaterThan(0);
    expect(m.rainLevel).toBe(rain);
    expect(m.dropLevel).toBe(rain);
    p.airborne = true;
    for (const agl of [2, 800]) {
      p.agl = agl;
      for (const cockpit of [false, true]) {
        p.cockpit = cockpit;
        m.update(p, 1);
        expect(m.rain).toBe(rain);
        expect(m.rainLevel).toBe(cockpit ? rain / 2 : rain);
        expect(m.dropLevel).toBe(0);
      }
    }
    p.airborne = false;
    p.agl = 2;
    m.update(p, 2);
    expect(m.dropLevel).toBe(rain / 2);
    p.cockpit = false;
    m.update(p, 3);
    expect(m.dropLevel).toBe(rain);
  });

  it('uses camera orientation and relative radial speed, ignoring parked and destroyed traffic', () => {
    const p = listener(), m = new AmbientMix(), ac = plane();
    p.aircraft = [ac];
    m.update(p, 0);
    expect(m.plane.pan).toBeGreaterThan(0.99);
    expect(m.plane.pitch).toBeGreaterThan(1);
    expect(m.windPan).toBeLessThan(0);
    mat4.rotateY(p.view, p.view, Math.PI);
    vec3.copy(p.velocity, ac.vel);
    m.update(p, 0);
    expect(m.plane.pan).toBeLessThan(-0.99);
    expect(m.plane.pitch).toBeCloseTo(1);
    expect(m.windPan).toBeGreaterThan(0);
    ac.vel[0] = 100;
    m.update(p, 0);
    expect(m.plane.pitch).toBeLessThan(1);
    ac.destroyed = true;
    m.update(p, 0);
    expect(m.plane.level).toBe(0);
    ac.destroyed = false;
    ac.phase = 'parked';
    m.update(p, 0);
    expect(m.plane.level).toBe(0);
  });

  it('follows local cover, layer toggles and the quieter city at night', () => {
    const p = listener(), m = new AmbientMix(), offset = vec4.create();
    const cover = soundMap(1024).fill(255);
    p.chunks = { shownDetail: new Set(['here']), chunks: new Map([['here', { offset, plants: { grass: cover } }]]) };
    const sound = { trees: cover, buildings: cover };
    p.osm = { ...neighbourhood(), chunks: new Map([['here', { offset, sound }]]) };
    m.update(p, 0);
    const day = m.city.level;
    expect(day).toBeGreaterThan(0.9);
    expect(m.grass.level).toBe(0);
    expect(m.trees.level).toBeGreaterThan(0);
    p.osm.localHour = 3;
    p.osm.layers.trees = false;
    m.update(p, 0);
    expect(m.trees.level).toBe(0);
    expect(m.city.level).toBeLessThan(day);
    expect(m.city.level).toBeGreaterThan(0);
    expect(m.grass.level).toBe(0);
    p.osm.structures = 0;
    m.update(p, 0);
    expect(m.city.level).toBe(0);
    expect(m.grass.level).toBeGreaterThan(0);
    p.eye[0] += 1200;
    m.update(p, 0);
    expect(m.city.level).toBe(0);
    expect(m.grass.level).toBe(0);
  });

  it('keeps a faint breeze under the city without rustling vegetation in calm weather', () => {
    const p = listener(), m = new AmbientMix(), offset = vec4.create();
    const cover = soundMap(512).fill(30);
    p.weather = applyPreset(undefined, 'clear', { lat: 36.66854, lon: 29.13575 }, 0);
    p.wind = [0, 0];
    p.agl = 10;
    p.chunks = { shownDetail: new Set(['here']), chunks: new Map([['here', { offset, plants: { grass: cover } }]]) };
    p.osm = { ...neighbourhood(), chunks: new Map([['here', { offset, sound: { buildings: cover, trees: cover } }]]) };
    for (const t of [0, 1, 5, 12]) {
      m.update(p, t);
      expect(m.city.level).toBeGreaterThan(0);
      expect(m.breeze).toBeCloseTo(0.05);
      expect(m.trees.level).toBe(0);
      expect(m.grass.level).toBe(0);
    }
  });

  it('keeps vegetation quiet in calm air and steady in constant wind, with more rustle in gusts', () => {
    const p = listener(), m = new AmbientMix(), offset = vec4.create();
    const cover = soundMap(256).fill(255);
    p.chunks = { shownDetail: new Set(['here']), chunks: new Map([['here', { offset, plants: { grass: cover } }]]) };
    p.osm = { ...neighbourhood(), chunks: new Map([['here', { offset, sound: { trees: cover } }]]) };
    p.wind = [0, 0];
    m.update(p, 1);
    expect(m.grass.level).toBe(0);
    expect(m.trees.level).toBe(0);
    p.wind = [3, 4];
    m.update(p, 0);
    const grass = m.grass.level, trees = m.trees.level;
    expect(grass).toBeGreaterThan(0);
    expect(trees).toBeGreaterThan(0);
    m.update(p, 2);
    expect(m.grass.level).toBe(grass);
    expect(m.trees.level).toBe(trees);
    p.weather = { ...p.weather!, windMs: 5, gustMs: 12 };
    m.update(p, 1);
    expect(m.grass.level).toBeGreaterThan(grass);
    expect(m.trees.level).toBeGreaterThan(trees);
    p.wind = [12, 0];
    p.weather = undefined;
    m.update(p, 0);
    expect(m.grass.level).toBeGreaterThan(grass);
    expect(m.trees.level).toBeGreaterThan(trees);
  });

  it('matches the rendered vehicle class and keeps its engine when lighting changes', () => {
    const variants = (typeByte: number) => {
      const result = new Set<number>();
      for (let paint = 0; paint < 256; paint++) {
        const appearance = paint * 256 + typeByte;
        const index = roadEngineIndex(appearance);
        expect(roadEngineIndex(appearance + 7 * 65536)).toBe(index);
        result.add(index);
      }
      return [...result].sort();
    };
    expect(variants(12)).toEqual([6, 7]);
    expect(variants(36)).toEqual([4, 5]);
    expect(variants(200)).toEqual([0, 1, 2, 3]);
  });

  it('carries birdsong beyond a sunlit forest edge, even in calm air', () => {
    const p = listener(), m = new AmbientMix();
    const woodland = soundMap(512).fill(255);
    p.chunks = { shownDetail: new Set(['wood']), chunks: new Map([['wood', { offset: vec4.create(), plants: { woodland } }]]) };
    p.osm = neighbourhood();
    p.wind = [0, 0];
    p.weather = undefined;
    m.update(p, 0);
    const inside = m.birds.level;
    expect(inside).toBeGreaterThan(0.9);
    p.eye[0] = 305;
    m.update(p, 0);
    const edge = m.birds.level;
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(inside);
    expect(m.birds.pan).toBeLessThan(0);
    p.weather = applyPreset(undefined, 'storm', { lat: 47, lon: 11 }, 0);
    m.update(p, 0);
    expect(m.birds.level).toBeLessThan(edge);
    p.sunElevationDeg = -10;
    m.update(p, 0);
    expect(m.birds.level).toBe(0);
    p.sunElevationDeg = 25;
    p.agl = 120;
    m.update(p, 0);
    expect(m.birds.level).toBe(0);
    p.agl = 2;
    p.eye[0] = 500;
    m.update(p, 0);
    expect(m.birds.level).toBe(0);
  });

  it('keeps a call in the chosen tree cell across turns, movement and origin changes', () => {
    const p = listener(), perch = new BirdPerch();
    const offset = vec4.fromValues(0, 0, 0, Math.PI / 2);
    const sound = { trees: soundMap(512) };
    addCover(sound.trees, -10, -20, 50);
    p.chunks = { shownDetail: new Set(['here']), chunks: new Map() };
    p.osm = { ...neighbourhood(), chunks: new Map([['here', { offset, sound }]]) };
    expect(perch.pick(p)).toBe(true);
    const near = perch.locate(p);
    const { x, y, z } = perch;
    expect(near).toBeGreaterThan(0.6);
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(32);
    expect(y).toBeGreaterThanOrEqual(3);
    expect(y).toBeLessThanOrEqual(8);
    expect(z).toBeGreaterThan(-32);
    expect(z).toBeLessThan(0);
    mat4.rotateY(p.view, p.view, Math.PI);
    p.eye[0] = offset[0] = 7000;
    expect(perch.locate(p)).toBeCloseTo(near);
    expect(perch.x).toBeCloseTo(-x);
    expect(perch.z).toBeCloseTo(-z);
    p.eye[0] -= 80;
    expect(perch.locate(p)).toBeLessThan(near / 2);
    p.eye[0] -= 100;
    expect(perch.locate(p)).toBe(0);
    p.eye[0] = 7000;
    p.chunks.shownDetail = new Set();
    expect(perch.locate(p)).toBe(0);
  });

  it('never substitutes the camera for a missing, disabled or distant tree', () => {
    const p = listener(), perch = new BirdPerch(), offset = vec4.create();
    const sound = { trees: soundMap(512) };
    addCover(sound.trees, 0, 220, 50);
    p.chunks = { shownDetail: new Set(['here']), chunks: new Map() };
    p.osm = { ...neighbourhood(), chunks: new Map([['here', { offset, sound }]]) };
    expect(perch.pick(p)).toBe(false);
    addCover(sound.trees, 0, 10, 50);
    p.osm.layers.trees = false;
    expect(perch.pick(p)).toBe(false);
    p.osm.layers.trees = true;
    expect(perch.pick(p)).toBe(true);
    p.osm = undefined;
    expect(perch.locate(p)).toBe(0);
    expect(perch.pick(p)).toBe(false);
  });

  it('keeps separate voices and Doppler shifts when cars cross and the batch is reordered', () => {
    const p = listener(), m = new AmbientMix(), batch = new CarBatch();
    const left = batch.reserve(), right = batch.reserve();
    const east = [-3, 1000, -2, 0, 3, 1000, -2, 1, 1, 0, 0, 122];
    const west = [2, 1000, -5, 0, -2, 1000, -5, 1, -1, 0, 0, 141];
    batch.rows.set(east, left);
    batch.rows.set(west, right);
    p.osm = { ...neighbourhood(), audibleCars: batch };
    m.update(p, 0);
    const [a, b] = m.cars;
    expect(a.pan).toBeLessThan(0);
    expect(b.pan).toBeGreaterThan(0);
    expect(a.pitch).not.toBe(b.pitch);
    const pitchA = a.pitch, pitchB = b.pitch;
    batch.rows.set(west, left);
    batch.rows.set(east, right);
    p.osm.simSeconds = 0.22;
    m.update(p, 0);
    expect(a.speed).toBe(24);
    expect(b.speed).toBe(16);
    expect(a.pan).toBeGreaterThan(0);
    expect(b.pan).toBeLessThan(0);
    expect(a.pitch).toBeLessThan(pitchA);
    expect(b.pitch).toBeLessThan(pitchB);
    batch.count = 1;
    m.update(p, 0);
    expect(a.level).toBe(0);
    expect(b.level).toBeGreaterThan(0);
  });

  it('keeps the six strongest cars in dense traffic and mutes them all at altitude', () => {
    const p = listener(), m = new AmbientMix(), batch = new CarBatch();
    for (let id = 10; id > 0; id--) {
      const at = batch.reserve();
      batch.rows.set([id * 6, 1000, 0, 0, id * 6 + 4, 1000, 0, 1, 1, 0, 0, id], at);
    }
    p.osm = { ...neighbourhood(), audibleCars: batch };
    m.update(p, 0);
    expect(m.cars.filter(c => c.level > 0).map(c => c.id).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    const all = m.roadPower;
    batch.rows.copyWithin(0, 4 * CAR_STRIDE, 10 * CAR_STRIDE);
    batch.count = 6;
    m.update(p, 0);
    expect(m.roadPower).toBeGreaterThan(0);
    expect(m.roadPower).toBeLessThan(all);
    p.agl = 500;
    m.update(p, 0);
    expect(m.cars.every(c => c.level === 0)).toBe(true);
    expect(m.roadPower).toBe(0);
    expect(m.roadPan).toBe(0);
  });

  it('pans the rolling bed with the camera, leaving only the motor at a stop', () => {
    const p = listener(), m = new AmbientMix(), batch = new CarBatch();
    batch.reserve();
    batch.rows.set([12, 1000, 0, 0, 18, 1000, 0, 1, 1, 0, 0, 177]);
    p.osm = { ...neighbourhood(), audibleCars: batch };
    m.update(p, 0);
    const power = m.roadPower;
    expect(power).toBeGreaterThan(0);
    expect(m.roadPan).toBeGreaterThan(0.9);
    mat4.rotateY(p.view, p.view, Math.PI);
    m.update(p, 1);
    expect(m.roadPan).toBeLessThan(-0.9);
    expect(m.roadPower).toBeCloseTo(power);
    batch.rows[4] = 13;
    m.update(p, 2);
    expect(m.roadPower).toBeLessThan(power);
    batch.rows[4] = 12;
    m.update(p, 3);
    expect(m.cars[0].level).toBeGreaterThan(0);
    expect(m.roadPower).toBe(0);
    expect(m.roadPan).toBe(0);
  });

  it('interpolates only the live part of a passing car and clears it when roads disappear', () => {
    const p = listener(), m = new AmbientMix(), batch = new CarBatch();
    batch.reserve();
    batch.rows.set([-2, 1000, -1, 0.25, 2, 1000, -1, 0.75, 1, 0, 0, 127]);
    p.osm = { ...neighbourhood(), audibleCars: batch };
    m.update(p, 0);
    expect(m.cars[0].level).toBe(0);
    p.osm.simSeconds = 0.08;
    m.update(p, 0);
    expect(m.roadPower).toBeGreaterThan(0);
    expect(m.cars[0].level).toBeGreaterThan(0);
    expect(m.cars[0].speed).toBeCloseTo(32);
    expect(m.cars[0].pan).toBeLessThan(0);
    const approaching = m.cars[0].pitch;
    p.osm.simSeconds = 0.17;
    m.update(p, 0);
    expect(m.cars[0].pan).toBeGreaterThan(0);
    expect(m.cars[0].pitch).toBeLessThan(approaching);
    p.osm = undefined;
    m.update(p, 0);
    expect(m.cars[0].level).toBe(0);
    expect(m.roadPower).toBe(0);
    expect(m.roadPan).toBe(0);
  });
});

describe('local sound fields', () => {
  it('measures planted triangle area and saturates overlapping cover', () => {
    const vertices = new Float32Array([0, 50, 0, 0, 1, 0, 32, 52, 0, 0, 1, 0, 0, 50, 32, 0, 1, 0]);
    const indices = new Uint32Array([0, 1, 2]);
    const lawn = plantCover(64, vertices.buffer, indices, new Uint8Array(3).fill(VEGETATION.grass).buffer);
    expect(lawn.woodland).toBeUndefined();
    const forest = plantCover(64, vertices.buffer, indices, new Uint8Array(3).fill(VEGETATION.woodland).buffer);
    expect(forest.woodland?.[3]).toBe(128);
    const map = lawn.grass!;
    expect([...map]).toEqual([0, 0, 0, 128]);
    addCover(map, 12, 8, 1024);
    expect(map[3]).toBe(255);
  });

  it('keeps source direction across tile rotations and floating origin changes', () => {
    const p = listener(), f = new SoundField(105), map = soundMap(160);
    addCover(map, 32, 0, 512);
    f.sample(map, vec4.create(), p.eye, p.view);
    f.finish(1, 1);
    const level = f.level, pan = f.pan;
    expect(level).toBeGreaterThan(0);
    expect(pan).toBeGreaterThan(0);
    f.reset();
    p.eye[0] += 7000;
    f.sample(map, vec4.fromValues(7000, 0, 0, Math.PI), p.eye, p.view);
    f.finish(1, 1);
    expect(f.level).toBeCloseTo(level);
    expect(f.pan).toBeCloseTo(-pan);
    f.reset();
    f.sample(map, vec4.create(), p.eye, p.view);
    f.finish(1, 1);
    expect(f.level).toBe(0);
  });
});
