/**
 * Live weather at the aircraft from Open-Meteo (https://open-meteo.com): free, no API key, CORS
 * enabled, data under CC BY 4.0. Only the current conditions are asked for: temperature and dew point
 * at 2 m, total cloud cover and the cover of each layer, wind at 10 m, precipitation, the WMO weather
 * code and the visibility; and from its Air Quality API (CAMS) the aerosol optical depth, the haze
 * in the air (haze.ts). The clouds and the dew point shape the cloud layers (clouds.ts); rain,
 * snow and thunderstorms come from the precipitation and the code (precipitation.ts, lightning.ts).
 * Snow and ice on the ground follow the climate, not the weather (palette.ts CLIMATE).
 */
import type { LatLon } from './geodesy';
import type { AirConditions } from '../flight/air';
import { stormTurbulence } from './precipitation';

export const WEATHER_ATTRIBUTION = 'Weather: Open-Meteo.com';
const ENDPOINT = 'https://api.open-meteo.com/v1/forecast';
const AIR_QUALITY_ENDPOINT = 'https://air-quality-api.open-meteo.com/v1/air-quality';
/** pressure levels asked for the air aloft: roughly 1.5, 3, 5.5, 9 and 12 km */
export const WEATHER_LEVELS_HPA = [850, 700, 500, 300, 200];

/** wind and temperature on one pressure level */
export interface WeatherLevel {
  /** geopotential height of the level, m MSL */
  alt: number;
  tempC: number;
  windFromDeg: number;
  windMs: number;
}

export type PrecipKind = 'none' | 'rain' | 'snow';

/** WMO weather codes (Open-Meteo weather_code) that are snow, and the least each code's intensity stands for */
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
const LIGHT_CODES = new Set([51, 56, 61, 66, 71, 77, 80, 85]);
const MODERATE_CODES = new Set([53, 63, 73, 81, 95]);
const HEAVY_CODES = new Set([55, 57, 65, 67, 75, 82, 86, 96, 99]);
const THUNDER_CODES = new Set([95, 96, 99]);

/**
 * What falls and how hard, from the WMO code and the sums of the last `intervalS` seconds:
 * `precipMm` everything (water equivalent), `rainMm` rain and showers, `snowfallCm` snow. The rate
 * is mm of water an hour; a code that says it is raining or snowing while the sum is still zero
 * gives the least rate that code stands for. Thunder: codes 95, 96, 99.
 */
export function precipitationOf(
  code: number | undefined, precipMm: number, rainMm: number, snowfallCm: number, intervalS: number,
): { kind: PrecipKind; mmH: number; thunder: boolean } {
  const perHour = 3600 / (intervalS > 0 ? intervalS : 900);
  const floor = code === undefined ? 0 : LIGHT_CODES.has(code) ? 0.5 : MODERATE_CODES.has(code) ? 2 : HEAVY_CODES.has(code) ? 8 : 0;
  const mmH = Math.round(Math.max(Math.max(0, precipMm) * perHour, floor) * 100) / 100;
  const thunder = code !== undefined && THUNDER_CODES.has(code);
  if (mmH <= 0) return { kind: 'none', mmH: 0, thunder };
  // a precipitation code names the kind itself; under any other code the sums do
  const snow = code !== undefined && floor > 0 ? SNOW_CODES.has(code) : snowfallCm > 0 && rainMm <= 0;
  return { kind: snow ? 'snow' : 'rain', mmH, thunder };
}

export interface Weather {
  /** air temperature at 2 m, °C */
  tempC: number;
  /** total cloud cover, % */
  cloudPct: number;
  /** cloud cover of the low (to ~2 km), mid (~2-6 km) and high layers, %, where the service gave them */
  cloudLowPct?: number;
  cloudMidPct?: number;
  cloudHighPct?: number;
  /** dew point at 2 m, °C: with the temperature it puts the base of the low clouds */
  dewPointC?: number;
  /** wind at 10 m: direction it blows FROM (meteorological), degrees true */
  windFromDeg: number;
  windMs: number;
  gustMs: number;
  /** terrain height of the forecast cell, m MSL (surface values are relative to it) */
  elevation?: number;
  /** pressure at the ground, hPa */
  pressureHpa?: number;
  /** wind and temperature aloft, lowest first (empty when the service gave none) */
  levels?: WeatherLevel[];
  /** what falls, and how hard in mm of water an hour */
  precipKind?: PrecipKind;
  precipMmH?: number;
  /** a thunderstorm */
  thunder?: boolean;
  /** horizontal visibility the service reports, m (models cap it, often at 24.14 km, in clear air) */
  visibilityM?: number;
  /** aerosol optical depth of the air column at 550 nm (CAMS), where the air quality service gave it */
  aod?: number;
  /** where and when the data is for */
  at: LatLon;
  /** observation time, ms since epoch (UTC) */
  time: number;
}

