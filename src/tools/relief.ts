/**
 * Relief inspector: the simulator's own terrain and OSM pipeline — ChunkManager, OsmManager, the
 * workers, the mesh cache and the world shaders — drawn in an orthographic projection, so seams,
 * level-of-detail boundaries and whole neighbourhoods of tiles can be looked at from above.
 * Levels of detail are chosen from the view's centre and a reference altitude, or from the flying camera.
 */
import { FramePacer } from '../engine/frame-pace';
import { mat4, quat, vec3, vec4 } from 'gl-matrix';
import type { HdrBlocker } from '../engine/output-mode';
import { autumnOf, brighter, cloudSun, frameLighting, litShare, moonLightOn, overcastSky, paletteAt, RAMP, seasonCoolingOf, seasonOf, seasonShift, shadeColour, solarHour, sunColour, sunniness, tulipBloomOf, windowsOn, winterOf, WINDOWS, WINTER_ROAD } from '../engine/palette';
import { StreetLightFeed } from '../world/street-light';
import { rim, rimFrame } from '../engine/rim';
import { Renderer } from '../engine/renderer';
import { DEPTH_FAR, REVERSED_NEAR } from '../engine/shaders';
import { vegetationBlend } from '../engine/grass';
import { parseMapLink, RELIEF_TILES_ACROSS } from '../ui/map-links';
import { DENSITY_MAX, DENSITY_STEP, GraphicsPreferences } from '../ui/graphics-settings';
import { CloudField } from '../world/cloud-field';
import { CLOUD_RGB, cloudLayers, deckHorizon, sunBlockingDeck, underDecks } from '../world/clouds';
import { hazeDensity } from '../world/haze';
import { ChunkManager, type CameraWorld, type Chunk } from '../world/chunks';
import { CityDetail, DETAIL_MODES, detail, detailFor, type DetailMode } from '../world/detail';
import { FarElevation } from '../world/far-elevation';
import { farOsmTiles } from '../world/far-osm';
import { FarOsmManager } from '../world/far-osm-manager';
import { enuToLatLon, gridLatLon, latLonToEnu, tileBounds, tileCenter, tileSizeMeters, type LatLon, type Tile } from '../world/geodesy';
import { Lightning } from '../world/lightning';
import { ALL_OSM_LAYERS, OsmManager, type OsmLayers } from '../world/osm-manager';
import { ALL_STRUCTURES, STRUCTURE_KINDS, STRUCTURE_LABELS, type StructureKind } from '../world/structure-kinds';
import { CameraMotion, FOG_CLEAR, fogRange, gloom, GLOOM_LIGHT, precipAltitudeFactor, precipDrift, precipParticles, precipVisibilityM, rainWetness } from '../world/precipitation';
import { moonPosition, sunPosition } from '../world/sun';
import { DEM_MAX_Z } from '../world/terrain-source';
import { cachedMeshTileKey, deleteCachedMeshes } from '../world/tile-cache';
import { solarClock, solarInstant } from '../world/time-of-day';
import { WeatherService, type Weather } from '../world/weather';
import { applyPreset, parsePreset, type WeatherPreset } from '../world/weather-preset';
import { cruiseSpeed, FLY_KEY_CODES, flyStep, forwardOf, look, noKeys, upOf, type FlyKeys } from './fly-camera';
import { SOURCE } from './presets';
import { WorldAudio } from '../flight/audio';
import { AIRCRAFT, fitAircraft, type AircraftId } from '../flight/aircraft';
import { AircraftRenderer } from '../flight/aircraft-renderer';
import { FlightModel } from '../flight/model';
import { AirTrafficManager } from '../flight/air-traffic';
import { AirportGroundCollector } from '../flight/air-traffic-ground';
import { AirTrafficRenderer, castsTrafficShadow } from '../flight/air-traffic-renderer';
import { DEFAULT_TRAFFIC_SEED } from '../flight/air-traffic-types';
import { NavDb } from '../flight/navaids';
import { AIRFIELDS } from '../ui/minimap';
import { featureName, MapFeatureSource } from '../world/map-features';
import { PmtilesOsm } from '../world/osm-pmtiles';
import { osmRawKey } from '../world/osm-source';
import { parseOverpass, type OverpassJson } from '../world/overpass';
import { getOsmRaw } from '../world/tile-cache';

const DEFAULT_WEATHER: WeatherPreset = 'clear';
const CLOUD: [number, number, number] = [(CLOUD_RGB >> 16) & 255, (CLOUD_RGB >> 8) & 255, CLOUD_RGB & 255];
/** a sun set by hand has no moon with it */
const NO_MOON = new Float32Array([0, -1, 0]);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const D2R = Math.PI / 180;

/** the view looks at its centre from this far; the orthographic far plane is twice that (within DEPTH_FAR) */
const EYE_DISTANCE_M = 90000;
/** the camera looks down from 90° (plan view) to this many degrees above the horizon */
const MIN_ELEVATION_DEG = 15;
const MAX_TILT_DEG = 90 - MIN_ELEVATION_DEG;
const CAM_ALT_MAX_M = 20000;
const SIM_START_ALT_M = 2000;
const SPAN_MIN_M = 200;
const SPAN_MAX_M = 180000;
/** the lights' size in the simulator at its usual 1× HUD scale */
const POINT_SIZE = 3;
/** the lights are on while the sun is below this, degrees (main.ts lightsOn) */
const LIGHTS_ON_SUN_DEG = WINDOWS.ON_ELEVATION_DEG;
/**
 * the sun's fall, degrees an hour, for the windows' dusk ramp (palette.ts windowsOn) when the sun
 * is set by hand and has no clock: a mid-latitude sun near the horizon (Moscow 6-8, the equator 15)
 */
const HAND_SUN_RATE_DEG_H = -10;
const EDGE_NAMES = ['север', 'юг', 'запад', 'восток'];
/** the drawing mode and the layers shown are kept between visits too */
const DISPLAY_STORAGE = 'relief.display';
/** tile outline by zoom, coarse to fine */
const ZOOM_COLOURS = ['#7d8794', '#7d8794', '#8f7fd6', '#5b8def', '#4fc3d9', '#5fd38d', '#f0b54a'];

interface State {
  centre: LatLon;
  /** ground width of the view, metres */
  span: number;
  tilt: number;
  yaw: number;
  /** reference altitude for orthographic LOD, also carried by older inspector links */
  camAlt: number;
  /** the sun and the moon stand where they do at `date`, `minutes`; otherwise the sun is at sunAz, sunEl */
  byTime: boolean;
  /** local mean solar date (YYYY-MM-DD) and minutes into it at the view's centre */
  date: string;
  minutes: number;
  sunAz: number;
  sunEl: number;
  weather: WeatherPreset;
}

/**
 * The address keeps the view: #lat,lon,span km,camera alt,yaw,tilt (degrees), and in free flight
 * also ,fly,alt,heading,pitch[,roll]: the flying camera's height above sea level (m) and orientation
 * (degrees); lat,lon are then the flying camera's own place. #z/x/y opens a tile.
 */
function parseHash(): Partial<State> {
  const h = location.hash.slice(1);
  const tile = /^(\d+)\/(\d+)\/(\d+)$/.exec(h);
  if (tile) {
    const t = { z: +tile[1], x: +tile[2], y: +tile[3] };
    return { centre: tileCenter(t), span: tileSizeMeters(t) * RELIEF_TILES_ACROSS };
  }
  const p = h.split(',').map(Number);
  if (p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || Math.abs(p[0]) > 85 || Math.abs(p[1]) > 180) return {};
  return {
    centre: { lat: p[0], lon: p[1] },
    ...(Number.isFinite(p[2]) && p[2] > 0 ? { span: p[2] * 1000 } : {}),
    ...(Number.isFinite(p[3]) && p[3] >= 0 ? { camAlt: p[3] } : {}),
    ...(Number.isFinite(p[4]) ? { yaw: ((p[4] + 540) % 360) - 180 } : {}),
    ...(Number.isFinite(p[5]) ? { tilt: Math.max(0, Math.min(MAX_TILT_DEG, p[5])) } : {}),
  };
}

/** the free flight in the address: null for the view from above or an address without the view's fields */
function hashFly(): { alt: number; heading: number; pitch: number; roll: number } | null | undefined {
  const p = location.hash.slice(1).split(',');
  if (p.length < 6) return undefined;
  if (p[6] !== 'fly') return null;
  const [alt, heading, pitch, roll = 0] = p.slice(7, 11).map(Number);
  return [alt, heading, pitch, roll].every(Number.isFinite) ? { alt, heading, pitch, roll } : null;
}

/** put the flying camera where the address or the query says, starting free flight if it is off */
function flyTo(ll: LatLon, alt: number, heading: number, pitch: number, roll: number): void {
  setFly(true, false);
  state.centre = fly.latLon = ll;
  cloudOriginNeedsReset = true;
  airTrafficLast = 0;
  fly.alt = replayPlane ? alt : Math.max(1, Math.min(FLY_ALT_MAX_M, alt));
  fly.yaw = heading * D2R;
  const pitchLimit = replayPlane ? 90 : 89;
  fly.pitch = Math.max(-pitchLimit, Math.min(pitchLimit, pitch)) * D2R;
  fly.roll = roll * D2R;
}

