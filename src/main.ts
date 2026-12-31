import { UploadQueue } from './engine/queue';
import { FramePacer } from './engine/frame-pace';
import { vegetationBlend } from './engine/grass';
import { mat4, quat, vec3 } from 'gl-matrix';
import unsciiHex from '../assets/fonts/unscii-16.hex?raw';
import uaPatchHex from '../assets/fonts/unscii-16-ua-patch.hex?raw';
import { Renderer, type BaseGround } from './engine/renderer';
import { DEPTH_FAR } from './engine/shaders';
import { vegetationDryness } from './world/climate-colour';
import { FontRenderer, HUD_GREEN, HUD_WHITE, parseHex } from './engine/font';
import { VectorRenderer } from './engine/vector';
import { MENU, autumnOf, winterOf, WINTER_ROAD, cloudSun, seasonShift, BASE_LAND, brighter, overcastSky, FLASH_LIGHT, LUT_ENTRIES, RAMP, rampIndex, applyFlameColors, frameLighting, moonLightOn, seasonCoolingOf, seasonOf, litShare, solarHour, windowsOn, WINDOWS, paletteAt, type PaletteParams, shadeColour, snowy, sunColour, sunniness, tulipBloomOf } from './engine/palette';
import { NO_RIM, rim, rimFrame, rimLab } from './engine/rim';
import { profiler } from './engine/profiler';
import { Input } from './engine/input';
import { ChunkManager, type CameraWorld } from './world/chunks';
import { OsmManager } from './world/osm-manager';
import { CityDetail, detail } from './world/detail';
import { FarOsmManager } from './world/far-osm-manager';
import { farOsmTiles, OPENFREEMAP_ATTRIBUTION } from './world/far-osm';
import { enuToLatLon, latLonToEnu, tileCenter, type LatLon, type Tile } from './world/geodesy';
import { runwayStart, type RunwayStart } from './world/runway';
import { getOsmRaw } from './world/tile-cache';
import { departureRunway, osmRawKey } from './world/osm-source';
import { parseOverpass, type OverpassJson } from './world/overpass';
import type { OsmLine } from './world/osm-types';
import { GroundProbe, towerAnchor } from './world/ground';
import { FarElevation } from './world/far-elevation';
import { buildSkyPoints, limitingMagnitude, PLANETS_OFFSET, planetPoints, skyMatrix, toGlMat3 } from './world/sky';
import { moonPosition, sunPosition } from './world/sun';
import { timeForPreset } from './world/time-of-day';
import { WEATHER_ATTRIBUTION, WeatherService, airConditions, type Weather } from './world/weather';
import { turbineSpin } from './world/wind-turbine';
import { collideTurbines } from './flight/turbine-collision';
import { StreetLightFeed } from './world/street-light';
import { CLOUD_RGB, deckHorizon, cloudLayers, sunBlockingDeck, underDecks, type CloudInput } from './world/clouds';
import { CloudField } from './world/cloud-field';
import { applyPreset, dryUnderThinCloud, parsePreset, type WeatherPreset } from './world/weather-preset';
import { hazeDensity } from './world/haze';
import { CameraMotion, FOG_CLEAR, GLOOM_LIGHT, fogRange, gloom, precipAltitudeFactor, precipDrift, precipParticles, precipVisibilityM, rainWetness } from './world/precipitation';
import { boltPath, Lightning } from './world/lightning';
import { AIRCRAFT, DEFAULT_AIRCRAFT, aircraftMesh, fitAircraft, type AircraftId } from './flight/aircraft';
import { FlightModel, type FlightControls } from './flight/model';
import { approachSpeed, Autopilot } from './flight/autopilot';
import { cdi, GS_ANTENNA_M, NavDb, offsetLatLon, receive, type Navaid, type NavKind } from './flight/navaids';
import { Air } from './flight/air';
import { Controls, type Action } from './flight/controls';
import { CameraRig, type CameraMode } from './flight/cameras';
import { AircraftRenderer } from './flight/aircraft-renderer';
import { AirTrafficManager } from './flight/air-traffic';
import { DEFAULT_TRAFFIC_SEED } from './flight/air-traffic-types';
import { AirportGroundCollector } from './flight/air-traffic-ground';
import { AirTrafficRenderer } from './flight/air-traffic-renderer';
import { collideWithTraffic } from './flight/collision';
import { FlightAudio } from './flight/audio';
import { drawHud, type HudMode, type HudNav } from './flight/hud';
import { loadSettings, saveSettings } from './ui/settings';
import { GraphicsPreferences } from './ui/graphics-settings';
import { Menu } from './ui/menu';
import { MenuPanorama } from './ui/menu-panorama';
import { AIRFIELDS, Minimap } from './ui/minimap';
import { cameraAngles, type FlightFrame } from './ui/flight-frame';
import { REPORT_URL, Telemetry, loadConsent, saveConsent } from './ui/telemetry';
import { DepartureSplash } from './ui/departure-splash';
import { departureArea, departureProgress } from './world/departure';
import { NO_INSETS, TouchControls, type Insets } from './ui/touch';

interface Start {
  latLon: LatLon;
  /** undefined = Q41 air start; 0 = ground spawn; >0 = MSL altitude */
  alt?: number;
  hdg: number;
  aircraft: AircraftId;
  time?: Date;
  /** national markings and loadout ids (empty: the aircraft's defaults) */
  insignia?: string;
  loadout?: string;
  /** the weather flown in: the real one or a preset picked on the start screen */
  weather: WeatherPreset;
}