export function weatherUrl(at: LatLon): string {
  const q = new URLSearchParams({
    latitude: at.lat.toFixed(3),
    longitude: at.lon.toFixed(3),
    current: [
      'temperature_2m,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure',
      'dew_point_2m,cloud_cover_low,cloud_cover_mid,cloud_cover_high',
      'precipitation,rain,showers,snowfall,weather_code,visibility',
      ...WEATHER_LEVELS_HPA.map((p) => `temperature_${p}hPa,wind_speed_${p}hPa,wind_direction_${p}hPa,geopotential_height_${p}hPa`),
    ].join(','),
    wind_speed_unit: 'ms',
    timezone: 'GMT',
  });
  return `${ENDPOINT}?${q}`;
}

export function airQualityUrl(at: LatLon): string {
  const q = new URLSearchParams({
    latitude: at.lat.toFixed(3),
    longitude: at.lon.toFixed(3),
    current: 'aerosol_optical_depth',
    timezone: 'GMT',
  });
  return `${AIR_QUALITY_ENDPOINT}?${q}`;
}

/** the aerosol optical depth of an Open-Meteo air quality response (undefined when missing) */
export function parseAod(json: unknown): number | undefined {
  const v = (json as { current?: Record<string, unknown> } | null)?.current?.aerosol_optical_depth;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** an Open-Meteo forecast response → Weather (undefined when the fields are missing) */
export function parseWeather(json: unknown, at: LatLon): Weather | undefined {
  const cur = (json as { current?: Record<string, unknown> } | null)?.current;
  if (!cur) return undefined;
  const num = (k: string): number | undefined => {
    const v = cur[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  const tempC = num('temperature_2m');
  if (tempC === undefined) return undefined;
  const windMs = num('wind_speed_10m') ?? 0;
  const t = typeof cur.time === 'string' ? Date.parse(`${cur.time}Z`) : NaN;
  const levels: WeatherLevel[] = [];
  for (const p of WEATHER_LEVELS_HPA) {
    const alt = num(`geopotential_height_${p}hPa`);
    const temp = num(`temperature_${p}hPa`);
    const speed = num(`wind_speed_${p}hPa`);
    if (alt === undefined || temp === undefined || speed === undefined) continue;
    levels.push({ alt, tempC: temp, windFromDeg: num(`wind_direction_${p}hPa`) ?? 0, windMs: speed });
  }
  levels.sort((a, b) => a.alt - b.alt);
  const elevation = (json as { elevation?: unknown }).elevation;
  const fall = precipitationOf(
    num('weather_code'), num('precipitation') ?? 0, (num('rain') ?? 0) + (num('showers') ?? 0), num('snowfall') ?? 0, num('interval') ?? 900,
  );
  return {
    precipKind: fall.kind,
    precipMmH: fall.mmH,
    thunder: fall.thunder,
    visibilityM: num('visibility'),
    elevation: typeof elevation === 'number' && Number.isFinite(elevation) ? elevation : undefined,
    pressureHpa: num('surface_pressure'),
    levels,
    tempC,
    cloudPct: num('cloud_cover') ?? 0,
    cloudLowPct: num('cloud_cover_low'),
    cloudMidPct: num('cloud_cover_mid'),
    cloudHighPct: num('cloud_cover_high'),
    dewPointC: num('dew_point_2m'),
    windFromDeg: num('wind_direction_10m') ?? 0,
    windMs,
    gustMs: Math.max(windMs, num('wind_gusts_10m') ?? windMs),
    at,
    time: Number.isFinite(t) ? t : Date.now(),
  };
}

/**
 * The weather as the flight model's air: surface values at the forecast cell's elevation plus the
 * levels aloft. `tempOverride` (URL ?temp=) replaces the surface temperature and drops the measured
 * temperatures aloft, so the forced value shapes the whole column. `groundElevation` stands in when
 * the service did not say how high its cell is.
 */
export function airConditions(w: Weather, tempOverride?: number, groundElevation = 0): AirConditions {
  const forced = tempOverride !== undefined;
  return {
    elevation: w.elevation ?? groundElevation,
    tempC: tempOverride ?? w.tempC,
    pressureHpa: w.pressureHpa,
    windFromDeg: w.windFromDeg,
    windMs: w.windMs,
    gustMs: w.gustMs,
    levels: (w.levels ?? []).map((l, i, all) => ({
      ...l,
      // keep the measured lapse between levels but hang it on the forced surface temperature
      tempC: forced ? l.tempC + (tempOverride - w.tempC) * Math.max(0, 1 - i / all.length) : l.tempC,
    })),
    lat: w.at.lat,
    turbulence: stormTurbulence(w),
  };
}

/** great-circle-ish distance in metres (equirectangular, fine for tens of km) */
function distanceM(a: LatLon, b: LatLon): number {
  const k = Math.PI / 180;
  const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k);
  const y = (b.lat - a.lat) * k;
  return Math.hypot(x, y) * 6371000;
}

/** refetch when the data is this old (Open-Meteo updates current conditions every 15 min) */
export const WEATHER_MAX_AGE_MS = 15 * 60 * 1000;
/** or when the aircraft is this far from where it was fetched */
export const WEATHER_MAX_DIST_M = 25000;
const RETRY_MS = 60 * 1000;

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * Keeps the weather for the current position fresh: one request at a time, a new one after
 * WEATHER_MAX_AGE_MS or WEATHER_MAX_DIST_M, failures retried after a minute. The last good data
 * stays in use meanwhile.
 */
export class WeatherService {
  current: Weather | undefined;
  /** forced temperature (URL ?temp=-20) */
  tempOverride: number | undefined;
  private pending = false;
  private fetchedAt = -Infinity;
  private fetchedFor: LatLon | undefined;
  private retryAt = 0;

  constructor(private readonly fetchFn: Fetch = (url) => fetch(url)) {}

  /** temperature in use: the override, else the live value */
  get tempC(): number | undefined {
    return this.tempOverride ?? this.current?.tempC;
  }

  get awaitingFirstForecast(): boolean {
    return this.pending && this.current === undefined;
  }

  /** call every frame with the position and performance.now(); starts a request when due */
  update(at: LatLon, nowMs: number): void {
    if (this.pending || nowMs < this.retryAt) return;
    const stale = nowMs - this.fetchedAt > WEATHER_MAX_AGE_MS;
    const moved = !this.fetchedFor || distanceM(this.fetchedFor, at) > WEATHER_MAX_DIST_M;
    if (!stale && !moved) return;
    this.pending = true;
    const where = { lat: at.lat, lon: at.lon };
    // the haze is a bonus: without the air quality service the weather stands as it is
    const aod = this.fetchFn(airQualityUrl(where))
      .then(async (res) => (res.ok ? parseAod(await res.json()) : undefined))
      .catch(() => undefined);
    this.fetchFn(weatherUrl(where))
      .then(async (res) => {
        if (!res.ok) throw new Error(`open-meteo ${res.status}`);
        const w = parseWeather(await res.json(), where);
        if (!w) throw new Error('open-meteo: no current weather');
        this.current = w;
        this.fetchedAt = nowMs;
        this.fetchedFor = where;
        void aod.then((a) => {
          if (a !== undefined && this.current === w) this.current = { ...w, aod: a };
        });
      })
      .catch((err: unknown) => {
        this.retryAt = nowMs + RETRY_MS;
        console.warn('weather unavailable', err);
      })
      .finally(() => {
        this.pending = false;
      });
  }
}

const COMPASS_EN = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const COMPASS_RU = ['С', 'СВ', 'В', 'ЮВ', 'Ю', 'ЮЗ', 'З', 'СЗ'];

export function compassPoint(deg: number, lang: 'ru' | 'en'): string {
  const i = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return (lang === 'ru' ? COMPASS_RU : COMPASS_EN)[i];
}

/** cloud cover in oktas as pilots read it: SKC / FEW / SCT / BKN / OVC */
export function cloudCode(pct: number): string {
  const okta = Math.round((Math.max(0, Math.min(100, pct)) / 100) * 8);
  if (okta === 0) return 'SKC';
  if (okta <= 2) return 'FEW';
  if (okta <= 4) return 'SCT';
  if (okta <= 7) return 'BKN';
  return 'OVC';
}