/** the view as the address keeps it (parseHash, hashFly) */
function viewHash(): string {
  const r1 = (v: number) => +v.toFixed(1);
  const digits = replayPlane && fly.on ? 7 : 5;
  let h = `#${state.centre.lat.toFixed(digits)},${state.centre.lon.toFixed(digits)},${(state.span / 1000).toFixed(2)},${Math.round(state.camAlt)},${r1(state.yaw)},${r1(state.tilt)}`;
  if (fly.on) {
    const heading = (((fly.yaw / D2R) % 360) + 360) % 360;
    h += replayPlane
      ? `,fly,${fly.alt.toFixed(2)},${heading.toFixed(4)},${(fly.pitch / D2R).toFixed(4)}`
      : `,fly,${Math.round(fly.alt)},${r1(heading)},${r1(fly.pitch / D2R)}`;
    if (fly.roll) h += `,${(fly.roll / D2R).toFixed(4)}`;
  }
  return h;
}

/** the view's address in place of the page's: it replaces a ?fly= start, which would otherwise win on reload */
function writeHash(): void {
  const url = new URL(location.href);
  url.searchParams.delete('fly');
  url.searchParams.delete('dem');
  if (state.weather === DEFAULT_WEATHER) url.searchParams.delete('weather');
  else url.searchParams.set('weather', state.weather);
  url.hash = viewHash();
  if (url.href !== location.href) history.replaceState(null, '', url);
}

const state: State = {
  centre: { lat: 47.26, lon: 11.39 },
  span: 30000,
  tilt: 0,
  yaw: 0,
  camAlt: 1500,
  byTime: true,
  // today, mid-morning: a sun high enough to light the ground and low enough to model it
  date: solarClock(new Date(), 0).date,
  minutes: 10 * 60,
  sunAz: 150,
  sunEl: 30,
  weather: DEFAULT_WEATHER,
  ...parseHash(),
};
state.span = Math.max(SPAN_MIN_M, Math.min(SPAN_MAX_M, state.span));

const canvas = $<HTMLCanvasElement>('screen');
const marks = $<HTMLCanvasElement>('marks');
const renderer = new Renderer(canvas);
const graphics = new GraphicsPreferences();
const cityDetail = new CityDetail();
const chunks = new ChunkManager(renderer.gl, state.centre);
const renderQuery = new URLSearchParams(location.search);
const replayPlane = loadReplayPlane(renderQuery.get('plane'));
renderer.texturedEdgeNoise = renderQuery.get('edgeNoise') === 'texture';
const grassMode = renderQuery.get('grass');
chunks.grassEnabled = grassMode === '1' || grassMode === 'flat';
renderer.vegetationEnabled = chunks.grassEnabled;
renderer.foliageEnabled = renderQuery.get('foliage') === '1';
let clouds = new CloudField(renderer.gl, state.centre);
const shadowElevation = new FarElevation(DEM_MAX_Z);
const cloudGroundAt = (lon: number, lat: number) => shadowElevation.heightAt(lon, lat);
const osm = new OsmManager(renderer.gl, state.centre);
chunks.osmTerrainSource = (key) => osm.terrainSource(key);
osm.grassEnabled = chunks.grassEnabled;
const trafficSeedParam = renderQuery.get('trafficSeed');
const trafficSeed = trafficSeedParam !== null && Number.isFinite(Number(trafficSeedParam))
  ? Math.trunc(Number(trafficSeedParam))
  : DEFAULT_TRAFFIC_SEED;
const audio = new WorldAudio();
const airTraffic = new AirTrafficManager({ seed: trafficSeed });
const airGround = new AirportGroundCollector();
const airTrafficRenderer = new AirTrafficRenderer(renderer.gl);
let airTrafficClockOffsetS = 0;
const navDb = new NavDb();
for (const af of AIRFIELDS) {
  navDb.addIls({ name: af.icao, lat: af.rwyLat, lon: af.rwyLon, course: af.hdg, lenM: 2000 });
  navDb.addAirfield({ kind: 'airport', code: af.icao, lat: af.lat, lon: af.lon });
}
airTraffic.airports.syncAirfields(AIRFIELDS.map((af) => ({ kind: 'airport', code: af.icao, name: af.name, lat: af.lat, lon: af.lon })));
airTraffic.airports.syncNavDb(navDb);
const placeArchives = new PmtilesOsm();
const mapFeatures = new MapFeatureSource((box) => placeArchives.placesUrls(box));
const airTrafficForcedOff = renderQuery.get('airTraffic') === '0';
const airTrafficEnabled = () => !airTrafficForcedOff && checked('airTraffic');
let airTrafficLast = 0;
let airTrafficSyncAt = 0;
let airTrafficSyncPos: LatLon | null = null;
let airTrafficAnchor: LatLon = { ...state.centre };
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
    airGround.rebuildNear(cam.latLon, airTraffic.airports);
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
      if (l.tags.aeroway === 'runway') navDb.addRunway(l.points as [number, number][], l.tags);
    }
    const navChanged = airTraffic.airports.syncNavDb(navDb);
    const storedCenter = airGround.storeTile(tile, parsed, cam.latLon);
    ingestedAerowayTiles.add(key);
    if (storedCenter || navChanged) {
      scheduleGroundRebuild(storedCenter ?? tileCenter(tile));
    }
  } catch {
    // ignore corrupt cached tile
  }
}
/** the far ring round the simulator camera, as in flight: building silhouettes by day, window lights by night */
const farOsm = new FarOsmManager(renderer.gl, state.centre);
osm.onTileReady = (tile, runways) => {
  if (runways > 0 || airTraffic.airports.hasAirportNear(tileCenter(tile), 4500)) {
    void ingestAerowayTile(tile);
  }
  // Runway pads also affect the neighbouring tiles.
  if (runways > 0) chunks.invalidateNear(tileCenter(tile), 2500, 12);
};

const view = mat4.create();
const proj = mat4.create();
const viewProj = mat4.create();
const invViewProj = mat4.create();
/** the true directions of the sun and the moon, and the light the faces are shaded by (the simulator's lightDir) */
const sunDir = vec3.create();
const moonDir = vec3.create();
const lightDir = vec3.create();
const cam: CameraWorld = { pos: vec3.create(), latLon: state.centre, alt: state.camAlt, velocity: vec3.create() };
let palette = paletteAt(state.sunEl, 1);
let { lut, light } = frameLighting(palette, state.sunEl, 1, CLOUD, 0);
/** what the light was last worked out for */
let lightKey = '';
/** the share of windows lit by the hour (palette.ts litShare), before the dusk ramp */
let hourShare: number = WINDOWS.LIT_SHARE;
/** the sun's climb (> 0) or fall now, degrees an hour, for the dusk ramp */
let sunRateDegH = HAND_SUN_RATE_DEG_H;
let selected: Tile | null = null;

/**
 * Free flight: a perspective camera at `latLon`, `alt` m above sea level, flown with W A S D,
 * Space / Z and the captured mouse (fly-camera.ts). Its position is kept as a place, not as world
 * coordinates, so the world origin can move under it (chunks.rebaseIfNeeded).
 */
const fly = {
  on: false,
  latLon: state.centre,
  alt: 1500,
  yaw: 0,
  pitch: 0,
  roll: 0,
  /** the wheel's factor on the cruising speed */
  speedFactor: 1,
  keys: noKeys() as FlyKeys,
  mouseDX: 0,
  mouseDY: 0,
  last: 0,
};
const FLY_FOV_RAD = (60 * Math.PI) / 180;
const FLY_ALT_MAX_M = 30000;
const FLY_SPEED_FACTOR_MIN = 1 / 16;
const FLY_SPEED_FACTOR_MAX = 16;
const locked = () => document.pointerLockElement === canvas;
/** capture the mouse; the browser may refuse (too soon after Esc, an embedded page): a click retries */
function capture(): void {
  try {
    const p = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
    p?.catch?.(() => {});
  } catch {
    // refused: the hint still says to click
  }
}

const checked = (id: string) => $<HTMLInputElement>(id).checked;

function world(ll: LatLon): vec3 {
  const [e, n] = latLonToEnu(chunks.origin, ll.lat, ll.lon, 0);
  return vec3.fromValues(e, 0, -n);
}

/** The motionless aircraft carried by a telemetry replay link. */
function loadReplayPlane(raw: string | null) {
  if (!raw) return undefined;
  const p = raw.split(',');
  if (p.length !== 14 || !Object.hasOwn(AIRCRAFT, p[0])) return undefined;
  const [lat, lon, alt, qx, qy, qz, qw, gear, speed, heading] = p.slice(3, 13).map(Number);
  if (![lat, lon, alt, qx, qy, qz, qw, gear, speed, heading].every(Number.isFinite) ||
      Math.abs(lat) > 85 || Math.abs(lon) > 180 || Math.abs(Math.hypot(qx, qy, qz, qw) - 1) > 0.01) return undefined;
  const model = new FlightModel(fitAircraft(AIRCRAFT[p[0] as AircraftId], p[1], p[2]));
  quat.normalize(model.quat, quat.fromValues(qx, qy, qz, qw));
  model.actuators.gear = Math.max(0, Math.min(1, gear));
  return {
    lat, lon, alt, speed, heading, model,
    draw: p[13] === 'cockpit' || p[13] === 'crash' ? undefined : new AircraftRenderer(renderer.gl),
  };
}

