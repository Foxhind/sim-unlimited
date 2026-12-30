import { mat4 } from 'gl-matrix';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Renderer } from '../src/engine/renderer';
import { forwardOf, upOf } from '../src/tools/fly-camera';
import { cameraAngles, replayLink, type FlightFrame } from '../src/ui/flight-frame';
import { loadConsent, Telemetry } from '../src/ui/telemetry';

const D2R = Math.PI / 180;
const frame: FlightFrame = {
  lat: 47.2603, lon: 11.3439, altM: 620, onGround: true, aircraft: 'c150', insignia: '', loadout: '',
  headingDeg: 243, trackDeg: 244, speedMs: 21, airspeedMs: 25,
  simTime: '2026-05-12T15:45:33.512Z', weather: 'rain', attitude: [0, 0, 0, 1], gear: 1,
  camera: { lat: 47.26054, lon: 11.3444, altM: 632, headingDeg: 229, pitchDeg: -15, rollDeg: 0, mode: 'orbit' },
};

afterEach(() => vi.unstubAllGlobals());

describe('flight telemetry replay', () => {
  it.each([[126, -25, 70], [312, 38, 180], [50, 90, -40], [50, -90, -40]])(
    'round-trips the camera basis for heading %d, pitch %d, roll %d',
    (heading, pitch, roll) => {
      const view = mat4.lookAt(mat4.create(), [0, 0, 0],
        forwardOf(heading * D2R, pitch * D2R), upOf(heading * D2R, pitch * D2R, roll * D2R));
      const a = cameraAngles(view);
      const yaw = a.headingDeg * D2R, tilt = a.pitchDeg * D2R;
      const replay = mat4.lookAt(mat4.create(), [0, 0, 0], forwardOf(yaw, tilt), upOf(yaw, tilt, a.rollDeg * D2R));
      Array.from(view).forEach((v, i) => expect(replay[i]).toBeCloseTo(v, 5));
    },
  );

  it('uses the camera position and keeps the actual MSL altitude of a grounded aircraft', () => {
    const url = new URL(replayLink(frame), 'http://localhost:5173/');
    expect(url.pathname).toBe('/relief.html');
    expect(url.searchParams.get('fly')?.split(',').map(Number)).toEqual([47.26054, 11.3444, 632, 229, -15, 0]);
    expect(url.searchParams.get('at')).toBe(frame.simTime);
    expect(url.searchParams.get('weather')).toBe(frame.weather);
    expect(url.searchParams.get('plane')?.split(',').slice(3, 6).map(Number)).toEqual([47.2603, 11.3439, 620]);
  });

  it('keeps the frame at report time and collects it only with consent', () => {
    const window = new EventTarget();
    const sendBeacon = vi.fn((_url: string, _body: string) => true);
    vi.stubGlobal('window', window);
    vi.stubGlobal('navigator', { sendBeacon });
    let allowed = false;
    let current = frame;
    const capture = vi.fn(() => current);
    const renderer = { gl: { getExtension: () => null } } as unknown as Renderer;
    const telemetry = new Telemetry(() => allowed, renderer, capture);
    telemetry.report({ kind: 'crash' });
    telemetry.tick(60000, 55, 300);
    expect(capture).not.toHaveBeenCalled();
    expect(sendBeacon).not.toHaveBeenCalled();

    allowed = true;
    telemetry.report({ kind: 'crash' });
    current = { ...frame, altM: 900 };
    telemetry.tick(60000, 55, 300);
    const [, body] = sendBeacon.mock.calls[0];
    expect(JSON.parse(body)).toMatchObject([
      { kind: 'crash', flight: frame, replay: replayLink(frame) },
      { kind: 'perf', flight: current, replay: replayLink(current) },
    ]);
  });

  it('keeps an old refusal and asks again after an old acceptance', () => {
    const local = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => local.get(key) ?? null });
    local.set('sim-unlimited-consent', 'no');
    expect(loadConsent()).toBe('no');
    local.set('sim-unlimited-consent', 'yes');
    expect(loadConsent()).toBeNull();
    local.set('sim-unlimited-consent-v2', 'yes');
    expect(loadConsent()).toBe('yes');
  });
});