/** Q18: #lat,lon,alt,hdg,aircraft,time,insignia,loadout,weather — alt may be omitted for air start, the last four left empty. */
function parseStart(): Start {
  const fallback: Start = { latLon: { lat: 47.2603, lon: 11.3439 }, hdg: 0, aircraft: DEFAULT_AIRCRAFT, weather: 'real' };
  const hash = window.location.hash.slice(1);
  if (!hash) return fallback;
  const parts = hash.split(',');
  const lat = Number(parts[0]);
  const lon = Number(parts[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) return fallback;
  const altRaw = parts[2]?.trim();
  const alt = altRaw ? Number(altRaw) : undefined;
  const hdg = Number(parts[3]);
  let time: Date | undefined;
  if (parts[5]) {
    const n = Number(parts[5]);
    time = Number.isFinite(n) ? new Date(n > 1e12 ? n : n * 1000) : new Date(parts[5]);
    if (Number.isNaN(time.getTime())) time = undefined;
  }
  return {
    latLon: { lat, lon },
    alt: alt !== undefined && Number.isFinite(alt) ? Math.max(0, alt) : undefined,
    hdg: Number.isFinite(hdg) ? hdg : 0,
    aircraft: Object.hasOwn(AIRCRAFT, parts[4]) ? (parts[4] as AircraftId) : DEFAULT_AIRCRAFT,
    time,
    insignia: parts[6] || undefined,
    loadout: parts[7] || undefined,
    weather: parsePreset(parts[8]?.trim()),
  };
}

const canvas = document.getElementById('screen') as HTMLCanvasElement;
const renderer = new Renderer(canvas);
const gl = renderer.gl;
const font = new FontRenderer(gl, parseHex(unsciiHex + '\n' + uaPatchHex));
const vectors = new VectorRenderer(gl);
let menuPanorama: MenuPanorama | undefined;
const input = new Input(canvas);
const settings = loadSettings();
const graphics = new GraphicsPreferences();
const controls = new Controls();
const audio = new FlightAudio();
audio.setMuted(!settings.sound);
renderer.setMsaa(settings.msaa);
renderer.setHdr(settings.hdr);
// no report endpoint (a static build): nothing to consent to, never ask
let consent = REPORT_URL ? loadConsent() : 'no';
let captureFlight: (() => FlightFrame | undefined) | undefined;
const telemetry = new Telemetry(() => consent === 'yes', renderer, () => captureFlight?.());

const start = parseStart();
const cfg = fitAircraft(AIRCRAFT[start.aircraft], start.insignia, start.loadout);
const model = new FlightModel(cfg);
const rig = new CameraRig();
rig.groundAt = (x, z) => {
  const ll = enuToLatLon(chunks.origin, x, -z, 0);
  return ground.heightAt(ll.lon, ll.lat);
};
const aircraftRenderer = new AircraftRenderer(gl);
const renderQuery = new URLSearchParams(window.location.search);
const trafficSeedParam = renderQuery.get('trafficSeed');
const trafficSeed = trafficSeedParam !== null && Number.isFinite(Number(trafficSeedParam))
  ? Math.trunc(Number(trafficSeedParam))
  : DEFAULT_TRAFFIC_SEED;
const airTraffic = new AirTrafficManager({ seed: trafficSeed });
const airGround = new AirportGroundCollector();
const airTrafficRenderer = new AirTrafficRenderer(gl);
const chunks = new ChunkManager(gl, start.latLon);
const airTrafficForcedOff = renderQuery.get('airTraffic') === '0';
const isAirTrafficEnabled = (): boolean => settings.airTraffic && !airTrafficForcedOff;
renderer.texturedEdgeNoise = renderQuery.get('edgeNoise') === 'texture';
const grassMode = renderQuery.get('grass');
chunks.grassEnabled = grassMode === '1' || grassMode === 'flat';
renderer.vegetationEnabled = chunks.grassEnabled;
renderer.foliageEnabled = renderQuery.get('foliage') === '1';
const osm = new OsmManager(gl, start.latLon);
chunks.osmTerrainSource = (key) => osm.terrainSource(key);
osm.grassEnabled = chunks.grassEnabled;
let rotorSpeed = 0;
function turbineStep(previous: vec3, attitude: quat, dt: number): void {
  const turn = rotorSpeed * dt;
  if (osm.turbineTiles.size) {
    collideTurbines(model, previous, attitude, osm.turbineTiles.values(), renderer.turbineYaw, renderer.turbineAngle, turn);
  }
  renderer.turbineAngle = (renderer.turbineAngle + turn) % (2 * Math.PI);
}
const farOsm = new FarOsmManager(gl, start.latLon);
const uploads = new UploadQueue();
chunks.uploads = osm.uploads = farOsm.uploads = uploads;
const clouds = new CloudField(gl, start.latLon);
const ground = new GroundProbe(() => chunks.origin);
const cloudGroundAt = (lon: number, lat: number) => ground.heightAt(lon, lat);
const camWorld: CameraWorld = {
  pos: model.pos, // shared reference: rebase zeroes the model position in place
  latLon: start.latLon,
  alt: start.alt ?? cfg.airStartAgl,
  velocity: model.vel,
};

/** live weather at the aircraft; ?temp=-20 in the URL forces the reported air temperature */
const weather = new WeatherService();
{
  const forced = new URLSearchParams(window.location.search).get('temp');
  if (forced !== null && forced.trim() !== '' && Number.isFinite(Number(forced))) weather.tempOverride = Number(forced);
}
/** ?wind=270,12,18 forces the surface wind: from (deg true), speed and optional gust in m/s */
const windOverride = ((): { from: number; ms: number; gust: number } | undefined => {
  const raw = new URLSearchParams(window.location.search).get('wind');
  if (!raw) return undefined;
  const [from, ms, gust] = raw.split(',').map(Number);
  if (!Number.isFinite(from) || !Number.isFinite(ms) || ms < 0) return undefined;
  return { from, ms, gust: Number.isFinite(gust) ? Math.max(ms, gust) : ms };
})();
/**
 * ?clouds=80 forces the total cloud cover in % (how sunny the day looks, palette.ts sunniness, and
 * one low cloud layer of that cover); ?clouds=80,900 also puts its base 900 m above the ground
 */
const [cloudsOverride, cloudBaseOverride] = ((): [number | undefined, number | undefined] => {
  const raw = new URLSearchParams(window.location.search).get('clouds');
  if (raw === null || raw.trim() === '') return [undefined, undefined];
  const [pct, base] = raw.split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
  if (!Number.isFinite(pct)) return [undefined, undefined];
  return [Math.max(0, Math.min(100, pct)), Number.isFinite(base) ? Math.max(50, base) : undefined];
})();
const startMayHaveClouds = cloudsOverride === undefined ? start.weather !== 'clear' : cloudsOverride > 0;
const START_FORECAST_WAIT_MS = 2500;
let startForecastDeadline = 0;
let cloudsHaveForecast = false;
/**
 * The live weather, or the preset picked on the start screen in its place (Q48). On the start
 * screen the choice shows at once in the backdrop; in flight it is the one the link carries.
 */
let presetNow: WeatherPreset = start.weather;
let presetFor: Weather | undefined | null = null;
let presetKey: WeatherPreset = 'real';
let presetOut: Weather | undefined;
function presetWeather(): Weather | undefined {
  const w = weather.current;
  const preset = presetNow;
  if (preset === 'real') return w;
  if (w !== presetFor || preset !== presetKey) {
    presetFor = w;
    presetKey = preset;
    presetOut = applyPreset(w, preset, start.latLon, Date.now());
  }
  return presetOut;
}
/** what the clouds are made from: the weather's layers, or one forced layer (?clouds=) */
function cloudInput(): CloudInput | undefined {
  const w = presetWeather();
  if (!w && cloudsOverride === undefined) return undefined;
  const elevation = w?.elevation ?? clouds.referenceElevation(cloudGroundAt);
  if (cloudsOverride !== undefined) {
    return { cloudPct: cloudsOverride, tempC: w?.tempC, dewPointC: w?.dewPointC, elevation, baseAgl: cloudBaseOverride };
  }
  return w ? { ...w, elevation } : undefined;
}
/** the weather in force: live data or the preset, with the URL overrides applied (shown on the HUD, flown through) */
let inForceFor: Weather | undefined | null = null;
let inForce: Weather | undefined;
function weatherInForce(): Weather | undefined {
  const w = presetWeather();
  if (!windOverride && cloudsOverride === undefined) return w;
  if (w !== inForceFor) {
    inForceFor = w;
    const cloudPct = cloudsOverride ?? w?.cloudPct ?? 0;
    inForce = !windOverride
      ? (w ? { ...w, cloudPct } : undefined)
      : {
        tempC: w?.tempC ?? weather.tempOverride ?? 15, cloudPct, elevation: w?.elevation, pressureHpa: w?.pressureHpa,
        at: w?.at ?? start.latLon, time: w?.time ?? Date.now(),
        // a forced wind replaces the whole column: the measured winds aloft no longer belong to it
        windFromDeg: windOverride.from, windMs: windOverride.ms, gustMs: windOverride.gust, levels: [],
        precipKind: w?.precipKind, precipMmH: w?.precipMmH, thunder: w?.thunder, visibilityM: w?.visibilityM, aod: w?.aod,
      };
    // a cloud cover set by hand under PRECIP_MIN_CLOUD_PCT: no rain, snow or thunderstorm from the live weather
    if (inForce && cloudsOverride !== undefined) inForce = dryUnderThinCloud(inForce);
  }
  return inForce;
}
/** the air the flight model flies through: wind, temperature and pressure by height from the weather */
const air = new Air();
let airSource: Weather | undefined;
let airForced = false;

let simTime = start.time ?? new Date();
let sun = sunPosition(simTime, start.latLon);
let moon = moonPosition(simTime, start.latLon);
const sunDir = vec3.clone(sun.dir);
const moonDir = vec3.clone(moon.dir);
/** direction the terrain is shaded from: the sun by day, the moon (weighted by phase) when the sun is down */
const lightDir = vec3.clone(sunDir);
/**
 * Distance fog of every world pass, m: 15-55 km in clear weather, drawn in by rain, snow and a low
 * reported visibility (precipitation.ts fogRange) and eased over a couple of seconds
 */
let fogStartM: number = FOG_CLEAR.start;
let fogEndM: number = FOG_CLEAR.end;
/** how much of the precipitation reaches the camera, 0..1: all below the cloud base, none above it */
let wetHere = 0;
/** the overcast decks over the camera (clouds.ts underDecks), and what the palette in use was built for */
let decksHere = { under: 0, light: 1 };
/** the street lamps' light map in the renderer, kept up to date by night (street-light.ts) */
const streetFeed = new StreetLightFeed();
let decksLit = decksHere;
/** rain and snow round the camera: its motion, and how far the particles have moved against it, m */
const camMotion = new CameraMotion();
const precipOffset = vec3.create();
const precipStreak = vec3.create();
const lightning = new Lightning();
const boltPoint = vec3.create();
/** the base ground's height and kind from the last known DEM under the camera (land at 0 m until known) */
let baseY = 0;
let baseSea = false;
/**
 * The base ground under the tiles (renderer.drawSky): at the height of the ground beneath the
 * camera, sea where that is at or below sea level, else land; it fills the view to the horizon
 * before the tiles load and wherever one is missing.
 */
function baseGround(camY: number): BaseGround {
  const h = ground.heightAt(camWorld.latLon.lon, camWorld.latLon.lat);
  if (h !== undefined) {
    baseY = Math.max(0, h);
    baseSea = h <= 0;
  }
  return {
    y: baseY, ramp: baseSea ? RAMP.SEA : snowy(BASE_LAND), fogStart: fogStartM, fogEnd: fogEndM,
    deck: deckHorizon(camY, clouds.current),
  };
}
let sunLoc: LatLon = start.latLon;
/** the sun is rising (morning colours) when it stands higher a minute later */
const sunRising = (): boolean => sunPosition(new Date(simTime.getTime() + 60000), sunLoc).elevationDeg > sun.elevationDeg;
/** how sunny the weather in force is (palette.ts sunniness) */
const sunnyNow = () => sunniness(cloudsOverride ?? weatherInForce()?.cloudPct);
/** day palette for the sun now and the weather in force: sunnier the clearer the sky, cool colours in the morning */
const dayPalette = (): PaletteParams => {
  const p = paletteAt(sun.elevationDeg, sunnyNow(), sunRising(), winterOf(simTime, sunLoc.lat));
  p.tulipBloom = tulipBloomOf(simTime);
  // rain, snow and above all a thunderstorm darken the day under the clouds
  const w = weatherInForce();
  const g = w ? gloom(w) * wetHere : 0;
  decksLit = decksHere;
  // every overcast deck overhead takes light, and closes the sky: grey to the horizon, no blue
  const k = (1 - GLOOM_LIGHT * g) * decksHere.light - 1;
  const q = decksHere.under > 0 ? overcastSky(p, decksHere.under) : p;
  return k < 0 ? brighter(q, k) : q;
};
/** the LUT and light uniforms of a palette for the sun, the moon and the weather now (palette.ts frameLighting) */
const lightingOf = (p: PaletteParams) => frameLighting(
  p, sun.elevationDeg, sunnyNow(), [(CLOUD_RGB >> 16) & 255, (CLOUD_RGB >> 8) & 255, CLOUD_RGB & 255],
  moonLightOn(sun.elevationDeg, moon.elevationDeg, moon.illumination),
);
let palette = dayPalette();
let { lut, light } = lightingOf(palette);
const flashLut = new Uint8Array(LUT_ENTRIES * 4).fill(255);
let lastSunUpdate = 0;
/** stars and planets: J2000 → world directions this frame, and the planets refreshed with the light */
const skyMat = new Float32Array(9);
const planetBuf = planetPoints(simTime);
renderer.setSkyPoints(buildSkyPoints());
renderer.setSkyPoints(planetBuf, PLANETS_OFFSET);
let previewKey = '';

function updateLight(): void {
  sun = sunPosition(simTime, sunLoc);
  moon = moonPosition(simTime, sunLoc);
  vec3.copy(sunDir, sun.dir);
  vec3.copy(moonDir, moon.dir);
  const sw = Math.max(0, Math.min(1, (sun.elevationDeg + 4) / 6));
  const mw = Math.max(0, Math.min(1, moon.elevationDeg / 10)) * moon.illumination * (1 - sw);
  if (sw + mw < 1e-3) {
    vec3.copy(lightDir, sunDir);
  } else {
    vec3.set(
      lightDir,
      sunDir[0] * sw + moonDir[0] * mw,
      sunDir[1] * sw + moonDir[1] * mw,
      sunDir[2] * sw + moonDir[2] * mw,
    );
    vec3.normalize(lightDir, lightDir);
  }
  renderer.setSkyPoints(planetPoints(simTime, planetBuf), PLANETS_OFFSET);
  palette = dayPalette();
  ({ lut, light } = lightingOf(palette));
}

function startLocation(fc: { location: string; customPoint: LatLon | null }): LatLon {
  const af = AIRFIELDS.find((a) => a.icao === fc.location);
  return fc.location === 'custom' && fc.customPoint ? fc.customPoint : af ?? start.latLon;
}

/** radio stations: an ILS onto each reference airfield's runway and a VOR/DME on it, then more as the OSM arrives */
const navDb = new NavDb();
for (const af of AIRFIELDS) {
  navDb.addIls({ name: af.icao, lat: af.rwyLat, lon: af.rwyLon, course: af.hdg, lenM: 2000 });
  navDb.addAirfield({ kind: 'airport', code: af.icao, lat: af.lat, lon: af.lon });
}
airTraffic.airports.syncAirfields(AIRFIELDS.map((af) => ({ kind: 'airport', code: af.icao, name: af.name, lat: af.lat, lon: af.lon })));
airTraffic.airports.syncNavDb(navDb);
/** the airfield a runway belongs to: the nearest known one within 5 km of its middle */
function runwayOwner(pts: [number, number][]): string | undefined {
  const mid = { lat: (pts[0][1] + pts[pts.length - 1][1]) / 2, lon: (pts[0][0] + pts[pts.length - 1][0]) / 2 };
  let best: string | undefined;
  let bestD = 5000;
  const fields = [...AIRFIELDS.map((a) => ({ lat: a.lat, lon: a.lon, code: a.icao as string | undefined, name: a.name as string | undefined })), ...flightMap.airfields()];
  for (const f of fields) {
    const [e, n] = latLonToEnu(mid, f.lat, f.lon, 0);
    const d = Math.hypot(e, n);
    if (d < bestD && (f.code || f.name)) { bestD = d; best = (f.code ?? f.name)!.toUpperCase(); }
  }
  return best;
}

const ingestedAerowayTiles = new Set<string>();
const pendingGroundCenters: LatLon[] = [];
let groundRebuildTimer: number | null = null;
function scheduleGroundRebuild(center: LatLon): void {
  const duplicate = pendingGroundCenters.some((p) => {
    const [e, n] = latLonToEnu(p, center.lat, center.lon, 0);
    return Math.hypot(e, n) < 2000;
  });
  if (!duplicate) pendingGroundCenters.push({ ...center });
  if (groundRebuildTimer !== null) clearTimeout(groundRebuildTimer);
  groundRebuildTimer = window.setTimeout(() => {
    groundRebuildTimer = null;
    const centers = pendingGroundCenters.splice(0, pendingGroundCenters.length);
    for (const c of centers) {
      airGround.rebuildNear(c, airTraffic.airports);
    }
    airGround.rebuildNear(camWorld.latLon, airTraffic.airports);
  }, 200);
}

async function ingestAerowayTile(tile: Tile): Promise<void> {
  const key = `${tile.z}/${tile.x}/${tile.y}`;
  if (ingestedAerowayTiles.has(key)) return;
  const raw = await getOsmRaw(osmRawKey(tile)).catch(() => undefined);
  if (!raw) return;
  try {
    const parsed = parseOverpass(JSON.parse(raw.json) as OverpassJson);
    for (const l of parsed.lines) {
      if (l.tags.aeroway === 'runway') navDb.addRunway(l.points as [number, number][], l.tags, runwayOwner(l.points as [number, number][]));
    }
    const navChanged = airTraffic.airports.syncNavDb(navDb);
    const storedCenter = airGround.storeTile(tile, parsed, camWorld.latLon);
    ingestedAerowayTiles.add(key);
    if (storedCenter || navChanged) {
      scheduleGroundRebuild(storedCenter ?? tileCenter(tile));
    }
  } catch {
    // ignore corrupt cached tile
  }
}

// Q40: a fresh aerodrome/runway tile invalidates nearby terrain so its pad is applied
osm.onTileReady = (tile, runways) => {
  // every long paved runway gets an ILS on each end, and nearby airports build their taxiway graph
  if (runways > 0 || airTraffic.airports.hasAirportNear(tileCenter(tile), 4500)) {
    void ingestAerowayTile(tile);
  }
  // the collision surface is built from the tile's own OSM like the mesh: rebuild it too
  ground.refresh(tile);
  // Runway pads also affect the neighbouring tiles.
  if (runways > 0) chunks.invalidateNear(tileCenter(tile), 2500, 12);
};

type SimState = 'menu' | 'loading' | 'flying' | 'paused' | 'crashed';
const hasHash = window.location.hash.length > 1;
let state: SimState = consent !== null && hasHash ? 'loading' : 'menu';
let spawned = false;
let crashTime = 0;
const AIR_START_THROTTLE = 0.5;
const AIR_START_OBSTACLE_CLEARANCE_M = 25;
const CRASH_RESTART_CLIMB_M = 200;
let crashRestartClimb = 0;
const crashPos = vec3.create();
const towerPos = vec3.create();

// Keep the last submitted frame intact if an error interrupts the next one.
const renderedFlight = {
  view: mat4.create(), eye: vec3.create(), attitude: quat.create(), velocity: vec3.create(),
  origin: chunks.origin, location: camWorld.latLon, altM: 0, onGround: false, airspeedMs: 0, gear: 0,
  time: undefined as Date | undefined,
  weather: presetNow, mode: rig.mode as FlightFrame['camera']['mode'],
};
captureFlight = () => {
  const f = renderedFlight;
  if (!f.time || state === 'menu' || state === 'loading') return undefined;
  const camera = enuToLatLon(f.origin, f.eye[0], -f.eye[2], f.eye[1]);
  const forward = vec3.transformQuat(vec3.create(), [0, 0, -1], f.attitude);
  const heading = (x: number, z: number) => (Math.atan2(x, -z) * 180 / Math.PI + 360) % 360;
  const headingDeg = heading(forward[0], forward[2]);
  return {
    lat: f.location.lat, lon: f.location.lon, altM: f.altM, onGround: f.onGround, headingDeg,
    trackDeg: Math.hypot(f.velocity[0], f.velocity[2]) < 3 ? headingDeg : heading(f.velocity[0], f.velocity[2]),
    speedMs: vec3.length(f.velocity), airspeedMs: f.airspeedMs,
    aircraft: cfg.id, insignia: cfg.insigniaId ?? '', loadout: cfg.loadoutId ?? '',
    simTime: f.time.toISOString(), weather: f.weather,
    attitude: [f.attitude[0], f.attitude[1], f.attitude[2], f.attitude[3]], gear: f.gear,
    camera: { lat: camera.lat, lon: camera.lon, altM: f.eye[1], ...cameraAngles(f.view), mode: f.mode },
  };
};

const unlock = (): void => audio.unlock();
window.addEventListener('keydown', unlock);
window.addEventListener('mousedown', unlock);
// a touch screen sends no mouse events (input.ts takes the touches): sound starts on a finger
window.addEventListener('pointerup', unlock);
window.addEventListener('touchend', unlock);

/** where the aircraft is put: the start point, or for a ground start the nearest OSM runway's takeoff end */
const spawnAt = { lat: start.latLon.lat, lon: start.latLon.lon, hdg: start.hdg };
let departure = departureArea(spawnAt);
let findRunway = start.alt === 0;
let searchingIndex = false;
let frameResolved = false;
let noCoverage = false;
const splash = new DepartureSplash();

function moveToDeparture(): void {
  const [e, n] = latLonToEnu(chunks.origin, spawnAt.lat, spawnAt.lon, 0);
  vec3.set(model.pos, e, (start.alt ?? cfg.airStartAgl) + crashRestartClimb, -n);
  vec3.zero(model.vel);
  splash.show(settings.lang, cfg, spawnAt, findRunway);
}

async function beginDeparture(): Promise<void> {
  const now = performance.now();
  startForecastDeadline = now + START_FORECAST_WAIT_MS;
  weather.update(spawnAt, now);
  moveToDeparture();
  const search = findRunway ? departureRunway(start.latLon) : undefined;
  if (!search) return;
  searchingIndex = true;
  try {
    const runway = await search;
    if (runway) setDepartureRunway(runway);
  } catch {
    // The departure tiles still support snapping if the index is unavailable.
  } finally {
    searchingIndex = false;
  }
}

function setDepartureRunway(runway: RunwayStart | null): void {
  findRunway = false;
  if (!runway) return;
  Object.assign(spawnAt, runway);
  departure = departureArea(spawnAt);
  moveToDeparture();
}

// Use the exact OSM that was uploaded, even if writing the browser cache failed.
function snapToRunway(): void {
  const lines: OsmLine[] = [];
  for (const key of departure.keys) {
    const raw = osm.terrainSource(key);
    if (!raw) return;
    if (!raw.json.includes('"runway"')) continue;
    for (const line of parseOverpass(JSON.parse(raw.json) as OverpassJson).lines) {
      if (line.tags.aeroway === 'runway') lines.push(line);
    }
  }
  setDepartureRunway(runwayStart(lines, start.latLon));
}

if (state === 'loading') void beginDeparture();

function spawn(): void {
  const height = ground.heightAt(spawnAt.lon, spawnAt.lat);
  if (height === undefined) return;
  const groundH = Math.max(0, height);
  const [e, n] = latLonToEnu(chunks.origin, spawnAt.lat, spawnAt.lon, 0);
  const onRunway = start.alt === 0 && crashRestartClimb === 0;
  if (onRunway) {
    model.spawnGround(vec3.fromValues(e, groundH + cfg.gearHeight, -n), spawnAt.hdg, groundH, (p, surfaceOnly) => ground.probe(p, surfaceOnly));
  } else {
    const roof = ground.buildingTopAt(spawnAt.lon, spawnAt.lat) ?? groundH;
    const safeAlt = Math.max(groundH, roof) + AIR_START_OBSTACLE_CLEARANCE_M;
    const defaultAlt = start.alt === 0 ? groundH : Math.max(groundH + cfg.airStartAgl, safeAlt);
    // Shared flights keep their explicit MSL altitude when it clears the terrain and buildings.
    const requestedAlt = start.alt !== undefined && start.alt >= safeAlt ? start.alt : defaultAlt;
    const alt = Math.max(requestedAlt + crashRestartClimb, safeAlt);
    model.spawnAir(vec3.fromValues(e, alt, -n), spawnAt.hdg);
  }
  // an air start begins clean: gear up (the model snaps its actuators to this on the first step), unless it is fixed
  controls.throttle = onRunway ? 0 : AIR_START_THROTTLE;
  controls.gearFixed = !!cfg.fixedGear;
  controls.gearDown = onRunway || controls.gearFixed;
  controls.flaps = false;
  prevGear = controls.gearDown;
  prevFlaps = controls.flaps;
  camWorld.alt = model.pos[1];
  rig.setMode('cockpit', model);
  aircraftRenderer.startPropeller(model, controls.throttle);
  airTraffic.reset();
  for (const tile of departure.tiles) void ingestAerowayTile(tile);
  spawned = true;
}

function respawn(): void {
  crashRestartClimb = state === 'crashed' ? crashRestartClimb + CRASH_RESTART_CLIMB_M : 0;
  spawned = false;
  frameResolved = false;
  state = 'loading';
  moveToDeparture();
  menu.screen = 'none';
  controls.throttle = 0;
  model.crashed = false;
  model.crashReason = '';
  airTraffic.reset();
}

const menu = new Menu(font, vectors, settings, {
  graphics,
  onFly: (fc) => {
    const af = AIRFIELDS.find((a) => a.icao === fc.location);
    const onRunway = fc.startMode === 'runway';
    let ll = startLocation(fc);
    if (onRunway && af && fc.location !== 'custom') {
      // the start of the takeoff runway, a little in from its end so the gear stands on the pavement
      const H = (af.hdg * Math.PI) / 180;
      const inset = 60;
      ll = {
        lat: af.rwyLat + (inset * Math.cos(H)) / 111320,
        lon: af.rwyLon + (inset * Math.sin(H)) / (111320 * Math.cos((af.rwyLat * Math.PI) / 180)),
      };
    }
    const alt = onRunway ? '0' : '';
    // 'real' leaves the time field empty so a reload always starts at the current clock
    const when = fc.timeOfDay === 'real' ? '' : Math.floor(timeForPreset(fc.timeOfDay, ll, new Date()).getTime() / 1000);
    window.location.hash = `${ll.lat.toFixed(5)},${ll.lon.toFixed(5)},${alt},${af?.hdg ?? 0},${fc.aircraft},${when},${fc.insignia},${fc.loadout},${fc.weather === 'real' ? '' : fc.weather}`;
    window.location.reload();
  },
  onConsent: (allow) => {
    saveConsent(allow);
    consent = allow ? 'yes' : 'no';
    if (hasHash) {
      state = 'loading';
      void beginDeparture();
      menu.screen = 'none';
    } else {
      menu.screen = 'start';
    }
  },
  onResume: () => { state = 'flying'; menu.screen = 'none'; },
  onRestart: () => respawn(),
  onNewPoint: () => {
    window.location.hash = '';
    window.location.reload();
  },
  onSettingsChanged: () => {
    audio.setMuted(!settings.sound);
    renderer.setMsaa(settings.msaa);
    renderer.setHdr(settings.hdr);
  },
  hdrStatus: () => renderer.hdrBlocker,
});
if (state === 'menu') menu.screen = consent === null ? 'consent' : 'start';

// a map link pasted on the start screen sets the custom start point (same parser as the inspector)
document.addEventListener('paste', (e) => {
  // into the search field it goes as text (the search reads a link there too)
  if (state !== 'menu' || e.target instanceof HTMLInputElement) return;
  const text = e.clipboardData?.getData('text/plain') ?? '';
  if (menu.pasteLink(text)) e.preventDefault();
});

if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__sim = {
    renderer, chunks, osm, farOsm, clouds, font, vectors, model, rig, aircraftRenderer, ground, controls, settings, audio, sunDir, moonDir, camWorld, menu, weather, air, lightning, camMotion, precipOffset, precipStreak,
    get state() { return state; },
    get simTime() { return simTime; },
    get palette() { return palette; },
    get consent() { return consent; },
    respawn,
    detail,
    // a frame drawn on demand (benches: a hidden page gets no animation frames)
    frame: (now: number) => frame(now),
  };
}