/** view and projection for the current state (and the canvas size in CSS pixels) */
function updateMatrices(): void {
  if (fly.on) {
    const eye = world(fly.latLon);
    eye[1] = fly.alt;
    const ahead = forwardOf(fly.yaw, fly.pitch);
    mat4.lookAt(view, eye, vec3.add(vec3.create(), eye, ahead), upOf(fly.yaw, fly.pitch, fly.roll));
    const aspect = Math.max(1, canvas.clientWidth) / Math.max(1, canvas.clientHeight);
    mat4.perspective(proj, FLY_FOV_RAD, aspect, REVERSED_NEAR, DEPTH_FAR);
    mat4.multiply(viewProj, proj, view);
    mat4.invert(invViewProj, viewProj);
    return;
  }
  const target = world(state.centre);
  const th = state.tilt * D2R, ps = state.yaw * D2R;
  const ahead = vec3.fromValues(Math.sin(ps), 0, -Math.cos(ps)); // the ground direction at the top of the screen
  const eye = vec3.fromValues(
    target[0] - ahead[0] * EYE_DISTANCE_M * Math.sin(th),
    EYE_DISTANCE_M * Math.cos(th),
    target[2] - ahead[2] * EYE_DISTANCE_M * Math.sin(th),
  );
  mat4.lookAt(view, eye, target, ahead);
  const hw = state.span / 2;
  const hh = (hw * Math.max(1, canvas.clientHeight)) / Math.max(1, canvas.clientWidth);
  mat4.ortho(proj, -hw, hw, -hh, hh, 0, 2 * EYE_DISTANCE_M);
  mat4.multiply(viewProj, proj, view);
  mat4.invert(invViewProj, viewProj);
}

/** the point of the sea-level plane under a canvas pixel */
function groundAt(px: number, py: number): LatLon {
  updateMatrices();
  const x = (px / canvas.clientWidth) * 2 - 1, y = 1 - (py / canvas.clientHeight) * 2;
  const a = vec4.transformMat4(vec4.create(), [x, y, -1, 1], invViewProj);
  const b = vec4.transformMat4(vec4.create(), [x, y, 1, 1], invViewProj);
  const t = a[1] / (a[1] - b[1] || 1);
  return enuToLatLon(chunks.origin, a[0] + (b[0] - a[0]) * t, -(a[2] + (b[2] - a[2]) * t), 0);
}

function project(p: vec3): [number, number] {
  const c = vec4.transformMat4(vec4.create(), [p[0], p[1], p[2], 1], viewProj);
  return [(c[0] / c[3] * 0.5 + 0.5) * canvas.clientWidth, (0.5 - c[1] / c[3] * 0.5) * canvas.clientHeight];
}

function tileAt(ll: LatLon): Chunk | undefined {
  return chunks.renderList.find((c) => {
    const b = tileBounds(c.tile);
    return ll.lat <= b.north && ll.lat >= b.south && ll.lon >= b.west && ll.lon <= b.east;
  });
}

// ---------- frame ----------

/** the instant of the chosen solar date and time at the view's centre */
let replayClock: (ReturnType<typeof solarClock> & { at: Date }) | undefined;
const sunInstant = (): Date => {
  if (replayClock?.date === state.date && replayClock.minutes === state.minutes) return replayClock.at;
  return solarInstant(state, state.centre.lon) ?? new Date();
};

const liveWeather = new WeatherService();
const lightning = new Lightning();
const camMotion = new CameraMotion();
const precipOffset = vec3.create();
const precipStreak = vec3.create();
const weatherWind: [number, number] = [0, 0];
const cloudWind = () => weatherWind;
let appliedPreset: WeatherPreset | undefined;
let activeWeather: Weather | undefined;
let cloudElevation = 0;
let cloudsBuilding = false;
let cloudsMoving = false;
let cloudOriginNeedsReset = false;
let weatherFrameAt = 0;
let weatherDt = 0;
let aodOverride: number | undefined;
let sunny = 1;
let wetHere = 0;
let decks = { under: 0, light: 1 };

function updateWeather(now: number, groundY: number): void {
  const preset = state.weather;
  if (preset === 'real') liveWeather.update(cam.latLon, now);
  const source = preset === 'real' ? liveWeather.current : undefined;
  const weatherChanged = preset !== appliedPreset || (preset === 'real' && source !== activeWeather);
  if (weatherChanged) {
    appliedPreset = preset;
    activeWeather = applyPreset(source, preset, cam.latLon, Date.now());
    const wind = (activeWeather?.windFromDeg ?? 0) * D2R;
    const speed = activeWeather?.windMs ?? 0;
    weatherWind[0] = -speed * Math.sin(wind);
    weatherWind[1] = -speed * Math.cos(wind);
    sunny = sunniness(activeWeather?.cloudPct);
    renderer.hazeDensity = hazeDensity(aodOverride === undefined ? activeWeather : { ...activeWeather, aod: aodOverride });
    showWeather();
  }

  // Keep the cloud frame and its ground reference fixed during ordinary flight.
  const reset = fly.on && cloudOriginNeedsReset;
  if (reset) {
    clouds.setLayers([]);
    clouds = new CloudField(renderer.gl, cam.latLon);
    cloudOriginNeedsReset = false;
  } else if (fly.on && activeWeather?.cloudPct &&
    Math.hypot(...latLonToEnu(clouds.origin, cam.latLon.lat, cam.latLon.lon, 0)) > DEPTH_FAR) {
    clouds.rebase(cam.latLon);
  }
  const elevation = activeWeather?.elevation ??
    (fly.on && activeWeather?.cloudPct ? clouds.referenceElevation(cloudGroundAt) : 0);
  if (reset || weatherChanged || elevation !== cloudElevation) {
    cloudElevation = elevation;
    clouds.setLayers(cloudLayers(activeWeather && { ...activeWeather, elevation }));
  }
  weatherDt = weatherFrameAt ? Math.min(0.1, (now - weatherFrameAt) / 1000) : 0;
  weatherFrameAt = now;
  cloudsMoving = clouds.easeAltitudes(weatherDt);
  const alt = fly.on ? cam.alt : elevation;
  wetHere = activeWeather ? precipAltitudeFactor(alt, clouds.current[0]?.base, fly.on ? groundY : elevation) : 0;
  renderer.sunDeck = sunBlockingDeck(clouds.current);
  decks = underDecks(alt, clouds.current);
  if (fly.on) camMotion.update(cam.pos, weatherDt);
  cloudsBuilding = false;
  if (fly.on && clouds.current.length > 0) {
    if (activeWeather?.windMs) clouds.advance(weatherDt, cloudWind);
    cloudsBuilding = clouds.update(cam.latLon, chunks.origin, view, proj);
  }
  const strike = lightning.update(now / 1000, activeWeather?.thunder === true);
  if (strike) audio.thunder(strike, view);
}

function drawFlightWeather(dpr: number, framePalette: typeof palette): void {
  const kind = activeWeather?.precipKind ?? 'none';
  if (wetHere > 0 && kind !== 'none') {
    const particles = precipParticles(kind, activeWeather?.precipMmH ?? 0);
    const drift = precipDrift(weatherWind, particles.fall, camMotion.vel);
    const reach = Math.min(particles.exposure, particles.box / (3 * Math.max(1e-6, Math.hypot(...drift))));
    for (let i = 0; i < 3; i++) {
      precipOffset[i] = ((precipOffset[i] + drift[i] * weatherDt) % particles.box + particles.box) % particles.box;
      precipStreak[i] = drift[i] * reach;
    }
    const snow = kind === 'snow';
    const rgb = shadeColour(snow ? [246, 248, 252] : [206, 220, 238], 11, framePalette).map((c) => c / 255);
    renderer.drawPrecip(view, proj, cam.pos, {
      count: particles.count * wetHere, box: particles.box, offset: precipOffset, streak: precipStreak,
      widthPx: (snow ? 2 : 1) * dpr, rgb,
    });
  }
  const veil = clouds.density(cam.latLon, cam.alt);
  if (veil > 0) renderer.drawVeil(veil, shadeColour(CLOUD, 8, framePalette).map((c) => c / 255));
}

/**
 * The light for the current state, worked out again only when what it depends on changed: by date
 * and time the sun and the moon as the simulator has them over the view's centre (so the light
 * follows the view), otherwise a sun at the given azimuth and elevation.
 */
/** how much of a winter of the high latitudes and of an autumn the date is at the view's centre (palette.ts winterOf, autumnOf) */
let winter = 0;
let autumn = 0;
let moonLight = 0;
/** the street lamps' light map in the renderer, kept up to date by night (street-light.ts) */
const streetFeed = new StreetLightFeed();
function updateLight(): void {
  const sunKey = state.byTime
    ? `t|${state.date}|${state.minutes}|${state.centre.lat.toFixed(2)}|${state.centre.lon.toFixed(2)}`
    : `m|${state.sunAz}|${state.sunEl}`;
  const dim = (1 - GLOOM_LIGHT * (activeWeather ? gloom(activeWeather) * wetHere : 0)) * decks.light - 1;
  const key = `${sunKey}|${sunny}|${dim.toFixed(2)}|${decks.under.toFixed(2)}`;
  if (key === lightKey) return;
  lightKey = key;
  let morning = false;
  moonLight = 0;
  // the seasons go by the date: none with the sun set by hand
  winter = autumn = 0;
  if (state.byTime) {
    const t = sunInstant();
    const sun = sunPosition(t, state.centre), moon = moonPosition(t, state.centre);
    vec3.copy(sunDir, sun.dir);
    vec3.copy(moonDir, moon.dir);
    state.sunEl = sun.elevationDeg;
    state.sunAz = ((Math.atan2(sun.dir[0], -sun.dir[2]) / D2R) + 360) % 360;
    sunRateDegH = (sunPosition(new Date(t.getTime() + 60000), state.centre).elevationDeg - sun.elevationDeg) * 60;
    morning = sunRateDegH > 0;
    // as in the simulator: the faces' light leans from the sun to the moon as the sun goes down
    const sw = Math.max(0, Math.min(1, (sun.elevationDeg + 4) / 6));
    const mw = moonLightOn(sun.elevationDeg, moon.elevationDeg, moon.illumination);
    moonLight = mw;
    if (sw + mw < 1e-3) vec3.copy(lightDir, sunDir);
    else vec3.normalize(lightDir, vec3.scaleAndAdd(lightDir, vec3.scale(lightDir, sunDir, sw), moonDir, mw));
    renderer.season = seasonOf(t);
    renderer.seasonCooling = seasonCoolingOf(t);
    winter = winterOf(t, state.centre.lat);
    autumn = autumnOf(t, state.centre.lat);
    hourShare = litShare(solarHour(t, state.centre.lon));
    syncSun();
  } else {
    const el = state.sunEl * D2R, az = state.sunAz * D2R;
    vec3.set(sunDir, Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az));
    vec3.copy(moonDir, NO_MOON);
    vec3.copy(lightDir, sunDir);
    renderer.season = 0;
    renderer.seasonCooling = 0;
    hourShare = WINDOWS.LIT_SHARE;
    sunRateDegH = HAND_SUN_RATE_DEG_H;
  }
  palette = paletteAt(state.sunEl, sunny, morning, winter);
  if (state.byTime) palette.tulipBloom = tulipBloomOf(sunInstant());
  if (decks.under > 0) palette = overcastSky(palette, decks.under);
  if (dim < 0) palette = brighter(palette, dim);
  ({ lut, light } = frameLighting(palette, state.sunEl, sunny, CLOUD, moonLight));
}

