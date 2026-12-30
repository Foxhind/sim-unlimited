import type { Renderer } from '../engine/renderer';
import { replayLink, type FlightFrame } from './flight-frame';

const LEGACY_KEY = 'sim-unlimited-consent';
const KEY = 'sim-unlimited-consent-v2';

/**
 * where reports go: VITE_REPORT_URL, or our own /api/report in dev. Empty in a static build without
 * an endpoint (GitHub Pages): telemetry is off and the consent screen is never shown.
 */
export const REPORT_URL: string =
  (import.meta.env.VITE_REPORT_URL as string | undefined) || (import.meta.env.DEV ? '/api/report' : '');

export type Consent = 'yes' | 'no' | null;

export function loadConsent(): Consent {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'yes' || v === 'no') return v;
    return localStorage.getItem(LEGACY_KEY) === 'no' ? 'no' : null;
  } catch {
    return null;
  }
}

export function saveConsent(allow: boolean): void {
  try {
    localStorage.setItem(KEY, allow ? 'yes' : 'no');
  } catch {
    // private mode: consent stays session-only
  }
}

/**
 * FPS/GPU/error reports and their flight frames go to our own REPORT_URL only.
 * Nothing is sent unless the canvas consent screen was accepted.
 */
export class Telemetry {
  private queue: Record<string, unknown>[] = [];
  private lastFlush = 0;
  private gpu = 'unknown';

  constructor(private enabled: () => boolean, renderer: Renderer, private capture: () => FlightFrame | undefined) {
    try {
      const gl = renderer.gl;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      this.gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    } catch {
      // privacy mode: GPU string stays unknown
    }
    window.addEventListener('error', (e) => this.report({ kind: 'error', message: e.message, source: e.filename, line: e.lineno }));
    window.addEventListener('unhandledrejection', (e) => this.report({ kind: 'rejection', message: String(e.reason) }));
  }

  report(event: Record<string, unknown>): void {
    if (!this.enabled()) return;
    const flight = this.capture();
    this.queue.push({ ...event, ts: Date.now(), gpu: this.gpu, ...(flight && { flight, replay: replayLink(flight) }) });
    if (this.queue.length > 50) this.queue.shift();
  }

  tick(now: number, fps: number, drawCalls: number): void {
    if (!this.enabled()) return;
    if (now - this.lastFlush < 60000) return;
    this.lastFlush = now;
    this.report({ kind: 'perf', fps: Math.round(fps), drawCalls });
    const batch = this.queue.splice(0);
    if (batch.length === 0) return;
    try {
      const body = JSON.stringify(batch);
      if (navigator.sendBeacon?.(REPORT_URL, body)) return;
      void fetch(REPORT_URL, { method: 'POST', body, keepalive: true }).catch(() => {});
    } catch {
      // offline: drop the batch
    }
  }
}
