import { mat4, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import type { Mesh } from '../src/engine/renderer';
import { CloudMirrorView } from '../src/engine/water-view';
import { frustumPlanes } from '../src/world/geometry-bounds';
import { CloudField } from '../src/world/cloud-field';
import { cloudLayers } from '../src/world/clouds';

/** a WebGL2 context that only hands out dummy objects: the field builds tiles without a GPU */
const fakeGl = new Proxy({}, { get: () => () => ({}) }) as unknown as WebGL2RenderingContext;

describe('clouds drift with the wind', () => {
  it('every tile moves by wind × time at its height', () => {
    const at = { lat: 47.26, lon: 11.34 };
    const field = new CloudField(fakeGl, at);
    field.setLayers(cloudLayers({ cloudPct: 50, cloudLowPct: 50, tempC: 10, dewPointC: 2, elevation: 600 }));
    const view = mat4.lookAt(mat4.create(), [0, 2000, 0], [0, 2000, -1], [0, 1, 0]);
    const proj = mat4.perspective(mat4.create(), 1, 1, 1, 1e6);
    for (let i = 0; i < 200; i++) field.update(at, at, view, proj);
    const tiles = (field as unknown as { tiles: Map<string, { offset: Float32Array }> }).tiles;
    const before = new Map([...tiles].map(([k, t]) => [k, [t.offset[0], t.offset[2]]]));
    expect(before.size).toBeGreaterThan(0);
    field.advance(60, () => [10, -5]); // 10 m/s east, 5 m/s south for a minute
    field.update(at, at, view, proj);
    for (const [k, [x, z]] of before) {
      const t = tiles.get(k);
      if (!t) continue;
      expect(t.offset[0] - x).toBeCloseTo(600, 0); // east
      expect(t.offset[2] - z).toBeCloseTo(300, 0); // world z points south
    }
  });
});

describe('cloud altitude', () => {
  const at = { lat: 47.26, lon: 11.34 };

  it('keeps the ground reference when the horizontal grid moves', () => {
    const field = new CloudField(fakeGl, at);
    const newOrigin = { lat: 48, lon: 14 };
    let groundReady = false;
    const heightAt = (lon: number, lat: number) => {
      expect({ lat, lon }).toEqual(at);
      return groundReady ? 600 : undefined;
    };
    expect(field.referenceElevation(heightAt)).toBe(0);
    field.rebase(newOrigin);
    groundReady = true;
    expect(field.origin).toEqual(newOrigin);
    expect(field.referenceElevation(heightAt)).toBe(600);
    expect(field.referenceElevation(() => 2000)).toBe(600);
  });

  it('can place existing layers at their departure heights before drawing', () => {
    const field = new CloudField(fakeGl, at);
    const layersAt = (elevation: number) => cloudLayers({ cloudPct: 100, baseAgl: 500, elevation });
    field.setLayers(layersAt(0));
    const layer = field.current[0];
    field.setLayers(layersAt(600));
    field.snapAltitudes();

    expect(field.current[0]).toBe(layer);
    expect(layer).toMatchObject({ base: 1100, top: 1700 });
    expect(field.easeAltitudes(1 / 60)).toBe(false);
  });

  it('moves the same deck meshes smoothly as the terrain or weather elevation is refined', () => {
    const field = new CloudField(fakeGl, at);
    const view = mat4.lookAt(mat4.create(), [0, 1000, 0], [0, 1000, -1], [0, 1, 0]);
    const proj = mat4.perspective(mat4.create(), 1, 1, 1, 100000);
    const layersAt = (elevation: number) => cloudLayers({ cloudPct: 100, baseAgl: 500, elevation });
    field.setLayers(layersAt(0));
    field.update(at, at, view, proj);
    const tiles = (field as unknown as { tiles: Map<string, { offset: Float32Array }> }).tiles;
    const [key, tile] = [...tiles][0];
    expect(tile.offset[1]).toBe(500);

    field.setLayers(layersAt(600));
    expect(field.current[0].base).toBe(500);
    expect(field.easeAltitudes(1 / 60)).toBe(true);
    expect(field.current[0].base).toBeGreaterThan(500);
    expect(field.current[0].base).toBeLessThan(510);
    field.update(at, at, view, proj);
    expect(tiles.get(key)).toBe(tile);
    expect(tile.offset[1]).toBeCloseTo(field.current[0].base, 3);

    for (let i = 0; i < 1000; i++) field.easeAltitudes(1 / 60);
    expect(field.easeAltitudes(1 / 60)).toBe(false);
    expect(field.current[0]).toMatchObject({ base: 1100, top: 1700 });
    expect(field.density(at, 1200)).toBeGreaterThan(0);
    expect(field.density(at, 800)).toBe(0);
  });
});

describe('reflected clouds', () => {
  it('submits a deck outside the main frustum only when water is in view', () => {
    const at = { lat: 36.64513, lon: 29.12124 };
    const field = new CloudField(fakeGl, at);
    field.setLayers(cloudLayers({ cloudPct: 100, baseAgl: 1200, elevation: 0 }));
    const eye = vec3.fromValues(0, 51, 0);
    const view = mat4.lookAt(mat4.create(), eye, [0, 0, -28], [0, 1, 0]);
    const proj = mat4.perspective(mat4.create(), Math.PI / 3, 16 / 9, 1, 100000);
    for (let i = 0; i < 20; i++) field.update(at, at, view, proj);
    const mirror = new CloudMirrorView();
    mirror.update(view, proj, eye, 0);
    const main = new Set<Mesh>();
    const reflected = new Set<Mesh>();
    const renderer = {
      waterInView: false as boolean, bare: false, underDeck: false,
      finishClouds() {},
      drawWorld(mesh: Mesh) { main.add(mesh); },
      drawCloudMirror(_view, _proj, _eye, _sun, _start, _end, submit) {
        submit(frustumPlanes(mirror.viewProj), mirror.eye, mesh => {
          expect(renderer.underDeck).toBe(true);
          reflected.add(mesh);
        });
      },
    } satisfies Parameters<CloudField['draw']>[0];
    const draw = () => field.draw(renderer, view, proj, eye, vec3.fromValues(0, 1, 0), 1000, 12000);
    draw();
    expect(reflected.size).toBe(0);
    renderer.waterInView = true;
    draw();
    expect([...reflected].some(mesh => !main.has(mesh))).toBe(true);
    expect(renderer.underDeck).toBe(false);
    expect(renderer.bare).toBe(false);
  });
});