let frames = 0;
let fps = 0;
let fpsSince = performance.now();
let hashAt = 0;

/** frames with nothing new to show are not drawn (frame-pace.ts) */
const pacer = new FramePacer();

/**
 * Nothing moves, no tile or elevation sample arrived, nothing was touched: this frame need not be
 * drawn. A tile counts by its arrival (the managers' counts change), not by being queued: a detailed
 * tile waits for its OSM, which may never come (an Overpass outage).
 */
function stillView(now: number, shadowGroundY: number): boolean {
  if (fly.on && (fly.mouseDX || fly.mouseDY || Object.values(fly.keys).some(Boolean))) {
    pacer.wake();
    return false;
  }
  if (checked('osm') && osm.trafficNeedsFrame(now / 1000)) return false;
  if (airTrafficEnabled()) return false;
  if (fly.on && (renderer.grassInView || renderer.waterInView || cloudsBuilding || cloudsMoving || activeWeather?.thunder ||
    (wetHere > 0 && activeWeather?.precipMmH) || (clouds.current.length > 0 && activeWeather?.windMs))) return false;
  return pacer.still(now, [
    `${canvas.clientWidth}x${canvas.clientHeight}@${window.devicePixelRatio}`, renderer.output,
    JSON.stringify(state), fly.on, fly.latLon.lat, fly.latLon.lon, fly.alt, fly.yaw, fly.pitch,
    JSON.stringify(chunks.stats), JSON.stringify(osm.stats), JSON.stringify(farOsm.stats), shadowGroundY, liveWeather.current?.time,
  ].join('|'));
}

function frame(now: number): void {
  if (cacheResetPending || pacer.capped(now)) {
    requestAnimationFrame(frame);
    return;
  }
  const shadowGroundY = fly.on ? Math.max(0, shadowElevation.heightAt(fly.latLon.lon, fly.latLon.lat) ?? 0) : 0;
  if (stillView(now, shadowGroundY)) {
    fly.last = 0; // the flight stood still meanwhile: no long step after it
    requestAnimationFrame(frame);
    return;
  }
  const dpr = window.devicePixelRatio || 1;
  renderer.resize(canvas.clientWidth, canvas.clientHeight, dpr);

  if (fly.on) flyFrame(now);
  else fly.last = 0;
  // in free flight the levels of detail are chosen from the flying camera itself
  cam.latLon = fly.on ? fly.latLon : state.centre;
  cam.alt = fly.on ? fly.alt : state.camAlt;
  const place = () => {
    const [e, n] = latLonToEnu(chunks.origin, cam.latLon.lat, cam.latLon.lon, 0);
    vec3.set(cam.pos, e, cam.alt, -n);
  };
  place();
  if (chunks.rebaseIfNeeded(cam)) place();
  const stillAircraft = fly.on && replayPlane?.draw ? replayPlane : undefined;
  if (stillAircraft) {
    vec3.copy(stillAircraft.model.pos, world(stillAircraft));
    stillAircraft.model.pos[1] = stillAircraft.alt;
  }
  updateMatrices();
  updateWeather(now, shadowGroundY);
  updateLight();

  const osmOn = checked('osm');
  const detailMode = graphics.options.detail;
  const density = detailMode === 'auto' && osmOn ? osm.nearbyBuildingIndices(cam.pos) : 0;
  const denseCity = cityDetail.apply(detailMode, graphics.constrainedDevice, density, cam.latLon, cam.alt);
  renderer.cityFlight = fly.on && denseCity && cam.alt - shadowGroundY > (renderer.cityFlight ? 95 : 120);
  chunks.stitch = checked('stitch');
  // without OSM a detailed tile has nothing to wait for
  chunks.update(cam, view, proj, now, osmOn ? (key) => osm.ready(key) : () => true);
  if (osmOn) {
    osm.update(cam, view, proj, now, chunks.origin, chunks.detailTiles, chunks.shownDetail, POINT_SIZE * dpr);
    const detailKeys = new Set(chunks.detailTiles.map((t) => `${t.z}/${t.x}/${t.y}`));
    farOsm.update(cam, view, proj, now, chunks.origin, farOsmTiles(cam.latLon, cam.alt, detailKeys), chunks.shownDetail, cam.pos, POINT_SIZE * dpr);
  }

  // Match the simulator's dusk ramp and daytime storm lighting in automatic mode.
  const mode = $<HTMLSelectElement>('night').value;
  const night = mode === 'on' || (mode === 'auto' && state.sunEl < LIGHTS_ON_SUN_DEG);
  const stormDay = mode === 'auto' && !night && activeWeather?.thunder === true;
  const windowsFade = mode === 'on' ? 1 : mode === 'off' ? 0 : windowsOn(state.sunEl, sunRateDegH);
  renderer.setWindowLighting(hourShare, windowsFade, stormDay);
  renderer.wetness = rainWetness(activeWeather?.precipKind ?? 'none', activeWeather?.precipMmH ?? 0);
  const duskWindows = !night && windowsFade > 0;
  renderer.orthoFar = fly.on ? 0 : 2 * EYE_DISTANCE_M;
  renderer.originLat = chunks.origin.lat;
  renderer.puddles.update(chunks.origin);
  // Use the same local street lights as the simulator (main.ts).
  renderer.nightGlow = false;
  renderer.setStreetLighting(night && osmOn, palette.lightMul, palette.tint);
  if (night && osmOn) streetFeed.update(cam.pos[0], cam.pos[2], osm.lampSets(), (map, cx, cz) => renderer.setStreetLight(map, cx, cz));
  renderer.roadShift = WINTER_ROAD.map((v) => v * winter);
  {
    const shift = seasonShift(autumn, sunny);
    renderer.greenShift = shift.green;
    renderer.earthShift = shift.earth;
  }
  renderer.deckSun = cloudSun(sunDir[1]);
  // the lit windows' flicker and the water's glitter run on it
  renderer.time = now / 1000;
  osm.simSeconds = renderer.time;
  osm.localHour = state.byTime ? state.minutes / 60 : night ? 2 : 12;
  const airTrafficOn = airTrafficEnabled();
  if (airTrafficOn) {
    const [ae, an] = latLonToEnu(airTrafficAnchor, cam.latLon.lat, cam.latLon.lon, 0);
    if (Math.hypot(ae, an) > 40000) {
      airTraffic.reset();
      airTrafficAnchor = { ...cam.latLon };
    }
    const movedFar = !airTrafficSyncPos || Math.hypot(...latLonToEnu(airTrafficSyncPos, cam.latLon.lat, cam.latLon.lon, 0)) > 5000;
    if (airTrafficSyncAt === 0 || now - airTrafficSyncAt > 5000 || movedFar) {
      airTrafficSyncAt = now;
      airTrafficSyncPos = { ...cam.latLon };
      const box = {
        west: cam.latLon.lon - 0.8,
        south: Math.max(-85, cam.latLon.lat - 0.8),
        east: cam.latLon.lon + 0.8,
        north: Math.min(85, cam.latLon.lat + 0.8),
      };
      const fields = mapFeatures.features(box, 'local', now)
        .filter((f) => f.kind === 'airport' || f.kind === 'airfield')
        .map((f) => ({ kind: f.kind, lat: f.lat, lon: f.lon, code: f.code, name: featureName(f, 'en') || undefined }));
      const fieldsChanged = fields.length > 0 && airTraffic.airports.syncAirfields(fields);
      const navChanged = airTraffic.airports.syncNavDb(navDb);
      if (fieldsChanged || navChanged) airGround.rebuildNear(cam.latLon, airTraffic.airports);
    }
    const trafficDt = airTrafficLast ? Math.min(0.05, Math.max(0, (now - airTrafficLast) / 1000)) : 0.016;
    airTrafficLast = now;
    airTrafficClockOffsetS += trafficDt;
    airTraffic.update(trafficDt, {
      origin: chunks.origin,
      camPos: cam.pos,
      player: {
        lat: cam.latLon.lat,
        lon: cam.latLon.lon,
        altM: 20000,
        headingDeg: fly.on ? fly.yaw / D2R : state.yaw,
        speedMs: 0,
        onGround: false,
      },
      windFromDeg: activeWeather?.windFromDeg ?? 270,
      lightsOn: night,
      groundAt: (ll) => {
        const h = shadowElevation.heightAt(ll.lon, ll.lat);
        return h === undefined ? undefined : Math.max(0, h);
      },
      simTimeS: sunInstant().getTime() / 1000 + airTrafficClockOffsetS,
    });
  } else {
    airTrafficLast = 0;
  }
  // Fit the shadow map to the local ground under the flying camera.
  const movingShadows = airTrafficOn && airTraffic.aircraft.some(castsTrafficShadow);
  if (renderer.beginShadows(cam.pos, shadowGroundY, view, sunDir, !movingShadows)) {
    chunks.drawShadows(renderer, cam.pos);
    if (osmOn) {
      osm.drawShadows(renderer, cam.pos);
      farOsm.drawShadows(renderer, cam.pos);
    }
    if (fly.on) clouds.drawShadows(renderer);
    stillAircraft?.draw?.drawShadow(renderer, stillAircraft.model);
    if (movingShadows) airTrafficRenderer.drawShadows(renderer, airTraffic.aircraft);
    renderer.endShadows();
  }
  const flash = fly.on && activeWeather?.thunder ? lightning.flash(now / 1000) : 0;
  const framePalette = flash > 0 ? brighter(palette, flash * (wetHere > 0.5 ? 0.9 : 0.4)) : palette;
  const lighting = flash > 0 ? frameLighting(framePalette, state.sunEl, sunny, CLOUD, moonLight) : { lut, light };
  renderer.beginFrame(lighting.lut, lighting.light);
  renderer.setWaterWind(activeWeather?.windFromDeg, activeWeather?.windMs);
  renderer.setSunMoon(sunDir, moonDir);
  renderer.cloudGlow.update(renderer.complexClouds && night && osmOn && fly.on && clouds.current.length > 0, cam.latLon, chunks.origin, shadowGroundY, now);
  renderer.rim = rimFrame(rim, framePalette, sunColour(state.sunEl), state.sunEl);
  // Distance fog belongs to the perspective view. The map keeps its ground readable at any zoom.
  let fogStart = 1e9, fogEnd = 2e9;
  if (fly.on) {
    const visibility = Math.min(activeWeather?.visibilityM ?? Infinity,
      precipVisibilityM(activeWeather?.precipKind ?? 'none', activeWeather?.precipMmH ?? 0));
    const fog = fogRange(visibility);
    fogStart = FOG_CLEAR.start + (fog.start - FOG_CLEAR.start) * wetHere;
    fogEnd = FOG_CLEAR.end + (fog.end - FOG_CLEAR.end) * wetHere;
    // Raising the background to the local terrain height gives it a nearer horizon than the sea.
    renderer.drawSky(view, proj, cam.pos, sunDir, moonDir, {
      y: 0, ramp: RAMP.SEA, fogStart, fogEnd, deck: deckHorizon(cam.alt, clouds.current),
    });
  }
  renderer.rimWeight = rim.terrain;
  renderer.vegetationBlend = chunks.grassEnabled
    ? (fly.on ? vegetationBlend(cam.pos[1] - shadowGroundY) : 1)
    : 0;
  chunks.draw(renderer, view, proj, cam.pos, lightDir, fogStart, fogEnd, osmOn ? detail.houseRadiusM : undefined);
  if (fly.on && chunks.grassEnabled && renderer.vegetationBlend < 1) {
    renderer.drawGrass(chunks.grassSurfaces(cam.pos, osmOn ? osm.grassDrapes(cam.pos, chunks) : undefined), osmOn ? osm.grassMasks(cam.pos) : undefined,
      view, proj, cam.pos, fogStart, fogEnd, activeWeather?.windFromDeg, activeWeather?.windMs);
  }
  renderer.rimWeight = rim.objects;
  renderer.rimTreeWeight = rim.trees;
  if (osmOn) {
    osm.draw(renderer, view, proj, cam.pos, lightDir, fogStart, fogEnd, night, POINT_SIZE * dpr, stormDay || duskWindows, duskWindows, chunks);
    farOsm.draw(renderer, view, proj, cam.pos, night, POINT_SIZE * dpr, fogStart, fogEnd, duskWindows);
  }
  if (!audio.muted && audio.ambience?.due) {
    const groundY = fly.on ? shadowGroundY : Math.max(0, shadowElevation.heightAt(cam.latLon.lon, cam.latLon.lat) ?? 0);
    audio.ambience.update({
      eye: cam.pos, view, velocity: fly.on ? camMotion.vel : cam.velocity, agl: Math.max(0, cam.alt - groundY),
      weather: activeWeather, wind: weatherWind, wetHere, sunElevationDeg: state.sunEl, chunks, osm: osmOn ? osm : undefined,
      aircraft: airTrafficOn ? airTraffic.aircraft : undefined,
    });
  }
  if (fly.on && clouds.current.length > 0) clouds.draw(renderer, view, proj, cam.pos, lightDir, fogStart, fogEnd);
  if (stillAircraft) {
    renderer.rimWeight = rim.aircraft;
    renderer.outlined = true;
    stillAircraft.draw?.draw(renderer, stillAircraft.model, view, proj, cam.pos, lightDir);
    renderer.outlined = false;
  }
  if (airTrafficOn) {
    renderer.rimWeight = rim.aircraft;
    airTrafficRenderer.draw(renderer, airTraffic.aircraft, chunks.origin, view, proj, cam.pos, lightDir, fogStart, fogEnd, now / 1000);
  }
  if (osmOn && night) osm.drawLighthouseLights(renderer, view, proj, cam.pos, POINT_SIZE * dpr, now / 1000);
  if (fly.on) drawFlightWeather(dpr, framePalette);
  renderer.beginOverlay();
  renderer.resolve();

  drawMarks(dpr);

  frames++;
  if (now - fpsSince > 500) {
    fps = Math.round((frames * 1000) / (now - fpsSince));
    frames = 0;
    fpsSince = now;
    showStats(osmOn);
    showTile();
  }
  if (now - hashAt > 700) {
    hashAt = now;
    writeHash();
  }
  requestAnimationFrame(frame);
}

