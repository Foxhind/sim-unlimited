import { latLonToEnu, type LatLon } from '../world/geodesy';
import type {
  AirportGroundNetwork,
  AirportRecord,
  RunwayEnd,
  TrafficAircraft,
} from './air-traffic-types';
import { angDiff, offsetLatLon, rwyText, type AirfieldLike, type NavDb, type Navaid } from './navaids';

const D2R = Math.PI / 180;
const norm360 = (a: number): number => ((a % 360) + 360) % 360;

export interface PlayerPresence {
  lat: number;
  lon: number;
  altM: number;
  headingDeg: number;
  speedMs: number;
  onGround: boolean;
}

function groundDistM(a: LatLon, b: LatLon): number {
  const [e, n] = latLonToEnu(a, b.lat, b.lon, 0);
  return Math.hypot(e, n);
}

/**
 * Registry of known airports and paved/unpaved runway ends synced from NavDb and map airfields.
 * Pairs reciprocal ends under a shared `physicalKey` and exposes Level 3 ground-network attachment.
 */
export class AirportRegistry {
  private readonly airportsById = new Map<string, AirportRecord>();
  private readonly runwaysById = new Map<string, RunwayEnd>();
  private readonly groundByAirport = new Map<string, AirportGroundNetwork>();
  private readonly seenAirfieldKeys = new Set<string>();
  private lastNavVersion = -1;
  private _version = 0;
  private unresolvedRunways = 0;

  get version(): number {
    return this._version;
  }

  all(): readonly AirportRecord[] {
    return [...this.airportsById.values()];
  }

  get(id: string): AirportRecord | undefined {
    return this.airportsById.get(id);
  }

  runway(id: string): RunwayEnd | undefined {
    return this.runwaysById.get(id);
  }

  /** Attach a Level 3 ground taxiway network to an airport (stored across NavDb resyncs). */
  attachGroundNetwork(airportId: string, ground: AirportGroundNetwork): void {
    if (this.groundByAirport.get(airportId) !== ground) {
      this._version++;
    }
    this.groundByAirport.set(airportId, ground);
    const ap = this.airportsById.get(airportId);
    if (ap) ap.ground = ground;
  }

  syncAirfields(fields: readonly AirfieldLike[]): boolean {
    let changed = false;
    for (const f of fields) {
      if (f.kind !== 'airport' && f.kind !== 'airfield') continue;
      const id = this.airfieldKey(f);
      if (this.seenAirfieldKeys.has(id) || this.airportsById.has(id)) continue;
      this.seenAirfieldKeys.add(id);
      // Avoid creating duplicate airport records if one already sits within 2.5 km with same code.
      const existing = this.findNearest(f, 2500, f.code?.toUpperCase());
      if (existing) continue;
      const record: AirportRecord = {
        id,
        name: (f.code ?? f.name ?? id).toUpperCase(),
        lat: f.lat,
        lon: f.lon,
        kind: f.kind,
        runways: [],
        ground: this.groundByAirport.get(id),
      };
      this.airportsById.set(id, record);
      this._version++;
      changed = true;
    }
    return changed;
  }

  syncNavDb(navDb: NavDb): boolean {
    if (navDb.version === this.lastNavVersion) return false;
    const before = this._version;
    this.lastNavVersion = navDb.version;
    for (const n of navDb.all()) {
      if (n.kind === 'ILS') this.ingestIls(n);
    }
    return this._version !== before;
  }

  private airfieldKey(f: AirfieldLike): string {
    const code = f.code?.trim().toUpperCase();
    if (code) return code;
    return `AF|${f.lat.toFixed(3)}|${f.lon.toFixed(3)}`;
  }

  private findNearest(at: LatLon, maxDistM: number, preferName?: string): AirportRecord | undefined {
    let best: AirportRecord | undefined;
    let bestD = maxDistM;
    for (const ap of this.airportsById.values()) {
      const d = groundDistM(at, ap);
      if (preferName && ap.name === preferName && d < maxDistM * 1.5) return ap;
      if (d < bestD) {
        bestD = d;
        best = ap;
      }
    }
    return best;
  }

