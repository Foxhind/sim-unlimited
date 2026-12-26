import type { quat, vec3 } from 'gl-matrix';
import type { LatLon } from '../world/geodesy';
import type { AircraftId } from './aircraft';

/**
 * Flight lifecycle phases for AI air traffic.
 * Levels 1 & 2 drive takeoff, climb, cruise, descent, pattern, approach, flare, rollout, go_around.
 * Level 3 (ground taxi network) plugs into parked, taxi_out, holding_short, lineup, taxi_in.
 */
export type FlightPhase =
  | 'parked'
  | 'taxi_out'
  | 'holding_short'
  | 'lineup'
  | 'takeoff'
  | 'climb'
  | 'cruise'
  | 'descent'
  | 'pattern'
  | 'approach'
  | 'flare'
  | 'rollout'
  | 'taxi_in'
  | 'go_around';

export type TrafficRole = 'bizjet' | 'regional' | 'ga' | 'heavy' | 'warbird' | 'fighter';

export type PatternLeg = 'upwind' | 'crosswind' | 'downwind' | 'base';

export interface RunwayEnd {
  id: string;
  /** Shared across both reciprocal ends of the same physical runway strip. */
  physicalKey: string;
  airportId: string;
  rwy: string;
  threshold: LatLon;
  farEnd: LatLon;
  courseDeg: number;
  lenM: number;
  widthM: number;
  elevM?: number;
  paved: boolean;
}

export type TaxiNodeKind = 'stand' | 'taxi' | 'hold_short' | 'runway_entry' | 'runway_exit';

export interface TaxiNode {
  id: string;
  kind: TaxiNodeKind;
  lat: number;
  lon: number;
  headingDeg?: number;
  runwayEndId?: string;
  maxWingspanM?: number;
}

export interface TaxiLeg {
  from: string;
  to: string;
  points: LatLon[];
  maxSpeedMs: number;
  onRunway?: boolean;
}

/** Extension seam for Level 3 ground taxiway networks attached per airport. */
export interface AirportGroundNetwork {
  stands(): readonly TaxiNode[];
  holdShortFor(runwayEndId: string): TaxiNode | null;
  exitFor(runwayEndId: string, alongM: number): TaxiNode | null;
  route(fromNodeId: string, toNodeId: string): TaxiLeg[] | null;
}

export interface AirportRecord {
  id: string;
  name: string;
  lat: number;
  lon: number;
  kind: 'airport' | 'airfield';
  runways: RunwayEnd[];
  ground?: AirportGroundNetwork;
}

export interface GroundRouteState {
  legs: TaxiLeg[];
  legIdx: number;
  ptIdx: number;
  targetNodeId: string;
}

export interface ContrailSample {
  lat: number;
  lon: number;
  altM: number;
  age: number;
}

export interface TrafficLightsState {
  nav: boolean;
  beacon: boolean;
  strobe: boolean;
  landing: boolean;
}

export const DEFAULT_TRAFFIC_SEED = 0x53494d31;

export const CONTRAIL_CAPACITY = 56;
export const CONTRAIL_MAX_AGE_S = 45;
export const CONTRAIL_SAMPLE_INTERVAL_S = 0.6;
export const CONTRAIL_MIN_ALT_M = 6500;

export interface TrafficAircraft {
  id: number;
  flightKey?: string;
  callsign: string;
  aircraftId: AircraftId;
  insigniaId?: string;
  role: TrafficRole;

  /** Canonical geographic & kinematic state (immune to floating-origin rebase). */
  lat: number;
  lon: number;
  altM: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  speedMs: number;
  climbRateMs: number;
  yawRateDegS?: number;

  /** Systems & lighting. */
  gear: number;
  flaps: number;
  throttle: number;
  lights: TrafficLightsState;
  strobePhase: number;

  /** Mission & phase machine state. */
  phase: FlightPhase;
  phaseTime: number;
  originId?: string;
  destId?: string;
  cruiseAltM: number;
  targetLat?: number;
  targetLon?: number;
  runwayEndId?: string;
  patternLeg?: PatternLeg;
  patternSide?: 1 | -1;
  touchAndGo?: boolean;
  groundRoute?: GroundRouteState;
  standNodeId?: string;
  yieldTimer?: number;
  pushbackRemainingM?: number;
  destroyed: boolean;
  fadeOut?: number;

  /** Fixed-capacity contrail ring buffer. */
  contrail: ContrailSample[];
  contrailHead: number;
  contrailCount: number;
  contrailTimer: number;

  /** World-space cache updated relative to active floating origin. */
  pos: vec3;
  vel: vec3;
  quat: quat;
  distM: number;
}

export interface TrafficMapItem {
  id: number;
  callsign: string;
  lat: number;
  lon: number;
  altM: number;
  headingDeg: number;
  role: TrafficRole;
  phase: FlightPhase;
}