// ---------- free flight ----------

/** move and turn the flying camera by this frame's keys and mouse */
function flyFrame(now: number): void {
  const dt = fly.last ? Math.min(0.1, (now - fly.last) / 1000) : 0;
  fly.last = now;
  if (fly.mouseDX || fly.mouseDY) {
    Object.assign(fly, look(fly.yaw, fly.pitch, fly.mouseDX, fly.mouseDY));
    fly.mouseDX = fly.mouseDY = 0;
  }
  const speed = cruiseSpeed(fly.alt) * fly.speedFactor;
  const d = flyStep(fly.yaw, fly.pitch, fly.keys, speed, dt);
  if (d[0] || d[1] || d[2]) {
    const p = world(fly.latLon);
    const ll = enuToLatLon(chunks.origin, p[0] + d[0], -(p[2] + d[2]), 0);
    fly.latLon = { lat: Math.max(-85, Math.min(85, ll.lat)), lon: ((ll.lon + 540) % 360) - 180 };
    fly.alt = Math.max(1, Math.min(FLY_ALT_MAX_M, fly.alt + d[1]));
  }
  // the light and the address follow the camera
  state.centre = fly.latLon;
  const heading = ((Math.round(fly.yaw / D2R) % 360) + 360) % 360;
  $('hover').textContent = [
    `${fly.latLon.lat.toFixed(5)}, ${fly.latLon.lon.toFixed(5)} · высота ${Math.round(fly.alt)} м · курс ${heading}° · ${Math.round(speed)} м/с`,
    locked() ? 'Esc — отпустить мышь' : 'щёлкните по виду — захватить мышь',
  ].join('\n');
}

function setFly(on: boolean, grabMouse = true): void {
  if (on === fly.on) return;
  fly.on = on;
  fly.keys = noKeys();
  fly.mouseDX = fly.mouseDY = 0;
  if (on) {
    // from the view's centre, looking at it 30° down from a height that suits the width of the view
    const pitch = -30 * D2R;
    fly.alt = Math.max(300, Math.min(FLY_ALT_MAX_M, state.span * 0.1));
    fly.yaw = state.yaw * D2R;
    fly.pitch = pitch;
    fly.roll = 0;
    const back = fly.alt / Math.tan(-pitch);
    const c = world(state.centre);
    const ll = enuToLatLon(chunks.origin, c[0] - Math.sin(fly.yaw) * back, -(c[2] + Math.cos(fly.yaw) * back), 0);
    fly.latLon = { lat: Math.max(-85, Math.min(85, ll.lat)), lon: ll.lon };
    state.centre = fly.latLon;
    cloudOriginNeedsReset = true;
    if (grabMouse) capture();
  } else {
    if (locked()) document.exitPointerLock();
    state.yaw = Math.round(((fly.yaw / D2R + 540) % 360) - 180);
    $('hover').textContent = '';
  }
  canvas.style.cursor = on ? 'crosshair' : '';
  $('viewTitle').textContent = on ? 'Перспектива · свободный полёт' : 'Ортографическая проекция';
  $('topDown').hidden = on;
  $('flyHint').hidden = !on;
  $('statsMap').hidden = on;
  $('statsFlightAlt').hidden = !on;
  $('statsFlightSpeed').hidden = !on;
  const b = $<HTMLButtonElement>('fly');
  b.textContent = on ? 'Вернуться к виду сверху' : 'Свободный полёт';
  // Space must not press the button again
  b.blur();
  // XDR as in the simulator, in free flight only: the plan view stays SDR
  renderer.setHdr(on);
  syncSun();
}

