import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphicsPreferences } from '../src/ui/graphics-settings';

const storage = new Map<string, string>();
const hardware = (hardwareConcurrency: number, deviceMemory?: number) => ({ hardwareConcurrency, deviceMemory });

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

describe('graphics preferences', () => {
  it('uses device defaults based on logical cores and available memory', () => {
    const full = new GraphicsPreferences(hardware(8, 8));
    expect(full.options).toEqual({ detail: 'auto', shadows: true, complexClouds: true, trafficDensity: 1, treeDensity: 1 });
    for (const device of [hardware(4, 16), hardware(12, 4)]) {
      const limited = new GraphicsPreferences(device);
      expect(limited.constrainedDevice).toBe(true);
      expect(limited.options).toEqual({ detail: 'auto', shadows: false, complexClouds: false, trafficDensity: 0.5, treeDensity: 0.5 });
    }
  });

  it('uses device-local video memory when the browser exposes heaps', async () => {
    vi.stubGlobal('GPUHeapProperty', { DEVICE_LOCAL: 1 });
    const nav = {
      ...hardware(12, 16),
      gpu: { requestAdapter: async () => ({ info: { memoryHeaps: [{ size: 2 ** 30, properties: 1 }, { size: 16 * 2 ** 30, properties: 2 }] } }) },
    };
    const prefs = new GraphicsPreferences(nav);
    prefs.change({ shadows: true });
    prefs.connect(() => undefined);
    await vi.waitFor(() => expect(prefs.constrainedDevice).toBe(true));
    expect(prefs.options).toMatchObject({ shadows: true, complexClouds: false, trafficDensity: 0.5 });
  });

  it('restores shared manual choices and lets the device reset them', () => {
    const game = new GraphicsPreferences(hardware(8));
    game.change({ detail: 'mediumHigh', shadows: false, complexClouds: false, trafficDensity: 0, treeDensity: 2.25 });
    const relief = new GraphicsPreferences(hardware(8));
    expect(relief.options).toEqual(game.options);
    expect(relief.options.detail).toBe('mediumHigh');
    relief.change({ trafficDensity: NaN, treeDensity: 50 });
    expect(relief.options).toMatchObject({ trafficDensity: 0, treeDensity: 8 });
    relief.reset();
    expect(new GraphicsPreferences(hardware(8)).options).toEqual(relief.options);
    expect(relief.options).toMatchObject({ detail: 'auto', shadows: true, complexClouds: true, trafficDensity: 1, treeDensity: 1 });
  });

  it('migrates the old range and Relief densities only until shared choices exist', () => {
    storage.set('sim-unlimited-settings', JSON.stringify({ detail: 'phone' }));
    storage.set('relief.display', JSON.stringify({ trafficDensity: 0, treeDensity: 1 }));
    const prefs = new GraphicsPreferences(hardware(4));
    expect(prefs.options).toMatchObject({ detail: 'reduced', treeDensity: 0.5, trafficDensity: 0 });
    prefs.reset();
    expect(new GraphicsPreferences(hardware(4)).options).toMatchObject({ detail: 'auto', trafficDensity: 0.5 });
  });
});
