import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AIRPORTS, Departures, type Departure } from '../src/ui/departures';
import type { FlightConfig } from '../src/ui/menu';

const config = (): FlightConfig => ({
  aircraft: 'su27', insignia: '', loadout: '', location: 'LOWI', customPoint: null,
  startMode: 'air', timeAccel: 1, timeOfDay: 'real', weather: 'real',
});
const point = (lat: number): Departure => ({ id: 'custom', lat, lon: 15, name: 'Home' });
let saved: string | null;
beforeEach(() => {
  saved = null;
  vi.stubGlobal('localStorage', { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } });
});
afterEach(() => vi.unstubAllGlobals());

it('restores named places and keeps preset runway starts tied to their airport', () => {
  const first = new Departures(config());
  first.select(point(45));
  const next = config();
  const places = new Departures(next);
  expect(places.current).toEqual(point(45));
  expect(next.customPoint).toEqual({ lat: 45, lon: 15 });
  places.select(AIRPORTS[0]);
  const restored = config();
  expect(new Departures(restored).recent).toEqual([AIRPORTS[0], point(45)]);
  expect(restored).toMatchObject({ location: 'LTBS', customPoint: null });
});

it('moves repeat selections to the front and keeps the five most recent places', () => {
  const places = new Departures(config());
  for (let i = 1; i <= 6; i++) places.select(point(i));
  places.select(point(3.000001));
  expect(new Departures(config()).recent.map(p => p.lat)).toEqual([3.000001, 6, 5, 4, 2]);
});

it('opens the default airport with damaged storage and supports session-only selections', () => {
  saved = 'broken';
  const places = new Departures(config());
  expect(places.current.id).toBe('LOWI');
  vi.stubGlobal('localStorage', { setItem: () => { throw Error('Storage unavailable'); } });
  places.select(point(3));
  expect(places.current).toEqual(point(3));
});