  private ingestIls(n: Navaid): void {
    if (this.runwaysById.has(n.id)) {
      const existing = this.runwaysById.get(n.id)!;
      if (existing.elevM === undefined && n.elev !== undefined) {
        existing.elevM = n.elev;
        this.unresolvedRunways = Math.max(0, this.unresolvedRunways - 1);
        this._version++;
      }
      return;
    }
    const course = norm360(n.course ?? 0);
    const lenM = n.lenM ?? 2000;
    const widthM = n.widthM ?? 45;
    const threshold: LatLon = { lat: n.lat, lon: n.lon };
    const farEnd = offsetLatLon(threshold, course, lenM);
    const mid: LatLon = {
      lat: (threshold.lat + farEnd.lat) / 2,
      lon: (threshold.lon + farEnd.lon) / 2,
    };

    const nameKey = n.name.trim().toUpperCase();
    let airport = this.findNearest(mid, 5000, nameKey);
    if (!airport) {
      const apId = nameKey || `RWY|${mid.lat.toFixed(3)}|${mid.lon.toFixed(3)}`;
      airport = this.airportsById.get(apId);
      if (!airport) {
        airport = {
          id: apId,
          name: apId,
          lat: mid.lat,
          lon: mid.lon,
          kind: 'airport',
          runways: [],
          ground: this.groundByAirport.get(apId),
        };
        this.airportsById.set(apId, airport);
      }
    }

    // Check if the reciprocal end already exists on this airport (within 500 m & ~180 deg).
    let physicalKey: string | undefined;
    for (const r of airport.runways) {
      const d = groundDistM(farEnd, r.threshold);
      const oppDiff = Math.abs(angDiff(norm360(course + 180), r.courseDeg));
      if (d < 500 && oppDiff < 15) {
        physicalKey = r.physicalKey;
        break;
      }
    }
    physicalKey ??= `PHY|${airport.id}|${n.id}`;

    const rwy: RunwayEnd = {
      id: n.id,
      physicalKey,
      airportId: airport.id,
      rwy: rwyText(n),
      threshold,
      farEnd,
      courseDeg: course,
      lenM,
      widthM,
      elevM: n.elev,
      paved: true,
    };
    this.runwaysById.set(rwy.id, rwy);
    airport.runways.push(rwy);
    if (rwy.elevM === undefined) this.unresolvedRunways++;
    this._version++;
  }

  /** Lazily resolves terrain elevation for runway thresholds near `center`. */
  resolveElevations(groundAt: (ll: LatLon) => number | undefined, center: LatLon, maxDistM = 40000): void {
    if (this.unresolvedRunways === 0) return;
    for (const r of this.runwaysById.values()) {
      if (r.elevM !== undefined) continue;
      if (groundDistM(center, r.threshold) > maxDistM) continue;
      const h = groundAt(r.threshold);
      if (h !== undefined && Number.isFinite(h)) {
        r.elevM = Math.max(0, h);
        this.unresolvedRunways = Math.max(0, this.unresolvedRunways - 1);
        this._version++;
      }
    }
  }

  /** Picks a ready runway end (`elevM` known and `lenM >= minLenM`) aligned best into the headwind. */
  activeRunwayEnd(airport: AirportRecord, windFromDeg: number, minLenM: number): RunwayEnd | null {
    let best: RunwayEnd | null = null;
    let bestScore = -Infinity;
    for (const r of airport.runways) {
      if (r.elevM === undefined || r.lenM < minLenM) continue;
      // Headwind component: positive when runway course faces into windFromDeg.
      const headwind = Math.cos(angDiff(r.courseDeg, windFromDeg) * D2R);
      const score = headwind + Math.min(r.lenM, 4000) * 0.00015;
      if (score > bestScore) {
        bestScore = score;
        best = r;
      }
    }
    return best;
  }

  /** Airports within [minDistM, maxDistM] that have at least one ready runway for `minLenM`. */
  readyAirportsNear(center: LatLon, minDistM: number, maxDistM: number, windFromDeg: number, minLenM: number): { airport: AirportRecord; runway: RunwayEnd; distM: number }[] {
    const out: { airport: AirportRecord; runway: RunwayEnd; distM: number }[] = [];
    for (const airport of this.airportsById.values()) {
      const distM = groundDistM(center, airport);
      if (distM < minDistM || distM > maxDistM) continue;
      const runway = this.activeRunwayEnd(airport, windFromDeg, minLenM);
      if (runway) out.push({ airport, runway, distM });
    }
    return out;
  }

  hasAirportNear(at: LatLon, maxDistM: number): boolean {
    for (const ap of this.airportsById.values()) {
      if (groundDistM(at, ap) <= maxDistM) return true;
    }
    return false;
  }