if (rimLab.active) profiler.enable(gl);

const camActions: [Action, CameraMode][] = [
  ['camCockpit', 'cockpit'], ['camOrbit', 'orbit'], ['camChase', 'chase'],
  ['camFlyby', 'flyby'], ['camTower', 'tower'], ['camTarget', 'target'],
];

/** the touch controls (ui/touch.ts), shown on a touch screen while flying */
const touch = new TouchControls();
const coarsePointer = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
/** shown: always, never, or (auto) on a touch screen until a key or a gamepad is used */
function touchShown(): boolean {
  if (settings.touchControls !== 'auto') return settings.touchControls === 'on';
  return input.device === 'touch' || (coarsePointer && input.device !== 'keyboard' && input.device !== 'pad');
}
input.claimTouch = (x, y) => (touchShown() && state === 'flying' && menu.screen === 'none' ? touch.claim(x, y) : null);

/** the screen's notch and home bar, device px: env(safe-area-inset-*) as an invisible element's padding */
const safeProbe = document.createElement('div');
safeProbe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;' +
  'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
document.body.appendChild(safeProbe);
function safeInsets(): Insets {
  const cs = getComputedStyle(safeProbe);
  const k = renderer.width / Math.max(1, canvas.clientWidth);
  const px = (v: string): number => Math.round((parseFloat(v) || 0) * k);
  return { l: px(cs.paddingLeft), t: px(cs.paddingTop), r: px(cs.paddingRight), b: px(cs.paddingBottom) };
}
let insets: Insets = NO_INSETS;
const ATTRIBUTION = `© OpenStreetMap contributors · ${OPENFREEMAP_ATTRIBUTION} · ${WEATHER_ATTRIBUTION}`;
/** the data credits along the bottom: one row, or on a narrow screen a row per source (bottom row first) */
function attribution(u: number): string[] {
  const room = renderer.width - 16 * u - insets.l - insets.r;
  return font.measure(ATTRIBUTION, u) <= room ? [ATTRIBUTION] : ATTRIBUTION.split(' · ').reverse();
}
let insetsKey = '';
const CAM_ORDER: CameraMode[] = ['cockpit', 'chase', 'orbit', 'flyby', 'tower', 'target'];

