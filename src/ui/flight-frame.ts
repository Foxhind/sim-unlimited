import type { mat4 } from 'gl-matrix';
import type { CameraMode } from '../flight/cameras';
import type { LatLon } from '../world/geodesy';
import type { WeatherPreset } from '../world/weather-preset';

interface Position extends LatLon {
  altM: number;
}

export interface FlightFrame extends Position {
  onGround: boolean;
  headingDeg: number;
  trackDeg: number;
  speedMs: number;
  airspeedMs: number;
  aircraft: string;
  insignia: string;
  loadout: string;
  simTime: string;
  weather: WeatherPreset;
  attitude: [number, number, number, number];
  gear: number;
  camera: Position & ReturnType<typeof cameraAngles> & { mode: CameraMode | 'crash' };
}

const R2D = 180 / Math.PI;

/** Compass heading, elevation and bank of the rendered camera in the east/up/south world frame. */
export function cameraAngles(view: mat4): { headingDeg: number; pitchDeg: number; rollDeg: number } {
  const horizontal = Math.hypot(view[2], view[10]);
  const vertical = horizontal < 1e-7;
  const yaw = vertical ? Math.atan2(view[8], view[0]) : Math.atan2(-view[2], view[10]);
  return {
    headingDeg: (yaw * R2D + 360) % 360,
    pitchDeg: Math.atan2(-view[6], horizontal) * R2D,
    rollDeg: vertical ? 0 : Math.atan2(-view[4], view[5]) * R2D,
  };
}

/** Relative to the simulator so a production report can be opened on a local dev server. */
export function replayLink(frame: FlightFrame): string {
  const c = frame.camera;
  const q = new URLSearchParams({
    fly: [c.lat.toFixed(7), c.lon.toFixed(7), c.altM.toFixed(2), c.headingDeg.toFixed(4),
      c.pitchDeg.toFixed(4), c.rollDeg.toFixed(4)].join(','),
    at: frame.simTime,
    weather: frame.weather,
    plane: [frame.aircraft, frame.insignia, frame.loadout, frame.lat.toFixed(7), frame.lon.toFixed(7),
      frame.altM.toFixed(2), ...frame.attitude.map(v => v.toFixed(6)), frame.gear.toFixed(3),
      frame.speedMs.toFixed(1), frame.headingDeg.toFixed(1), c.mode].join(','),
  });
  return `relief.html?${q}`;
}