function initFly(): void {
  $('fly').onclick = () => setFly(!fly.on);
  const typing = (e: Event) => e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
  window.addEventListener('keydown', (e) => {
    if (!fly.on || typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = FLY_KEY_CODES[e.code];
    if (!k) return;
    fly.keys[k] = true;
    e.preventDefault();
  });
  window.addEventListener('keyup', (e) => {
    const k = FLY_KEY_CODES[e.code];
    if (k) fly.keys[k] = false;
  });
  window.addEventListener('blur', () => (fly.keys = noKeys()));
  document.addEventListener('pointerlockchange', () => {
    if (!locked()) fly.mouseDX = fly.mouseDY = 0;
    pacer.wake();
  });
  document.addEventListener('mousemove', (e) => {
    if (!fly.on || !locked()) return;
    fly.mouseDX += e.movementX;
    fly.mouseDY += e.movementY;
  });
}

function corners(t: Tile): Array<[number, number]> {
  // nw, ne, se, sw
  return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([i, j]) => project(world(gridLatLon(t, i, j, 1))));
}

function drawMarks(dpr: number): void {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (marks.width !== Math.round(w * dpr) || marks.height !== Math.round(h * dpr)) {
    marks.width = Math.round(w * dpr);
    marks.height = Math.round(h * dpr);
  }
  const g = marks.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  // the tile outlines are drawn for the view from above only
  if (fly.on) return;
  g.font = '11px ui-monospace, Menlo, monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const path = (pts: Array<[number, number]>, close = true) => {
    g.beginPath();
    pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y)));
    if (close) g.closePath();
    g.stroke();
  };

  const grid = checked('grid'), labels = checked('labels'), coarse = checked('coarse');
  for (const c of chunks.renderList) {
    const q = corners(c.tile);
    if (grid) {
      g.lineWidth = 1;
      g.strokeStyle = ZOOM_COLOURS[Math.max(0, Math.min(ZOOM_COLOURS.length - 1, c.tile.z - 8))];
      path(q);
    }
    if (coarse && c.coarse) {
      g.lineWidth = 3;
      g.strokeStyle = '#ff4d6d';
      // bits 1 n, 2 s, 4 w, 8 e
      [[q[0], q[1]], [q[3], q[2]], [q[0], q[3]], [q[1], q[2]]].forEach((edge, e) => {
        if (c.coarse & (1 << e)) path(edge as Array<[number, number]>, false);
      });
    }
    if (labels && Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) > 76) {
      g.fillStyle = 'rgba(16,19,24,.7)';
      const text = c.key;
      const cx = (q[0][0] + q[2][0]) / 2, cy = (q[0][1] + q[2][1]) / 2;
      g.fillRect(cx - g.measureText(text).width / 2 - 3, cy - 8, g.measureText(text).width + 6, 16);
      g.fillStyle = '#d6dbe2';
      g.fillText(text, cx, cy);
    }
  }
  if (selected) {
    g.lineWidth = 2;
    g.strokeStyle = '#f0b54a';
    path(corners(selected));
  }

  // the centre and the ground radius inside which it asks for detailed tiles
  const ll = state.centre;
  const [cx, cy] = project(world(ll));
  g.lineWidth = 1.5;
  g.strokeStyle = '#ffffff';
  path([[cx - 7, cy], [cx + 7, cy]], false);
  path([[cx, cy - 7], [cx, cy + 7]], false);
  const r = Math.sqrt(Math.max(0, detail.detailRadiusM ** 2 - state.camAlt ** 2));
  if (r > 0) {
    const o = world(ll);
    g.setLineDash([4, 4]);
    path(Array.from({ length: 64 }, (_, k) => {
      const a = (k / 64) * 2 * Math.PI;
      return project(vec3.fromValues(o[0] + r * Math.cos(a), 0, o[2] + r * Math.sin(a)));
    }));
    g.setLineDash([]);
  }
}

// ---------- side panel ----------

/** why free flight is not in XDR (output-mode.ts HdrBlocker) */
const HDR_BLOCKER_TEXT: Record<HdrBlocker, string> = {
  setting: 'XDR выключен',
  browser: 'браузер не умеет XDR',
  display: 'экран сейчас не HDR',
  pending: 'XDR включается',
};

const count = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const measure = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

function setText(id: string, value: string): void {
  const el = $(id);
  if (el.textContent !== value) el.textContent = value;
}

function showWeather(): void {
  if (!activeWeather) {
    setText('weatherSummary', 'Данные Open-Meteo пока недоступны.');
    return;
  }
  const { cloudPct, precipKind, precipMmH } = activeWeather;
  const precip = precipKind === 'snow' ? 'Снег' : 'Дождь';
  const conditions = [`Облачность ${count.format(cloudPct)} %`];
  if (precipMmH && precipKind !== 'none') conditions.push(`${precip} ${measure.format(precipMmH)} мм/ч`);
  if (state.weather === 'real') conditions.push('Open-Meteo');
  setText('weatherSummary', conditions.join(' · '));
}

function showStats(osmOn: boolean): void {
  const st = chunks.stats;
  const byZoom = new Map<number, number>();
  let verts = 0;
  for (const c of chunks.renderList) {
    byZoom.set(c.tile.z, (byZoom.get(c.tile.z) ?? 0) + 1);
    verts += c.mesh?.vertexCount ?? 0;
  }
  const zooms = [...byZoom].sort((a, b) => a[0] - b[0]).map(([z, n]) => `z${z} × ${n}`).join(' · ');
  const os = osm.stats;
  setText('statsFps', count.format(fps));
  setText('statsTiles', count.format(chunks.renderList.length));
  setText('statsTriangles', count.format(renderer.trianglesDrawn));
  setText('statsZooms', zooms || '—');
  setText('statsTerrainTriangles', count.format(verts / 3));
  if (fly.on) {
    setText('statsAltitude', `${count.format(fly.alt)} м`);
    setText('statsSpeed', `×${measure.format(fly.speedFactor)}`);
  } else {
    setText('statsScale', `${measure.format(state.span / Math.max(1, canvas.clientWidth))} м/пкс`);
  }
  const output = renderer.output === 'hdr' ? 'XDR' : 'SDR';
  setText('statsOutput', output === 'SDR' && fly.on ? `SDR · ${HDR_BLOCKER_TEXT[renderer.hdrBlocker ?? 'pending']}` : output);

  const terrainErrors = [...chunks.chunks.values()].filter((c) => c.status === 'error').length;
  setText('statsTerrainReady', count.format(st.chunks - st.pending - terrainErrors));
  setText('statsTerrainPending', count.format(st.pending));
  setText('statsTerrainErrors', count.format(terrainErrors));
  setText('statsOsmReady', osmOn ? count.format(os.chunks - os.pending - os.errors) : '—');
  setText('statsOsmPending', osmOn ? count.format(os.pending) : '—');
  setText('statsOsmErrors', osmOn ? count.format(os.errors) : '—');
  setText('statsOsmLabel', osmOn ? 'OSM' : 'OSM выкл.');
}

const TILE_STATUS = { ready: 'Готов', pending: 'Строится', error: 'Ошибка' };

function showTile(): void {
  $('tileInfo').hidden = selected === null;
  $('tileEmpty').hidden = selected !== null;
  if (!selected) return;
  const key = `${selected.z}/${selected.x}/${selected.y}`;
  const c = chunks.chunks.get(key);
  const drawn = chunks.renderList.some((d) => d.key === key);
  const edges = c?.coarse ? EDGE_NAMES.filter((_, e) => c.coarse & (1 << e)).join(', ') : '—';
  const o = osm.chunks.get(key);
  setText('tileKey', key);
  setText('tileSize', `${measure.format(tileSizeMeters(selected) / 1000)} км`);
  setText('tileTerrain', c ? `${TILE_STATUS[c.status]}${drawn ? ' · в кадре' : ''}` : 'Не загружен');
  setText('tileOsm', !checked('osm') ? 'Выключен' : o ? TILE_STATUS[o.status] : 'Не загружен');
  setText('tileTriangles', c?.mesh ? count.format(c.mesh.vertexCount / 3) : '—');
  setText('tileEdges', edges);
}

function cacheMsg(text: string, error = false): void {
  const el = $('cacheMsg');
  el.textContent = text;
  el.className = error ? 'err' : 'hint';
}

let cacheResetPending = false;

/** forget the cached meshes of `tiles` (all when omitted) and rebuild them from their sources */
async function dropCache(tiles?: Tile[]): Promise<void> {
  if (cacheResetPending) return;
  if (tiles?.length === 0) {
    cacheMsg('В кадре пока нет загруженных тайлов.');
    return;
  }
  cacheResetPending = true;
  cacheMsg('Очищается кэш мешей…');
  try {
    // Stop old builds before clearing the store so their writes cannot repopulate it.
    if (!tiles) {
      chunks.invalidate();
      osm.invalidate();
      farOsm.invalidate();
    }
    const targets = tiles && new Set(tiles.map((t) => `${t.z}/${t.x}/${t.y}`));
    const n = await deleteCachedMeshes(targets && ((key) => {
      const tileKey = cachedMeshTileKey(key);
      return tileKey !== undefined && targets.has(tileKey);
    }));
    if (tiles) {
      for (const t of tiles) {
        chunks.invalidate(t);
        osm.invalidate(t);
        farOsm.invalidate(t);
      }
    }
    showTile();
    cacheMsg(`Удалено записей кэша — ${n}. Меши загружаются заново.`);
  } catch (err) {
    cacheMsg(`Ошибка сброса кэша — ${(err as Error).message}`, true);
  } finally {
    cacheResetPending = false;
    pacer.wake();
  }
}