let last = performance.now();
const autopilot = new Autopilot();
/** beyond the ground probe's few kilometres the autopilot still needs the terrain: coarse DEM tiles */
const farElevation = new FarElevation();
autopilot.groundAt = (x, z) => {
  const ll = enuToLatLon(chunks.origin, x, -z, 0);
  return Math.max(0, ground.heightAt(ll.lon, ll.lat) ?? farElevation.heightAt(ll.lon, ll.lat) ?? 0);
};
let apOn = false;
const flightMap = new Minimap();
/** flight map ranges the zoom key steps through */
const FLIGHT_MAP_SPANS_M = [10000, 20000, 40000, 80000];
let mapSpanIdx = 2;
/** Tab steps through: the map in the corner, full screen over the scene, full screen with the scene showing through */
const MAP_MODES = ['corner', 'full', 'clear'] as const;
let mapMode: (typeof MAP_MODES)[number] = 'corner';
/** the full-screen map: its own terrain grid (finer, the screen's shape), the same place names */
const fullMap = new Minimap();
fullMap.rows = 160;
/** the full-screen map shows this many times the corner map's span (top to bottom) */
const FULL_MAP_SPAN_SCALE = 2;
/** behind the opaque full-screen map's margins: the HUD's dark (overlay row: daylight HULL_DARK) */
const MAP_BACKDROP = rampIndex(RAMP.HULL_DARK, 0);
let landingField: (typeof AIRFIELDS)[number] | null = null;
/** the ILS the autoland flies, when it found one */
let landingIls: Navaid | null = null;
let hudMode: HudMode = 'NAV';
/** tuned radios: NAV1 (VOR or ILS) with its selected course, ADF (NDB); null until something is in range */
let nav1: Navaid | null = null;
let adf: Navaid | null = null;
let obs = 0;
let lastNavFeed = 0;
/** the approach condition last frame: the HUD switches to APP when it first becomes true */
let prevApproach = false;
let hudNav: HudNav | undefined;
let meanFrameMs = 1000 / 60;
let lastUrlUpdate = 0;
let prevGear = true;
let prevFlaps = false;
let prevTouchdown = 0;
const proj = mat4.create();
const crashView = mat4.create();
const crashCamPos = vec3.create();
const menuView = mat4.create();
const menuCamPos = vec3.create();
const menuTarget = vec3.create();

/**
 * The menu's backdrop: no land (no tiles are loaded for it), the sky of the chosen time and weather,
 * and the chosen aircraft turning slowly in it, framed in the start screen's preview window
 * (menu.preview) by an off-centre projection. SHOW.ALT_M: the height it hangs at; SHOW.FILL: the
 * share of the window's width its size (the sphere round it) takes, FILL_H of its height (an aircraft
 * is flat: its sphere may overflow it); SHOW.TURN: its turn, rad/s; SHOW.TILT: the camera above it, rad (the horizon then above the window, out of the menu's way).
 */
const SHOW = { ALT_M: 1200, FILL: 0.8, FILL_H: 1.6, TURN: 0.25, TILT: 0.4 } as const;
let shown: { key: string; model: FlightModel; radius: number } | null = null;
function shownAircraft(): { model: FlightModel; radius: number } {
  const c = menu.config;
  const key = `${c.aircraft}|${c.insignia}|${c.loadout}`;
  if (shown?.key !== key) {
    const m = new FlightModel(fitAircraft(AIRCRAFT[c.aircraft], c.insignia, c.loadout));
    vec3.set(m.pos, 0, SHOW.ALT_M, 0);
    const v = aircraftMesh(m.cfg).vertices, cg = m.meshCg;
    let r = 1;
    for (let i = 0; i < v.length; i += 6) r = Math.max(r, Math.hypot(v[i] - cg[0], v[i + 1] - cg[1], v[i + 2] - cg[2]));
    shown = { key, model: m, radius: r };
  }
  return shown;
}
/** the camera's distance from the aircraft on show: its size filling SHOW.FILL of the preview window (both ways) */
function showDistance(radius: number): number {
  const p = menu.preview;
  const tanY = Math.tan((30 * Math.PI) / 180);
  if (!p) return radius * 3;
  const aspect = renderer.width / renderer.height;
  const byH = radius / (tanY * (p.h / renderer.height) * SHOW.FILL_H);
  const byW = radius / (tanY * aspect * (p.w / renderer.width) * SHOW.FILL);
  return Math.max(byH, byW);
}

/** where the aircraft is, for the radios */
function ownLatLon(): LatLon {
  return enuToLatLon(chunks.origin, model.pos[0], -model.pos[2], 0);
}

/** tune to the next station of the kinds in range after the current one (nearest first, wrapping) */
function nextStation(cur: Navaid | null, kinds: NavKind[]): Navaid | null {
  const list = navDb.inRange(ownLatLon(), model.pos[1], kinds);
  if (!list.length) return cur;
  const i = cur ? list.findIndex((r) => r.nav.id === cur.id) : -1;
  return list[(i + 1) % list.length].nav;
}

/** a newly tuned NAV1: an ILS brings its course, a VOR starts on the direct course to it */
function tuneNav1(n: Navaid | null): void {
  nav1 = n;
  if (n) obs = n.kind === 'ILS' ? n.course! : Math.round(receive(n, ownLatLon(), model.pos[1]).bearing);
}

/** terrain height under a lat/lon (0 until the ground has loaded there) */
function groundAtLatLon(ll: LatLon): number | undefined {
  const h = ground.heightAt(ll.lon, ll.lat) ?? farElevation.heightAt(ll.lon, ll.lat);
  return h === undefined ? undefined : Math.max(0, h);
}

/** world position of a lat/lon at height h, relative to the aircraft */
function relWorld(ll: LatLon, h: number): [number, number, number] {
  const [e, n] = latLonToEnu(chunks.origin, ll.lat, ll.lon, 0);
  return [e - model.pos[0], h - model.pos[1], -n - model.pos[2]];
}