  airportsNear(at: LatLon, maxDistM: number): AirportRecord[] {
    const out: AirportRecord[] = [];
    for (const ap of this.airportsById.values()) {
      if (groundDistM(at, ap) <= maxDistM) out.push(ap);
    }
    return out;
  }
}

export interface RunwayLocalCoords {
  alongM: number;
  crossM: number;
  aglM: number;
}

/** Projects a lat/lon/alt position into the runway end's local frame (along = +down runway, cross = +right). */
export function runwayLocalCoords(rwy: RunwayEnd, pos: LatLon, altM: number): RunwayLocalCoords {
  const [e, n] = latLonToEnu(rwy.threshold, pos.lat, pos.lon, 0);
  const h = rwy.courseDeg * D2R;
  const ux = Math.sin(h);
  const un = Math.cos(h);
  const rx = Math.cos(h);
  const rn = -Math.sin(h);
  return {
    alongM: e * ux + n * un,
    crossM: e * rx + n * rn,
    aglM: altM - (rwy.elevM ?? 0),
  };
}

/**
 * Enforces physical runway separation between AI aircraft and the player.
 * Both reciprocal ends share `physicalKey`, preventing head-on takeoffs/landings.
 */
export class RunwayController {
  isPlayerOccupying(rwy: RunwayEnd, player: PlayerPresence, includeShortFinal = true): boolean {
    const loc = runwayLocalCoords(rwy, player, player.altM);
    const stripWidth = Math.max(80, rwy.widthM * 2);
    if (loc.alongM >= -200 && loc.alongM <= rwy.lenM + 200 && Math.abs(loc.crossM) <= stripWidth && loc.aglM < 120) {
      return true;
    }
    if (includeShortFinal && loc.alongM >= -4000 && loc.alongM < 0 && Math.abs(loc.crossM) <= 450 && loc.aglM < 350) {
      const hdgDiff = Math.abs(angDiff(player.headingDeg, rwy.courseDeg));
      if (hdgDiff < 40) return true;
    }
    return false;
  }

  private onStripPhase(phase: TrafficAircraft['phase']): boolean {
    return phase === 'lineup' || phase === 'takeoff' || phase === 'flare' || phase === 'rollout';
  }

  canStartTakeoff(
    rwy: RunwayEnd,
    aircraft: readonly TrafficAircraft[],
    player?: PlayerPresence,
    ignoreId?: number,
  ): boolean {
    if (player && this.isPlayerOccupying(rwy, player, true)) return false;
    for (const ac of aircraft) {
      if (ac.destroyed || ac.id === ignoreId) continue;
      // Check any approaching or strip aircraft physically near this strip (covers reciprocal ends too).
      if (this.onStripPhase(ac.phase) || ac.phase === 'approach') {
        const loc = runwayLocalCoords(rwy, ac, ac.altM);
        if (loc.alongM >= -250 && loc.alongM <= rwy.lenM + 250 && Math.abs(loc.crossM) < 180 && loc.aglM < 150) {
          return false;
        }
        if (ac.phase === 'approach' && loc.alongM >= -4500 && loc.alongM <= rwy.lenM + 4500 && Math.abs(loc.crossM) < 600 && loc.aglM < 400) {
          return false;
        }
      }
    }
    return true;
  }

  canContinueApproach(
    rwy: RunwayEnd,
    self: TrafficAircraft,
    aircraft: readonly TrafficAircraft[],
    player?: PlayerPresence,
  ): boolean {
    if (player && this.isPlayerOccupying(rwy, player, false)) return false;
    const selfLoc = runwayLocalCoords(rwy, self, self.altM);
    for (const ac of aircraft) {
      if (ac.destroyed || ac.id === self.id) continue;
      if (this.onStripPhase(ac.phase)) {
        const loc = runwayLocalCoords(rwy, ac, ac.altM);
        if (loc.alongM >= -250 && loc.alongM <= rwy.lenM + 300 && Math.abs(loc.crossM) < 200 && loc.aglM < 150) {
          return false;
        }
      }
      if (ac.phase === 'approach' && ac.runwayEndId === rwy.id) {
        const otherLoc = runwayLocalCoords(rwy, ac, ac.altM);
        // Another aircraft ahead of us on final within 2200 m separation.
        if (otherLoc.alongM > selfLoc.alongM && otherLoc.alongM - selfLoc.alongM < 2200) {
          return false;
        }
      }
    }
    return true;
  }
}
