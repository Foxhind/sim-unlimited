import { AIRFIELDS } from './minimap';
import type { FlightConfig } from './menu';
import type { LatLon } from '../world/geodesy';

export interface Departure extends LatLon {
  id: FlightConfig['location'];
  name: string;
}
export const AIRPORTS: Departure[] = AIRFIELDS.map(a => ({ id: a.icao, name: a.name, lat: a.lat, lon: a.lon }));
const KEY = 'sim-unlimited-departures-v1';
const LIMIT = 5;

function valid(value: unknown): value is Departure {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<Departure>;
  return (p.id === 'custom' || AIRPORTS.some(a => a.id === p.id)) && typeof p.name === 'string'
    && typeof p.lat === 'number' && Number.isFinite(p.lat) && Math.abs(p.lat) <= 85
    && typeof p.lon === 'number' && Number.isFinite(p.lon) && Math.abs(p.lon) <= 180;
}

export function sameDeparture(a: Departure, b: Departure): boolean {
  return a.id === b.id && (a.id !== 'custom' || (Math.abs(a.lat - b.lat) < 0.00001 && Math.abs(a.lon - b.lon) < 0.00001));
}

/** The first history entry is the next launch's departure. Airport IDs retain runway-start semantics. */
export class Departures {
  recent: Departure[] = [];
  current: Departure;

  constructor(private config: FlightConfig) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
      if (Array.isArray(saved)) this.recent = saved.filter(valid).slice(0, LIMIT).map(p => AIRPORTS.find(a => a.id === p.id) ?? p);
    } catch { /* Storage can be unavailable in private browsing. */ }
    this.current = this.recent[0] ?? AIRPORTS.find(a => a.id === config.location) ?? AIRPORTS[0];
    this.apply(this.current);
  }

  select(place: Departure): void {
    this.apply(place);
    this.recent = [place, ...this.recent.filter(p => !sameDeparture(p, place))].slice(0, LIMIT);
    try { localStorage.setItem(KEY, JSON.stringify(this.recent)); } catch { /* Keep the session usable. */ }
  }

  private apply(place: Departure): void {
    this.current = place;
    this.config.location = place.id;
    this.config.customPoint = place.id === 'custom' ? { lat: place.lat, lon: place.lon } : null;
  }
}