/** radios, autopilot selectors, HUD mode and map zoom; returns what the HUD shows from the radios */
function updateNav(now: number): HudNav {
  const own = ownLatLon();
  const alt = model.pos[1];
  // feed stations from the aerodromes the flight map has loaded (1 s while auto-tuning, 5 s steady state)
  const navFeedInterval = !nav1 || !adf ? 1000 : 5000;
  if (now - lastNavFeed > navFeedInterval) {
    lastNavFeed = now;
    const fields = flightMap.airfields();
    for (const f of fields) navDb.addAirfield(f);
    airTraffic.airports.syncAirfields(fields);
    airTraffic.airports.syncNavDb(navDb);
    // nothing tuned yet: the nearest ILS close by, else the nearest VOR; the nearest NDB on the ADF
    if (!nav1) {
      const ils = navDb.inRange(own, alt, ['ILS']).find((r) => r.distM < 25000);
      tuneNav1(ils?.nav ?? navDb.inRange(own, alt, ['VOR'])[0]?.nav ?? null);
    }
    adf ??= navDb.inRange(own, alt, ['NDB'])[0]?.nav ?? null;
  }
  if (controls.justPressed('navTune')) tuneNav1(nextStation(nav1, ['VOR', 'ILS']));
  if (controls.justPressed('adfTune')) adf = nextStation(adf, ['NDB']);
  if (controls.justPressed('hudMode')) hudMode = hudMode === 'NAV' ? 'APP' : 'NAV';
  if (controls.justPressed('mapZoom')) mapSpanIdx = (mapSpanIdx + 1) % FLIGHT_MAP_SPANS_M.length;
  if (controls.justPressed('mapMode')) mapMode = MAP_MODES[(MAP_MODES.indexOf(mapMode) + 1) % MAP_MODES.length];
  if (nav1 && nav1.kind !== 'ILS') obs = (((obs + controls.knob('crsInc') - controls.knob('crsDec')) % 360) + 360) % 360;

  // NAV1 and the approach: the ILS threshold's height comes from the terrain once it has loaded
  let n1: HudNav['nav1'] = null;
  if (nav1) {
    if (nav1.kind === 'ILS' && nav1.elev === undefined) nav1.elev = groundAtLatLon(nav1);
    const rx = receive(nav1, own, alt);
    n1 = { rx, cdi: cdi(rx, obs, own, alt) };
  }
  const groundH = autopilot.groundAt(model.pos[0], model.pos[2]);
  const ra = model.pos[1] - model.cfg.gearHeight - groundH;
  // switch to APP as an ILS approach begins: gear down, localizer received, within 25 km of the threshold
  const approach = !!n1 && n1.rx.nav.kind === 'ILS' && n1.rx.inRange && controls.gearDown && !model.onGround
    && (n1.cdi.thrDistM ?? 1e9) < 25000 && (n1.cdi.thrDistM ?? 0) > -500;
  if (approach && !prevApproach) hudMode = 'APP';
  prevApproach = approach;

  let runway: HudNav['runway'] = null;
  if (nav1?.kind === 'ILS' && hudMode === 'APP') {
    const e = nav1.elev ?? groundH;
    const c = nav1.course!;
    const half = (nav1.widthM ?? 45) / 2;
    const thr = { lat: nav1.lat, lon: nav1.lon };
    const far = offsetLatLon(thr, c, nav1.lenM ?? 2000);
    runway = {
      corners: [
        relWorld(offsetLatLon(thr, c - 90, half), e), relWorld(offsetLatLon(thr, c + 90, half), e),
        relWorld(offsetLatLon(far, c + 90, half), e), relWorld(offsetLatLon(far, c - 90, half), e),
      ],
      aim: relWorld(offsetLatLon(thr, c, GS_ANTENNA_M), e),
    };
  }

  // autopilot selectors (while it holds them, not during autoland) and NAV-mode guidance
  if (controls.justPressed('apNav') && state === 'flying') {
    if (!apOn) { apOn = true; autopilot.engage(model); }
    autopilot.lateral = autopilot.lateral === 'NAV' ? 'HDG' : 'NAV';
  }
  if (apOn && !autopilot.landing) {
    const t = autopilot.targets;
    const metric = settings.units === 'metric';
    t.heading = (((t.heading + controls.knob('hdgInc') - controls.knob('hdgDec')) % 360) + 360) % 360;
    t.altitude = Math.max(0, t.altitude + (controls.knob('altInc') - controls.knob('altDec')) * (metric ? 50 : 30.48));
    t.speed = Math.max(30, t.speed + (controls.knob('spdInc') - controls.knob('spdDec')) * (metric ? 10 / 3.6 : 5 / 1.94384));
  }
  autopilot.nav = n1 && n1.rx.inRange && nav1!.kind !== 'NDB' ? { course: n1.cdi.course, xtkM: n1.cdi.xtkM } : null;

  const adfRx = adf ? { rx: receive(adf, own, alt) } : null;
  return { nav1: n1, adf: adfRx, runway, ra, vapp: approachSpeed(model) };
}

const pacer = new FramePacer();
const cityDetail = new CityDetail();
graphics.connect(() => {
  const g = graphics.options;
  renderer.shadows = g.shadows;
  renderer.complexClouds = g.complexClouds;
  osm.trafficDensity = g.trafficDensity;
  osm.setTreeDensity(g.treeDensity);
  pacer.wake();
});
let idleSkipped = false;

/** paused with nothing new to show (frame-pace.ts): this frame need not be drawn */
function stillPicture(now: number): boolean {
  if (state !== 'paused') {
    pacer.wake();
    return false;
  }
  // a pad's button is noticed between drawn frames too (its press is kept for the next one)
  input.pollPads();
  return pacer.still(now, `${menu.screen}|${canvas.clientWidth}x${canvas.clientHeight}@${window.devicePixelRatio}|${input.activity}`);
}