interface Display {
  wire: 'off' | 'object' | 'mono';
  wireColor: string;
  wireFill: string;
  layers: OsmLayers;
  /** structure kinds hidden, a bit per kind (structure-kinds STRUCTURE): kinds added later show */
  hiddenStructures: number;
  airTraffic: boolean;
  sound: boolean;
}

const DEFAULT_DISPLAY: Display = {
  wire: 'off', wireColor: '#4fc3d9', wireFill: '#101318', layers: { ...ALL_OSM_LAYERS }, hiddenStructures: 0,
  airTraffic: true, sound: true,
};

function loadDisplay(): Display {
  try {
    const d = JSON.parse(localStorage.getItem(DISPLAY_STORAGE) ?? 'null') as Partial<Display> | null;
    const hex = (v: unknown, dflt: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : dflt);
    const layers = { ...ALL_OSM_LAYERS };
    for (const k of Object.keys(layers) as Array<keyof OsmLayers>) if (typeof d?.layers?.[k] === 'boolean') layers[k] = d.layers[k];
    return {
      wire: d?.wire === 'object' || d?.wire === 'mono' ? d.wire : 'off',
      wireColor: hex(d?.wireColor, DEFAULT_DISPLAY.wireColor),
      wireFill: hex(d?.wireFill, DEFAULT_DISPLAY.wireFill),
      layers,
      hiddenStructures: Number.isInteger(d?.hiddenStructures) ? d!.hiddenStructures! & ALL_STRUCTURES : 0,
      sound: typeof d?.sound === 'boolean' ? d.sound : DEFAULT_DISPLAY.sound,
      airTraffic: typeof d?.airTraffic === 'boolean' ? d.airTraffic : DEFAULT_DISPLAY.airTraffic,
    };
  } catch {
    return { ...DEFAULT_DISPLAY, layers: { ...ALL_OSM_LAYERS } };
  }
}

const rgb01 = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];

function initGraphics(): void {
  const range = $<HTMLSelectElement>('detailRange');
  for (const mode of DETAIL_MODES) {
    const label = mode === 'auto' ? 'Авто' : `${(detailFor(mode, false).detailRadiusM / 1000).toLocaleString('ru-RU')} км`;
    range.add(new Option(label, mode));
  }
  const shadows = $<HTMLInputElement>('shadows');
  const clouds = $<HTMLInputElement>('complexClouds');
  const treeDensity = $<HTMLInputElement>('treeDensity');
  const trafficDensity = $<HTMLInputElement>('trafficDensity');
  for (const [key, input] of [['treeDensity', treeDensity], ['trafficDensity', trafficDensity]] as const) {
    input.max = String(DENSITY_MAX[key]);
    input.step = String(DENSITY_STEP);
    input.addEventListener('change', () => graphics.change({ [key]: input.valueAsNumber }));
  }
  range.addEventListener('change', () => graphics.change({ detail: range.value as DetailMode }));
  shadows.addEventListener('change', () => graphics.change({ shadows: shadows.checked }));
  clouds.addEventListener('change', () => graphics.change({ complexClouds: clouds.checked }));
  $('resetGraphics').addEventListener('click', () => graphics.reset());
  graphics.connect(() => {
    const g = graphics.options;
    range.value = g.detail;
    renderer.shadows = shadows.checked = g.shadows;
    renderer.complexClouds = clouds.checked = g.complexClouds;
    trafficDensity.value = String(g.trafficDensity);
    treeDensity.value = String(g.treeDensity);
    osm.trafficDensity = g.trafficDensity;
    osm.setTreeDensity(g.treeDensity);
    pacer.wake();
  });
}

/** the wireframe mode and the OSM layers: the controls, the renderer and the OSM manager kept in step */
function initDisplay(): void {
  const d = loadDisplay();
  const wire = $<HTMLSelectElement>('wire');
  const wireColor = $<HTMLInputElement>('wireColor');
  const wireFill = $<HTMLInputElement>('wireFill');
  const airTrafficBox = $<HTMLInputElement>('airTraffic');
  const sound = $<HTMLInputElement>('sound');
  sound.checked = d.sound;
  const syncSound = () => audio.setMuted(!sound.checked || document.hidden);
  syncSound();
  document.addEventListener('visibilitychange', syncSound);
  const unlock = () => {
    if (audio.muted) return;
    if (!audio.ambience) pacer.wake();
    audio.unlock();
  };
  window.addEventListener('keydown', unlock);
  window.addEventListener('pointerup', unlock);
  const layerBoxes = [...document.querySelectorAll<HTMLInputElement>('input[data-layer]')];
  const all = $<HTMLInputElement>('structAll');
  const list = $('structures');
  list.innerHTML = Array.from({ length: STRUCTURE_KINDS }, (_, k) =>
    `<label><input type="checkbox" data-kind="${k}" /> ${STRUCTURE_LABELS[k as StructureKind]}</label>`).join('');
  const kindBoxes = [...list.querySelectorAll<HTMLInputElement>('input[data-kind]')];

  wire.value = d.wire;
  wireColor.value = d.wireColor;
  wireFill.value = d.wireFill;
  airTrafficBox.checked = !airTrafficForcedOff && d.airTraffic;
  if (airTrafficForcedOff) airTrafficBox.disabled = true;
  for (const b of layerBoxes) b.checked = d.layers[b.dataset.layer as keyof OsmLayers];
  for (const b of kindBoxes) b.checked = (d.hiddenStructures & (1 << +b.dataset.kind!)) === 0;

  const apply = () => {
    const mode = wire.value as Display['wire'];
    wireColor.disabled = mode !== 'mono';
    wireFill.disabled = mode === 'off';
    renderer.wire = mode === 'off' ? undefined : { mode, color: rgb01(wireColor.value), fill: rgb01(wireFill.value) };
    const layers = { ...ALL_OSM_LAYERS };
    for (const b of layerBoxes) layers[b.dataset.layer as keyof OsmLayers] = b.checked;
    osm.layers = layers;
    let mask = 0;
    for (const b of kindBoxes) if (b.checked) mask |= 1 << +b.dataset.kind!;
    osm.structures = mask;
    all.checked = mask !== 0;
    all.indeterminate = mask !== 0 && mask !== ALL_STRUCTURES;
    try {
      const out: Display = {
        wire: mode, wireColor: wireColor.value, wireFill: wireFill.value, layers, hiddenStructures: ALL_STRUCTURES & ~mask,
        airTraffic: airTrafficBox.checked, sound: sound.checked,
      };
      localStorage.setItem(DISPLAY_STORAGE, JSON.stringify(out));
    } catch {
      // storage unavailable: the choice lasts for this page only
    }
  };
  all.addEventListener('change', () => {
    for (const b of kindBoxes) b.checked = all.checked;
    apply();
  });
  for (const el of [wire, wireColor, wireFill, ...layerBoxes, ...kindBoxes]) {
    el.addEventListener(el === wireColor || el === wireFill ? 'input' : 'change', apply);
  }
  sound.addEventListener('change', () => {
    syncSound();
    unlock();
    apply();
    pacer.wake();
  });
  airTrafficBox.addEventListener('change', () => {
    if (!airTrafficBox.checked) airTrafficLast = 0;
    apply();
    pacer.wake();
  });
  apply();
}

function pasteMsg(text: string, error = false): void {
  const el = $('pasteStatus');
  el.textContent = text;
  el.className = error ? 'err' : 'hint';
}