function frame(now: number): void {
  requestAnimationFrame(frame); // scheduled first: a bad frame must not kill the loop
  if (pacer.capped(now) || noCoverage) return;
  // The cockpit frame has already been presented behind the opaque overlay.
  const revealing = frameResolved;
  if (revealing) {
    if (splash.finishing) return;
    frameResolved = false;
    splash.hide();
    state = 'flying';
    last = now;
  }
  if (stillPicture(now)) {
    last = now; // the sim stands still meanwhile: no long step after it
    uploads.drain(2);
    idleSkipped = true;
    return;
  }
  profiler.frameStart(now);
  profiler.stage('управление и физика');
  const frameMs = now - last;
  const dt = Math.min(0.05, frameMs / 1000);
  last = now;
  // Average actual frame durations. Averaging reciprocals exaggerates short frames.
  if (frameMs > 0 && !idleSkipped) meanFrameMs += (frameMs - meanFrameMs) * 0.05;
  const fpsAvg = 1000 / meanFrameMs;
  idleSkipped = false;

  renderer.resize(canvas.clientWidth, canvas.clientHeight, window.devicePixelRatio || 1);
  mat4.perspective(proj, (60 * Math.PI) / 180, renderer.width / renderer.height, 0.5, DEPTH_FAR);
  font.setScreenSize(renderer.width, renderer.height);
  vectors.setScreenSize(renderer.width, renderer.height);

  const u = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const sizeKey = `${renderer.width}x${renderer.height}`;
  if (sizeKey !== insetsKey) { insetsKey = sizeKey; insets = safeInsets(); }
  const touchOn = touchShown() && (state === 'flying' || (state === 'loading' && spawned)) && menu.screen === 'none';
  const attrLines = attribution(u);
  touch.setLayout(renderer.width, renderer.height, u, canvas.clientWidth, insets, attrLines.length);
  // a band of touch controls across the bottom (a phone held upright): the view's centre is raised to
  // the middle of what is left, an off-centre projection, so the horizon and the conformal HUD sit there
  const viewShift = touchOn ? touch.layout.reserve.bottom / 2 : 0;
  proj[9] = (-2 * viewShift) / renderer.height;
  menu.takeScroll(input);
  menu.layoutPreview(renderer.width / canvas.clientWidth, ATTRIBUTION);
  // Centre the showroom camera on the aircraft's part of the panorama.
  if (state === 'menu' && menu.preview) {
    const p = menu.preview;
    proj[8] = -(((p.x + p.w / 2) / renderer.width) * 2 - 1);
    proj[9] = -(1 - ((p.y + p.h / 2) / renderer.height) * 2);
  }

  presetNow = state === 'menu' ? menu.config.weather : start.weather;
  input.pollPads();
  const fingers = touchOn ? touch.update(input.touches, controls.throttle) : undefined;
  let flight: FlightControls = controls.update(dt, input, settings, canvas.clientWidth, canvas.clientHeight, fingers);
  if (controls.justPressed('autopilot') && state === 'flying') {
    apOn = !apOn;
    if (apOn) autopilot.engage(model);
    else autopilot.stopLanding();
  }
  // L: autoland on the nearest reference airfield (within 80 km), approaching along its runway heading
  if (!autopilot.landing) landingIls = null;
  let ilsLanding = false;
  if (controls.justPressed('autoland') && state === 'flying' && !model.onGround) {
    // the tuned ILS when it is received, else the nearest one within 80 km
    const own = ownLatLon();
    const tuned = nav1?.kind === 'ILS' && receive(nav1, own, model.pos[1]).inRange ? nav1 : null;
    const ils = tuned ?? navDb.inRange(own, model.pos[1], ['ILS']).find((r) => r.distM < 80000)?.nav ?? null;
    if (ils) {
      tuneNav1(ils);
      landingIls = ils;
      landingField = null;
      const [e, n] = latLonToEnu(chunks.origin, ils.lat, ils.lon, 0);
      autopilot.startLanding(model, e, -n, ils.course!);
      apOn = true;
      hudMode = 'APP';
      ilsLanding = true;
    }
  }
  if (controls.justPressed('autoland') && state === 'flying' && !model.onGround && !ilsLanding) {
    let best: (typeof AIRFIELDS)[number] | null = null;
    let bestD = 80000;
    for (const af of AIRFIELDS) {
      const [e, n] = latLonToEnu(chunks.origin, af.lat, af.lon, 0);
      const d = Math.hypot(e - model.pos[0], -n - model.pos[2]);
      if (d < bestD) { bestD = d; best = af; }
    }
    if (best) {
      const [e, n] = latLonToEnu(chunks.origin, best.lat, best.lon, 0);
      landingField = best;
      autopilot.startLanding(model, e, -n, best.hdg);
      apOn = true;
      hudMode = 'APP';
    }
  }
  const landingAt = landingIls ?? landingField;
  if (apOn && autopilot.landing && landingAt) {
    const [e, n] = latLonToEnu(chunks.origin, landingAt.lat, landingAt.lon, 0);
    autopilot.moveThreshold(e, -n);
    if (autopilot.landing === 'rollout' && model.onGround && model.speed < 1) {
      apOn = false;
      autopilot.stopLanding();
    }
  }
  // stick deflection by the pilot takes over; the autopilot only flies hands-off
  // (touchdown itself: the autopilot only switches final -> rollout on its next update)
  const landingRoll = autopilot.landing === 'rollout' || (autopilot.landing === 'final' && model.onGround);
  if (apOn && (Math.abs(flight.pitch) > 0.25 || Math.abs(flight.roll) > 0.25 || state !== 'flying' || (model.onGround && !landingRoll))) {
    apOn = false;
    autopilot.stopLanding();
  }
  if (spawned && state === 'flying') hudNav = updateNav(now);
  if (apOn) {
    flight = autopilot.update(dt, model, flight);
    controls.syncSystems(flight.gearDown, flight.flaps);
  }
  if (menu.screen === 'none') {
    input.consumeClick(); // flight drags must not fire menu buttons later
    input.consumeKey();
  }

  if (controls.justPressed('mute')) {
    settings.sound = !settings.sound;
    audio.setMuted(!settings.sound);
    saveSettings(settings);
  }
  for (const [action, mode] of camActions) {
    if (controls.justPressed(action) && state === 'flying') rig.setMode(mode, model);
  }
  if (controls.justPressed('camNext') && state === 'flying') {
    rig.setMode(CAM_ORDER[(CAM_ORDER.indexOf(rig.mode) + 1) % CAM_ORDER.length], model);
  }
  if (controls.justPressed('pause') && spawned && (state === 'flying' || state === 'paused')) {
    if (menu.screen === 'settings') menu.screen = 'pause';
    else if (state === 'paused') { state = 'flying'; menu.screen = 'none'; }
    else { state = 'paused'; menu.screen = 'pause'; }
  }
  if (state === 'crashed') {
    if (controls.justPressed('restart')) respawn();
    if (controls.justPressed('newPoint')) {
      window.location.hash = '';
      window.location.reload();
    }
    // respawn() leaves 'crashed' state; without this check the crash screen reappeared blank over the new flight
    if (state === 'crashed' && now - crashTime > 1000 && menu.screen !== 'crashed') {
      menu.crashReason = model.crashReason;
      menu.screen = 'crashed';
    }
  }

  if (rimLab.time) {
    simTime = rimLab.time;
    rimLab.time = undefined;
    lastSunUpdate = 0;
  }
  let reportCrash = false;
  if (state === 'flying' && spawned && !rimLab.frozen) {
    // feed the air model whenever new weather arrives; until then it is the calm standard atmosphere
    const wNow = weatherInForce();
    if (wNow) {
      renderer.turbineYaw = ((wNow.windFromDeg - 90) * Math.PI) / 180;
      rotorSpeed = turbineSpin(wNow.windMs);
    } else rotorSpeed = 0;
    if (wNow !== airSource && (wNow !== undefined || !airForced)) {
      if (wNow) {
        airSource = wNow;
        air.set(airConditions(wNow, weather.tempOverride, Math.max(0, ground.heightAt(wNow.at.lon, wNow.at.lat) ?? 0)));
      } else if (weather.tempOverride !== undefined) {
        // no data yet but a forced temperature: still air at that temperature
        airForced = true;
        const elevation = Math.max(0, ground.heightAt(camWorld.latLon.lon, camWorld.latLon.lat) ?? 0);
        air.set({ elevation, tempC: weather.tempOverride, windFromDeg: 0, windMs: 0, gustMs: 0 });
      }
    }
    const damageBefore = model.damage.length;
    model.update(dt, flight, (p, surfaceOnly) => ground.probe(p, surfaceOnly), air, turbineStep);
    if (model.damage.length > damageBefore) {
      audio.touchdown(true); // the bang of a part letting go
    }
    if (isAirTrafficEnabled()) {
      const ownGeo = enuToLatLon(chunks.origin, model.pos[0], -model.pos[2], model.pos[1]);
      airTraffic.airports.syncNavDb(navDb);
      const trafficDt = dt * menu.config.timeAccel;
      const steps = Math.max(1, Math.min(8, Math.ceil(trafficDt / 0.05)));
      const subDt = trafficDt / steps;
      const baseSimTimeS = simTime.getTime() / 1000;
      const windFrom = wNow?.windFromDeg ?? 270;
      const lightsNow = sun.elevationDeg < WINDOWS.ON_ELEVATION_DEG;
      for (let s = 0; s < steps; s++) {
        airTraffic.update(subDt, {
          origin: chunks.origin,
          camPos: model.pos,
          player: {
            lat: ownGeo.lat,
            lon: ownGeo.lon,
            altM: model.pos[1],
            headingDeg: model.headingDeg,
            speedMs: model.speed,
            onGround: model.onGround,
          },
          windFromDeg: windFrom,
          lightsOn: lightsNow,
          groundAt: groundAtLatLon,
          simTimeS: baseSimTimeS + s * subDt,
        });
      }
      for (const ac of airTraffic.aircraft) {
        if (ac.destroyed || ac.distM > 250) continue;
        const hit = collideWithTraffic(model, {
          cfg: AIRCRAFT[ac.aircraftId],
          pos: ac.pos,
          vel: ac.vel,
          quat: ac.quat,
        }, dt);
        if (hit) {
          ac.destroyed = true;
          if (!model.crashed) audio.touchdown(true);
        }
      }
    }
    simTime = new Date(simTime.getTime() + dt * 1000 * menu.config.timeAccel);
    if (flight.gearDown !== prevGear || flight.flaps !== prevFlaps) audio.gear();
    prevGear = flight.gearDown;
    prevFlaps = flight.flaps;
    if (model.touchdownTimer > 0 && prevTouchdown <= 0) audio.touchdown(model.touchdownSink > 2.5);
    prevTouchdown = model.touchdownTimer;
    if (model.crashed) {
      state = 'crashed';
      crashTime = now;
      vec3.copy(crashPos, model.pos);
      audio.crash();
      reportCrash = true;
    }
    // keep inside the Mercator-valid band
    if (Math.abs(camWorld.latLon.lat) > 85) {
      const ll = { lat: Math.sign(camWorld.latLon.lat) * 85, lon: camWorld.latLon.lon };
      const [e, n] = latLonToEnu(chunks.origin, ll.lat, ll.lon, 0);
      model.pos[0] = e;
      model.pos[2] = -n;
      model.vel[0] = 0;
      model.vel[2] = 0;
    }
  }
  if (spawned) aircraftRenderer.spin(model, flight.throttle, state === 'paused' ? 0 : dt);

  camWorld.latLon = enuToLatLon(chunks.origin, model.pos[0], -model.pos[2], model.pos[1]);
  camWorld.alt = model.pos[1];
  if (chunks.rebaseIfNeeded(camWorld)) {
    camWorld.latLon = enuToLatLon(chunks.origin, model.pos[0], -model.pos[2], model.pos[1]);
  }
  if (state === 'loading') camWorld.latLon = spawnAt;
  if (!searchingIndex) ground.update(camWorld.latLon, now);

  if (state === 'menu' && menu.screen === 'start') {
    // The preview follows the selected place and time of day.
    const ll = startLocation(menu.config);
    const key = `${menu.config.timeOfDay}|${ll.lat}|${ll.lon}`;
    if (key !== previewKey) {
      previewKey = key;
      simTime = timeForPreset(menu.config.timeOfDay, ll, new Date());
      sunLoc = ll;
      lastSunUpdate = 0;
    }
  } else {
    sunLoc = camWorld.latLon;
  }
  weather.update(sunLoc, now);

  const anchor = towerAnchor(camWorld.latLon);
  const [te, tn] = latLonToEnu(chunks.origin, anchor.lat, anchor.lon, 0);
  vec3.set(towerPos, te, (ground.heightAt(anchor.lon, anchor.lat) ?? 0) + 2, -tn);

  let view: mat4;
  let camPos: vec3;
  if (state === 'menu') {
    // the chosen aircraft on show in the sky (SHOW), the camera turning round it
    const { model: m, radius } = shownAircraft();
    const a = (now / 1000) * SHOW.TURN;
    const d = showDistance(radius);
    vec3.copy(menuTarget, m.pos);
    vec3.set(menuCamPos, m.pos[0] + Math.cos(a) * Math.cos(SHOW.TILT) * d, m.pos[1] + Math.sin(SHOW.TILT) * d, m.pos[2] + Math.sin(a) * Math.cos(SHOW.TILT) * d);
    mat4.lookAt(menuView, menuCamPos, menuTarget, vec3.fromValues(0, 1, 0));
    view = menuView;
    camPos = menuCamPos;
  } else if (state === 'crashed') {
    const t = (now - crashTime) / 1000;
    const a = t * 0.3;
    vec3.set(crashCamPos, crashPos[0] + Math.cos(a) * 90, crashPos[1] + 35, crashPos[2] + Math.sin(a) * 90);
    const cll = enuToLatLon(chunks.origin, crashCamPos[0], -crashCamPos[2], crashCamPos[1]);
    const gh = ground.heightAt(cll.lon, cll.lat);
    if (gh !== undefined) crashCamPos[1] = Math.max(crashCamPos[1], gh + 25);
    mat4.lookAt(crashView, crashCamPos, crashPos, vec3.fromValues(0, 1, 0));
    view = crashView;
    camPos = crashCamPos;
  } else {
    rig.update(model, state === 'paused' ? 0 : dt, input, towerPos);
    view = rig.view;
    camPos = rig.pos;
  }
  if (spawned) audio.update(model, flight, now / 1000, vec3.distance(model.pos, camPos));
  if (state !== 'menu' && spawned && isAirTrafficEnabled()) {
    airTraffic.syncWorld(chunks.origin, camPos);
  }

  profiler.stage('тайлы: выбор и загрузка');
  const mode = graphics.options.detail;
  const density = mode === 'auto' ? osm.nearbyBuildingIndices(camWorld.pos) : 0;
  const denseCity = cityDetail.apply(mode, graphics.constrainedDevice, density, camWorld.latLon, camWorld.alt);
  // a detailed (z14) tile is shown only once its OSM is ready; until then its coarse parent stands in
  // the menu's backdrop has no land: no tiles are asked for it
  const land = state !== 'menu' && !searchingIndex;
  let lodReady = false;
  if (land) {
    lodReady = chunks.update(camWorld, view, proj, now, (key) => osm.ready(key), camPos,
      state === 'loading' || revealing ? departure.split : undefined);
    osm.update(camWorld, view, proj, now, chunks.origin, chunks.detailTiles, chunks.shownDetail, 3 * u, camPos);
    const detailKeys = new Set(chunks.detailTiles.map((t) => `${t.z}/${t.x}/${t.y}`));
    farOsm.update(camWorld, view, proj, now, chunks.origin, farOsmTiles(camWorld.latLon, camWorld.alt, detailKeys), chunks.shownDetail, camPos, 3 * u);
  }

  if (state === 'loading') {
    const progress = departureProgress(departure, osm.chunks, chunks.chunks, chunks.shownDetail, key => lodReady && ground.readyAt(key));
    splash.update(progress, findRunway, searchingIndex);
    if (searchingIndex) {
      profiler.frameEnd();
      return;
    }
    if (progress.missing) {
      // No archive covers this departure. The splash offers reload or another location.
      noCoverage = true;
      profiler.frameEnd();
      return;
    }
    const waitingForForecast = startMayHaveClouds && weather.awaitingFirstForecast && now < startForecastDeadline;
    if (findRunway || !progress.ready || !spawned || waitingForForecast) {
      if (findRunway && progress.osmCount === departure.keys.length) snapToRunway();
      else if (!findRunway && progress.ready && !spawned) spawn();
      // Keep the streaming queues moving without drawing an incomplete world.
      uploads.drain(3);
      profiler.frameEnd();
      return;
    }
  }

  profiler.stage('облака: тайлы');
  clouds.setLayers(cloudLayers(cloudInput()));
  // A late first forecast replaces the provisional heights in one frame.
  const firstCloudForecast = !cloudsHaveForecast && weather.current !== undefined;
  cloudsHaveForecast ||= firstCloudForecast;
  if (state === 'loading' || firstCloudForecast) clouds.snapAltitudes();
  else clouds.easeAltitudes(dt);
  // the clouds drift with the wind at their height (the clock runs as fast as the sim's)
  const cloudDt = state === 'flying' && !rimLab.frozen ? dt * menu.config.timeAccel : state === 'menu' ? dt : 0;
  if (cloudDt > 0) clouds.advance(cloudDt, (alt) => air.meanWind(alt, alt - air.surfaceElevation));
  const camLatLon = enuToLatLon(chunks.origin, camPos[0], -camPos[2], camPos[1]);
  if (land) clouds.update(camLatLon, chunks.origin, view, proj);

  profiler.stage('осадки, видимость, гроза');
  const wx = weatherInForce();
  if (wx && state === 'menu') {
    renderer.turbineYaw = ((wx.windFromDeg - 90) * Math.PI) / 180;
    renderer.turbineAngle = (renderer.turbineAngle + turbineSpin(wx.windMs) * dt) % (2 * Math.PI);
  }
  const falling = wx?.precipKind ?? 'none';
  const fallRate = wx?.precipMmH ?? 0;
  renderer.wetness = rainWetness(falling, fallRate);
  let cloudBase: number | undefined;
  for (const l of clouds.current) if (cloudBase === undefined || l.base < cloudBase) cloudBase = l.base;
  wetHere = wx ? precipAltitudeFactor(camPos[1], cloudBase, baseY) : 0;
  renderer.sunDeck = sunBlockingDeck(clouds.current);
  decksHere = underDecks(camPos[1], clouds.current);
  {
    // the fog eases toward what the weather lets one see from here
    const seen = Math.min(wx?.visibilityM ?? Infinity, precipVisibilityM(falling, fallRate));
    const target = FOG_CLEAR.end + (fogRange(seen).end - FOG_CLEAR.end) * wetHere;
    fogEndM += (target - fogEndM) * (1 - Math.exp(-dt / 2));
    fogStartM = (fogEndM * FOG_CLEAR.start) / FOG_CLEAR.end;
    // and the haze in the air toward the weather's (haze.ts: its aerosol, a misty visibility)
    renderer.hazeDensity += (hazeDensity(wx) - renderer.hazeDensity) * (1 - Math.exp(-dt / 2));
  }
  // the particles fall and drift with the wind while the camera flies through them
  const particles = precipParticles(falling, fallRate);
  const moving = state === 'paused' || rimLab.frozen ? 0 : dt;
  camMotion.update(camPos, moving);
  if (particles.count > 0) {
    const wind = air.meanWind(camPos[1], Math.max(0, camPos[1] - baseY));
    // the menu's and the wreck's orbits are not flights through the air: there the camera stands
    const flown = state === 'menu' || state === 'crashed' ? undefined : camMotion.vel;
    const rel = precipDrift(wind, particles.fall, flown);
    const reach = Math.min(1, particles.box / 3 / Math.max(1e-6, Math.hypot(rel[0], rel[1], rel[2]) * particles.exposure));
    for (let i = 0; i < 3; i++) {
      precipOffset[i] = (((precipOffset[i] + rel[i] * moving) % particles.box) + particles.box) % particles.box;
      precipStreak[i] = rel[i] * particles.exposure * reach;
    }
  }
  // a thunderstorm strikes in real time; its thunder follows by the distance
  const strike = lightning.update(now / 1000, wx?.thunder === true && state !== 'paused');
  if (strike && state === 'flying') audio.thunder(strike, view);
  const skyFlash = lightning.flash(now / 1000);

  profiler.stage('солнце, погода, палитра');
  // fast clocks need a finer refresh than the 1 s default or the sky visibly steps
  // climbing or sinking through a deck changes the light at once, not at the next refresh
  if (Math.abs(decksHere.light - decksLit.light) > 0.01 || Math.abs(decksHere.under - decksLit.under) > 0.03) lastSunUpdate = 0;
  if (now - lastSunUpdate > (menu.config.timeAccel > 1 && state === 'flying' ? 100 : 1000)) {
    lastSunUpdate = now;
    updateLight();
  }
  if (menu.screen === 'pause') {
    const hh = simTime.toISOString().slice(0, 16).replace('T', ' ');
    menu.clockText = `${hh} UTC  SUN ${Math.round(sun.elevationDeg)}\u00B0  MOON ${Math.round(moon.illumination * 100)}% ${Math.round(moon.elevationDeg)}\u00B0`;
  }
  const flashing = state === 'crashed' && now - crashTime < 150;
  profiler.stage('тени');
  const shadowBase = baseGround(camPos[1]).y;
  renderer.cityFlight = denseCity && camPos[1] - shadowBase > (renderer.cityFlight ? 95 : 120);
  if (renderer.beginShadows(camPos, shadowBase, view, sunDir)) {
    if (land) {
      chunks.drawShadows(renderer, camPos);
      osm.drawShadows(renderer, camPos);
      farOsm.drawShadows(renderer, camPos);
      clouds.drawShadows(renderer);
    }
    if (state !== 'crashed' && spawned) aircraftRenderer.drawShadow(renderer, model);
    if (state !== 'menu' && spawned && isAirTrafficEnabled()) {
      airTrafficRenderer.drawShadows(renderer, airTraffic.aircraft);
    }
    renderer.endShadows();
  }
  profiler.stage('начало кадра: LUT, очистка');
  // lightning: the frame is lit brighter for the instants of its flashes
  let frameLut = lut;
  let frameLight = light;
  let framePalette = palette;
  if (skyFlash > 0 && !flashing) {
    framePalette = brighter(palette, (wetHere > 0.5 ? 0.9 : 0.4) * skyFlash);
    ({ lut: frameLut, light: frameLight } = lightingOf(framePalette));
  }
  applyFlameColors(frameLut, now / 1000);
  renderer.beginFrame(flashing ? flashLut : frameLut, flashing ? FLASH_LIGHT : frameLight);
  const lightsOn = sun.elevationDeg < WINDOWS.ON_ELEVATION_DEG;
  // Static scenery shares a local grid of street lamps instead of per-face glow.
  renderer.nightGlow = false;
  renderer.setStreetLighting(lightsOn, palette.lightMul, palette.tint);
  if (lightsOn) streetFeed.update(camPos[0], camPos[2], osm.lampSets(), (map, cx, cz) => renderer.setStreetLight(map, cx, cz));
  // the windows come on over about an hour either side of the lamps (palette.ts windowsOn), by
  // the sun's climb or fall now
  const sunRateDegH = (sunPosition(new Date(simTime.getTime() + 60000), sunLoc).elevationDeg - sun.elevationDeg) * 60;
  const windowsOnNow = windowsOn(sun.elevationDeg, sunRateDegH);
  // by day under a thunderstorm people turn the lights on: a few windows, nothing else
  const stormDay = !lightsOn && weatherInForce()?.thunder === true;
  const localHour = solarHour(simTime, sunLoc.lon);
  renderer.setWindowLighting(litShare(localHour), windowsOnNow, stormDay);
  // before the dusk, after the dawn: the windows of the day's facades, near and far
  const duskWindows = !lightsOn && windowsOnNow > 0;
  // the traffic lights' cycle: the sim clock, and their night duty by the local solar hour
  osm.simSeconds = simTime.getTime() / 1000;
  osm.localHour = localHour;
  renderer.time = now / 1000;
  renderer.originLat = chunks.origin.lat;
  renderer.puddles.update(chunks.origin);
  renderer.season = seasonOf(simTime);
  renderer.vegetationDryness = vegetationDryness(camWorld.latLon.lat, camWorld.latLon.lon, renderer.season);
  renderer.seasonCooling = seasonCoolingOf(simTime);
  {
    // autumn under cloud: the ground's own colours (palette.ts AUTUMN_OVERCAST); the sun through a deck overhead
    const shift = seasonShift(autumnOf(simTime, camLatLon.lat), sunnyNow());
    renderer.greenShift = shift.green;
    renderer.earthShift = shift.earth;
    renderer.deckSun = cloudSun(sunDir[1]);
    const winter = winterOf(simTime, camLatLon.lat);
    renderer.roadShift = WINTER_ROAD.map((v) => v * winter);
  }
  renderer.rim = flashing ? NO_RIM : rimFrame(rim, palette, sunColour(sun.elevationDeg), sun.elevationDeg);
  profiler.stage('небо');
  const skyGround = baseGround(camPos[1]);
  renderer.cloudGlow.update(renderer.complexClouds && land && lightsOn && !flashing && clouds.current.length > 0, camLatLon, chunks.origin, skyGround.y, now);
  renderer.setWaterWind(wx?.windFromDeg, wx?.windMs);
  renderer.drawSky(view, proj, camPos, sunDir, moonDir, skyGround);
  if (!flashing) {
    toGlMat3(skyMatrix(simTime, sunLoc), skyMat);
    renderer.drawStars(skyMat, limitingMagnitude(sun.elevationDeg, moon.elevationDeg, moon.illumination), u);
  }
  if (state === 'menu' && (menu.banner || menu.screen === 'consent')) {
    menuPanorama ??= new MenuPanorama(gl);
    menuPanorama.draw(menu.banner ?? { x: 0, y: 0, w: renderer.width, h: renderer.height }, renderer.width, renderer.height);
  }
  renderer.rimWeight = rim.terrain;
  renderer.vegetationBlend = land && chunks.grassEnabled
    ? vegetationBlend(camPos[1] - (ground.heightAt(camLatLon.lon, camLatLon.lat) ?? skyGround.y))
    : 0;
  profiler.stage('рельеф');
  if (land) chunks.draw(renderer, view, proj, camPos, lightDir, fogStartM, fogEndM, detail.houseRadiusM);
  if (land && chunks.grassEnabled && renderer.vegetationBlend < 1) {
    profiler.stage('трава');
    renderer.drawGrass(chunks.grassSurfaces(camPos, osm.grassDrapes(camPos, chunks)), osm.grassMasks(camPos), view, proj, camPos,
      fogStartM, fogEndM, wx?.windFromDeg, wx?.windMs);
  }
  renderer.rimWeight = rim.objects;
  renderer.rimTreeWeight = rim.trees;
  profiler.stage('OSM: здания, дороги, вода, деревья, огни');
  if (land) {
    osm.draw(renderer, view, proj, camPos, lightDir, fogStartM, fogEndM, lightsOn, 3 * u, stormDay || duskWindows, duskWindows, chunks);
    farOsm.draw(renderer, view, proj, camPos, lightsOn, 3 * u, fogStartM, fogEndM, duskWindows);
    if (spawned && !audio.muted && audio.ambience?.due) {
      const agl = Math.max(0, camPos[1] - (groundAtLatLon(camLatLon) ?? skyGround.y));
      audio.ambience.update({
        eye: camPos, view, velocity: camMotion.vel, agl, chunks, osm, wetHere,
        airborne: state !== 'crashed' && !model.onGround,
        cockpit: state !== 'crashed' && rig.mode === 'cockpit',
        weather: wx, wind: air.meanWind(camPos[1], agl), sunElevationDeg: sun.elevationDeg,
        aircraft: isAirTrafficEnabled() ? airTraffic.aircraft : undefined,
      });
    }
    profiler.stage('облака');
    clouds.draw(renderer, view, proj, camPos, lightDir, fogStartM, fogEndM);
  }
  renderer.rimWeight = rim.aircraft;
  profiler.stage('самолёт');
  if (rig.mode !== 'cockpit' && state !== 'crashed' && spawned) {
    renderer.outlined = true; // the silhouette rim: buildings and aircraft only
    aircraftRenderer.draw(renderer, model, view, proj, camPos, lightDir, flight.throttle, now / 1000);
    renderer.outlined = false;
  } else if (state === 'menu' && menu.preview) {
    renderer.outlined = true;
    aircraftRenderer.draw(renderer, shownAircraft().model, view, proj, camPos, lightDir, 0, now / 1000);
    renderer.outlined = false;
  }
  if (state !== 'menu' && spawned && isAirTrafficEnabled()) {
    airTrafficRenderer.draw(renderer, airTraffic.aircraft, chunks.origin, view, proj, camPos, lightDir, fogStartM, fogEndM, now / 1000);
  }

  if (land && lightsOn) {
    profiler.stage('маяки');
    osm.drawLighthouseLights(renderer, view, proj, camPos, 3 * u, now / 1000);
  }

  if (particles.count > 0 && wetHere > 0 && !flashing) {
    profiler.stage('осадки');
    const snow = falling === 'snow';
    const c = shadeColour(snow ? [246, 248, 252] : [206, 220, 238], 11, framePalette);
    renderer.drawPrecip(view, proj, camPos, {
      count: particles.count * wetHere, box: particles.box, offset: precipOffset, streak: precipStreak,
      widthPx: snow ? 2 * u : u, rgb: [c[0] / 255, c[1] / 255, c[2] / 255],
    });
  }
  // inside a cloud: white out (not in the menu backdrop, whose orbit may cut through one)
  if (state !== 'menu' && !flashing) {
    const veil = clouds.density(camLatLon, camPos[1]);
    if (veil > 0) {
      const c = shadeColour([(CLOUD_RGB >> 16) & 255, (CLOUD_RGB >> 8) & 255, CLOUD_RGB & 255], 8, palette);
      renderer.drawVeil(veil, [c[0] / 255, c[1] / 255, c[2] / 255]);
    }
  }
  profiler.stage('пост-проход: силуэт, MSAA');
  renderer.beginOverlay();
  // the bolt of a strike, seen from under the clouds while it flashes: from the cloud base to the ground
  if (skyFlash > 0 && wetHere > 0.5 && lightning.last && !flashing) {
    const s = lightning.last;
    const b = (s.bearingDeg * Math.PI) / 180;
    const height = Math.max(300, (cloudBase ?? baseY + 2000) - baseY);
    const pts: [number, number][] = [];
    for (const [side, up] of boltPath(s.seed)) {
      vec3.set(
        boltPoint,
        camPos[0] + s.distanceM * Math.sin(b) + side * height * Math.cos(b),
        baseY + up * height,
        camPos[2] - s.distanceM * Math.cos(b) + side * height * Math.sin(b),
      );
      vec3.transformMat4(boltPoint, boltPoint, view);
      if (boltPoint[2] > -1) { pts.length = 0; break; } // behind the camera
      vec3.transformMat4(boltPoint, boltPoint, proj);
      pts.push([(boltPoint[0] * 0.5 + 0.5) * renderer.width, (0.5 - boltPoint[1] * 0.5) * renderer.height]);
    }
    if (pts.length > 1) vectors.polyline(pts, 2 * u, HUD_WHITE);
  }
  profiler.stage('HUD, меню, карта');
  const pad = 8 * u;
  const reserve = touchOn ? touch.layout.reserve : { right: 0, bottom: 0, left: 0 };
  if (spawned && (state === 'flying' || state === 'loading') && rimLab.hud) {
    // the opaque full-screen map covers the HUD: it is not drawn under it
    if (mapMode !== 'full') drawHud(font, vectors, renderer.width, renderer.height, u, {
      model, controls: flight, camera: rig.mode, units: settings.units, now: now / 1000, soundOn: settings.sound,
      autopilot: apOn ? { ...autopilot.targets, mode: autopilot.landing ?? undefined, lateral: autopilot.lateral } : null,
      hudMode, nav: hudNav, fovYDeg: 60,
      weather: { data: weatherInForce(), tempC: weather.tempOverride ?? weatherInForce()?.tempC },
      time: simTime,
      layout: { inset: insets, reserve, boresightY: renderer.height / 2 - viewShift },
    });
    // simple north-up minimap, bottom-left: terrain, reference airfields, own aircraft with heading;
    // Tab puts it over the whole screen, opaque or with the scene showing through
    const own = enuToLatLon(chunks.origin, model.pos[0], -model.pos[2], 0);
    flightMap.lang = settings.lang;
    const span = FLIGHT_MAP_SPANS_M[mapSpanIdx];
    // the corner map keeps following while hidden: the radio stations come from its aerodromes
    flightMap.follow(own, span);
    const tuned = new Set([nav1?.id, adf?.id, landingIls?.id].filter((x): x is string => !!x));
    if (mapMode === 'corner') {
      const mapSize = Math.round(Math.min(renderer.width, renderer.height) * 0.22);
      const mapX = pad + insets.l;
      // above the HUD throttle line at h - 60u; with the touch controls' left column (a phone held
      // sideways) the stick has that corner: under the HUD's two top-left rows instead
      const mapY = reserve.left > 0
        ? insets.t + pad + 58 * u
        : renderer.height - insets.b - reserve.bottom - 68 * u - mapSize;
      flightMap.draw(vectors, font, mapX, mapY, mapSize, u, own, model.headingDeg);
      flightMap.drawNav(vectors, font, mapX, mapY, mapSize, u, navDb.all(), tuned, own);
      if (isAirTrafficEnabled()) {
        flightMap.drawTraffic(vectors, font, mapX, mapY, mapSize, u, airTraffic.mapItems(), model.pos[1], settings.units === 'metric', span <= 40000);
      }
      font.text(`N  ${span / 1000} KM`, mapX, mapY - 18 * u, u, HUD_GREEN);
    } else {
      // the HUD (when drawn) goes under the map's symbols and labels
      vectors.flush();
      font.flush();
      // the whole screen but the margins: below the HUD's two top-left rows (aircraft, HUD mode), above
      // the attribution row (and in dev the stats row over it)
      const mapY = insets.t + pad + 40 * u;
      const mapW = renderer.width - 2 * pad - insets.l - insets.r;
      const mapH = renderer.height - insets.b - mapY - pad - (import.meta.env.DEV ? 38 : 20) * u;
      const fullSpan = span * FULL_MAP_SPAN_SCALE;
      fullMap.lang = settings.lang;
      fullMap.opaque = mapMode === 'full';
      fullMap.aspect = mapW / mapH;
      fullMap.follow(own, fullSpan);
      if (mapMode === 'full') vectors.fillRect(0, 0, renderer.width, renderer.height, MAP_BACKDROP);
      fullMap.draw(vectors, font, pad + insets.l, mapY, mapW, u, own, model.headingDeg);
      fullMap.drawNav(vectors, font, pad + insets.l, mapY, mapW, u, navDb.all(), tuned, own);
      if (isAirTrafficEnabled()) {
        fullMap.drawTraffic(vectors, font, pad + insets.l, mapY, mapW, u, airTraffic.mapItems(), model.pos[1], settings.units === 'metric', true);
      }
      font.text(`N  ${fullSpan / 1000} KM`, pad + insets.l + 4 * u, mapY + 4 * u, u, HUD_GREEN);
    }
  }
  if (spawned && touchOn) {
    // the touch controls over the HUD and the map
    vectors.flush();
    font.flush();
    const lit = new Set<Action>();
    if (flight.gearDown) lit.add('gear');
    if (flight.flaps) lit.add('flaps');
    if (apOn) lit.add('autopilot');
    if (autopilot.landing) lit.add('autoland');
    if (flight.speedbrake) lit.add('speedbrake');
    if (flight.brakes) lit.add('brakes');
    if (mapMode !== 'corner') lit.add('mapMode');
    if (hudMode === 'APP') lit.add('hudMode');
    touch.draw(vectors, font, u, settings.lang, flight.throttle, lit, input.touches, cfg.thrustAfterburner > cfg.thrustDry ? 0.85 : undefined);
  }
  if (menu.screen !== 'none') {
    menu.footRows = attrLines.length + (import.meta.env.DEV ? 1 : 0);
    menu.draw(renderer.width, renderer.height, u, canvas.clientWidth, canvas.clientHeight, input, spawned ? camWorld.latLon : undefined, insets, controls);
  }
  if (import.meta.env.DEV && rimLab.hud && menu.screen !== 'start') {
    const st = chunks.stats;
    const os = osm.stats;
    const fs = farOsm.stats;
    font.text(
      `FPS ${Math.round(fpsAvg)}  DRAW ${st.drawCalls + os.drawCalls + farOsm.drawCalls + clouds.drawCalls}  BUF ${st.gpuBuffers}  OSM ERR ${os.errors}  FAR ${fs.ready}/${fs.chunks}  ${state.toUpperCase()}`,
      // a row above the attribution (which fills the bottom row or rows) and below the throttle readout
      pad + insets.l, renderer.height - pad - insets.b - (16 + 18 * attrLines.length) * u, u, HUD_GREEN,
    );
  }
  const creditColour = menu.screen === 'none' ? HUD_GREEN : MENU.muted;
  if (menu.screen !== 'start') attrLines.forEach((line, i) => {
    font.text(line, renderer.width - font.measure(line, u) - pad - insets.r, renderer.height - pad - insets.b - (16 + i * 18) * u, u, creditColour);
  });
  font.flush();
  vectors.flush();
  profiler.stage('вывод на экран');
  renderer.resolve();
  // Callbacks from the consent or restart menu may have started loading during this draw.
  if (state === 'loading' && spawned && !gl.isContextLost()) {
    splash.finish();
    frameResolved = true;
  }
  profiler.end();
  if (consent === 'yes' && spawned && state !== 'menu') {
    mat4.copy(renderedFlight.view, view);
    vec3.copy(renderedFlight.eye, camPos);
    quat.copy(renderedFlight.attitude, model.quat);
    vec3.copy(renderedFlight.velocity, model.vel);
    renderedFlight.origin = chunks.origin;
    renderedFlight.location = camWorld.latLon;
    renderedFlight.altM = model.pos[1];
    renderedFlight.onGround = model.onGround;
    renderedFlight.airspeedMs = model.airspeed;
    renderedFlight.gear = model.actuators.gear;
    renderedFlight.time = simTime;
    renderedFlight.weather = presetNow;
    renderedFlight.mode = state === 'crashed' ? 'crash' : rig.mode;
  }
  if (reportCrash) telemetry.report({ kind: 'crash', reason: model.crashReason, aircraft: cfg.id });
  telemetry.tick(now, fpsAvg, chunks.stats.drawCalls + osm.stats.drawCalls + farOsm.drawCalls);

  if (spawned && state === 'flying' && !rimLab.active && now - lastUrlUpdate > 1000) {
    lastUrlUpdate = now;
    const ll = camWorld.latLon;
    // on the ground the link is a ground start (alt 0), not an air start at ground level
    history.replaceState(
      null, '',
      `#${ll.lat.toFixed(5)},${ll.lon.toFixed(5)},${model.onGround ? 0 : Math.round(model.pos[1])},${Math.round(model.headingDeg)},${cfg.id},${Math.floor(simTime.getTime() / 1000)},${cfg.insigniaId ?? ''},${cfg.loadoutId ?? ''},${start.weather === 'real' ? '' : start.weather}`,
    );
  }
  // Submit the picture before spending any of this frame's spare time on streaming.
  profiler.stage('загрузка буферов');
  if (!frameResolved) uploads.drain(state === 'flying' ? 0.8 : 3);
  profiler.frameEnd();
}

requestAnimationFrame(frame);