function onPaste(e: ClipboardEvent): void {
  if (e.target instanceof HTMLInputElement && ['number', 'date', 'time'].includes(e.target.type)) return;
  const text = (e.clipboardData?.getData('text/plain') ?? '').trim();
  if (!text || text.length > 4000) return;
  const p = parseMapLink(text);
  if (!p) {
    if (/^https?:\/\//i.test(text)) pasteMsg(`в ссылке нет координат (короткие ссылки не поддерживаются): ${text.slice(0, 80)}`, true);
    return;
  }
  e.preventDefault();
  state.centre = { lat: p.lat, lon: p.lon };
  airTrafficLast = 0;
  if (fly.on) {
    fly.latLon = state.centre;
    cloudOriginNeedsReset = true;
  }
  const notes: string[] = [];
  // links of the project carry more than a point: a tile, the width of a view, an altitude
  if (p.tile) {
    selected = p.tile;
    state.span = tileSizeMeters(p.tile) * RELIEF_TILES_ACROSS;
    notes.push(`тайл ${p.tile.z}/${p.tile.x}/${p.tile.y}`);
    showTile();
  } else if (p.spanM !== undefined) {
    state.span = p.spanM;
  }
  state.span = Math.max(SPAN_MIN_M, Math.min(SPAN_MAX_M, state.span));
  if (p.alt !== undefined) {
    state.camAlt = Math.max(0, Math.min(CAM_ALT_MAX_M, p.alt));
    notes.push(`высота для детализации ${count.format(state.camAlt)} м`);
  }
  pasteMsg([`${SOURCE[p.source]}: ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`, ...notes].join(', '));
}

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** the sun's inputs: by date and time the azimuth and elevation only show where it stands */
function syncSun(): void {
  const set = (id: string, v: number | string) => {
    const el = $<HTMLInputElement>(id);
    // not under the user's hands
    if (document.activeElement !== el) el.value = String(v);
  };
  $<HTMLInputElement>('byTime').checked = state.byTime;
  set('sunDate', state.date);
  set('sunTime', hhmm(state.minutes));
  set('sunSlider', state.minutes);
  set('sunAz', +state.sunAz.toFixed(1));
  set('sunEl', +state.sunEl.toFixed(1));
  for (const id of ['sunDate', 'sunTime', 'sunSlider']) $<HTMLInputElement>(id).disabled = !state.byTime;
}

function openTileInspector(t: Tile): void {
  window.open(`inspector.html#${t.z}/${t.x}/${t.y}`, '_blank');
}

function init(): void {
  // Some layer and display controls live outside state. Hover only changes the DOM readout.
  document.addEventListener('change', () => pacer.wake());
  document.addEventListener('input', () => pacer.wake());
  initDisplay();
  initGraphics();
  const weatherSelect = $<HTMLSelectElement>('weatherPreset');
  weatherSelect.onchange = () => {
    state.weather = parsePreset(weatherSelect.value);
    writeHash();
  };
  const num = (id: string, lo: number, hi: number, apply: (v: number) => void) => {
    $<HTMLInputElement>(id).addEventListener('change', () => {
      const v = parseFloat($<HTMLInputElement>(id).value);
      if (Number.isFinite(v)) apply(Math.max(lo, Math.min(hi, v)));
      syncSun();
    });
  };
  // a sun set by hand: the date and time no longer hold
  num('sunAz', 0, 360, (v) => { state.sunAz = v; state.byTime = false; });
  num('sunEl', -10, 90, (v) => { state.sunEl = v; state.byTime = false; });
  $('byTime').addEventListener('change', () => {
    state.byTime = checked('byTime');
    syncSun();
  });
  $<HTMLInputElement>('sunDate').addEventListener('change', () => {
    const v = $<HTMLInputElement>('sunDate').value;
    if (solarInstant({ date: v, minutes: 0 }, 0)) state.date = v;
    airTrafficClockOffsetS = 0;
    syncSun();
  });
  $<HTMLInputElement>('sunTime').addEventListener('change', () => {
    const m = /^(\d{2}):(\d{2})/.exec($<HTMLInputElement>('sunTime').value);
    if (m) state.minutes = Math.min(1439, +m[1] * 60 + +m[2]);
    airTrafficClockOffsetS = 0;
    syncSun();
  });
  $<HTMLInputElement>('sunSlider').addEventListener('input', () => {
    state.minutes = Math.max(0, Math.min(1439, Math.round(+$<HTMLInputElement>('sunSlider').value)));
    $<HTMLInputElement>('sunTime').value = hhmm(state.minutes);
    airTrafficClockOffsetS = 0;
  });
  $('sunNow').onclick = () => {
    Object.assign(state, solarClock(new Date(), state.centre.lon), { byTime: true });
    airTrafficClockOffsetS = 0;
    syncSun();
  };
  $('sunNoon').onclick = () => {
    state.minutes = 12 * 60;
    state.byTime = true;
    airTrafficClockOffsetS = 0;
    syncSun();
  };
  $('topDown').onclick = () => {
    state.tilt = 0;
    state.yaw = 0;
  };
  $('toSim').onclick = () => {
    const { lat, lon } = fly.on ? fly.latLon : state.centre;
    const alt = fly.on ? fly.alt : SIM_START_ALT_M;
    const yaw = fly.on ? fly.yaw / D2R : state.yaw;
    const heading = ((Math.round(yaw) % 360) + 360) % 360;
    // The manual sun has no clock of its own, so keep the selected solar date and time.
    const when = Math.floor(sunInstant().getTime() / 1000 + airTrafficClockOffsetS);
    const url = new URL('index.html', location.href);
    if (chunks.grassEnabled) url.searchParams.set('grass', '1');
    if (renderer.foliageEnabled) url.searchParams.set('foliage', '1');
    if (trafficSeed !== DEFAULT_TRAFFIC_SEED) url.searchParams.set('trafficSeed', String(trafficSeed));
    url.hash = `${lat},${lon},${alt},${heading},,${when},,,${state.weather}`;
    window.open(url, '_blank', 'noopener');
  };
  $('openTile').onclick = () => selected && openTileInspector(selected);
  $('dropTile').onclick = () => selected && void dropCache([selected]);
  $('dropView').onclick = () => {
    const visible = chunks.renderList.map((c) => c.tile);
    if (checked('osm')) visible.push(...osm.renderList.map((c) => c.tile), ...farOsm.visibleTiles);
    const unique = new Map(visible.map((tile) => [`${tile.z}/${tile.x}/${tile.y}`, tile]));
    void dropCache([...unique.values()]);
  };
  $('dropAll').onclick = () => {
    if (!cacheResetPending && confirm('Удалить все кэшированные меши рельефа и OSM? Они будут собраны заново из исходных данных.')) void dropCache();
  };

  // mouse: drag pans, right button or Alt rotates and tilts, wheel zooms about the cursor
  let drag: { x: number; y: number; rotate: boolean; grab: LatLon; moved: number } | null = null;
  const at = (e: MouseEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  /** move the view so that the ground point `g` comes back under the pixel */
  const pinGround = (g: LatLon, px: number, py: number) => {
    const now = groundAt(px, py);
    const lon = state.centre.lon + g.lon - now.lon;
    state.centre = {
      lat: Math.max(-85, Math.min(85, state.centre.lat + g.lat - now.lat)),
      lon: ((lon + 540) % 360) - 180,
    };
  };
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('mousedown', (e) => {
    if (fly.on) {
      if (!locked()) capture();
      return;
    }
    const [x, y] = at(e);
    drag = { x: e.clientX, y: e.clientY, rotate: e.button === 2 || e.altKey, grab: groundAt(x, y), moved: 0 };
  });
  window.addEventListener('mousemove', (e) => {
    if (fly.on) return;
    const [x, y] = at(e);
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (drag.rotate) {
        state.yaw = ((state.yaw - dx * 0.3 + 540) % 360) - 180;
        state.tilt = Math.max(0, Math.min(MAX_TILT_DEG, state.tilt - dy * 0.3));
      } else {
        pinGround(drag.grab, x, y);
      }
    }
    if (e.target === canvas) {
      const ll = groundAt(x, y);
      const c = tileAt(ll);
      $('hover').textContent = `${ll.lat.toFixed(5)}, ${ll.lon.toFixed(5)}${c ? ` · тайл ${c.key}` : ''}`;
    }
  });
  window.addEventListener('mouseup', (e) => {
    const d = drag;
    drag = null;
    if (fly.on || !d || d.moved > 4 || d.rotate || e.target !== canvas) return;
    const [x, y] = at(e);
    const ll = groundAt(x, y);
    selected = tileAt(ll)?.tile ?? null;
    showTile();
    pacer.wake();
  });
  canvas.addEventListener('dblclick', (e) => {
    if (fly.on) return;
    const [x, y] = at(e);
    const c = tileAt(groundAt(x, y));
    if (c) openTileInspector(c.tile);
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (fly.on) {
      // the wheel sets the speed, by steps of ×1.25
      const f = fly.speedFactor * 1.25 ** -Math.sign(e.deltaY);
      fly.speedFactor = Math.max(FLY_SPEED_FACTOR_MIN, Math.min(FLY_SPEED_FACTOR_MAX, f));
      pacer.wake();
      return;
    }
    const [x, y] = at(e);
    const g = groundAt(x, y);
    state.span = Math.max(SPAN_MIN_M, Math.min(SPAN_MAX_M, state.span * Math.exp(e.deltaY * 0.0015)));
    pinGround(g, x, y);
  }, { passive: false });

  document.addEventListener('paste', onPaste);
  initFly();
  const f = hashFly();
  if (f) flyTo(state.centre, f.alt, f.heading, f.pitch, f.roll);
  startFromQuery();
  if (replayPlane) {
    const p = replayPlane;
    pasteMsg(`${p.model.cfg.id} · ${count.format(p.alt)} м · ${measure.format(p.speed)} м/с · курс ${measure.format(p.heading)}°`);
  }
  weatherSelect.value = state.weather;
  window.addEventListener('hashchange', () => {
    const f = hashFly();
    // leaving flight first: it hands its heading to the view's yaw, which the address then sets
    if (f === null) setFly(false);
    Object.assign(state, parseHash());
    if (f) flyTo(state.centre, f.alt, f.heading, f.pitch, f.roll);
    else if (fly.on) {
      fly.latLon = state.centre;
      cloudOriginNeedsReset = true;
    }
    airTrafficClockOffsetS = 0;
    syncSun();
  });

  syncSun();
  requestAnimationFrame(frame);
}

/**
 * A view given in the page's query, to set beside a photograph taken from the same place:
 * ?fly=lat,lon,alt,heading,pitch[,roll] starts free flight there (degrees; metres above sea level),
 * ?at=<ISO instant> puts the sun and the moon where they stood at that moment, and ?aod=<optical
 * depth> sets the haze to that day's aerosol. ?weather= names the simulator weather preset.
 */
function startFromQuery(): void {
  const q = new URLSearchParams(location.search);
  const f = (q.get('fly') ?? '').split(',').map(Number);
  if (f.length >= 3 && f.every(Number.isFinite) && Math.abs(f[0]) <= 85 && Math.abs(f[1]) <= 180) {
    flyTo({ lat: f[0], lon: f[1] }, f[2], f[3] ?? 0, f[4] ?? 0, f[5] ?? 0);
  }
  const at = new Date(q.get('at') ?? '');
  if (!Number.isNaN(at.getTime())) {
    const clock = solarClock(at, state.centre.lon);
    Object.assign(state, clock, { byTime: true });
    if (replayPlane) replayClock = { ...clock, at };
  }
  airTrafficClockOffsetS = 0;
  const aod = parseFloat(q.get('aod') ?? '');
  if (Number.isFinite(aod)) aodOverride = aod;
  state.weather = parsePreset(q.get('weather') ?? DEFAULT_WEATHER);
}

init();
