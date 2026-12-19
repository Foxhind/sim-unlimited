/** a looping buffer started at a random point, so every voice gets its own stretch of noise */
export function loop(ctx: BaseAudioContext, buf: AudioBuffer, when = 0): AudioBufferSourceNode {
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  src.start(when, Math.random() * buf.duration);
  return src;
}

export function filter(ctx: BaseAudioContext, type: BiquadFilterType, freq: number, q = 0.707): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  return f;
}

export function gain(ctx: BaseAudioContext, v: number): GainNode {
  const g = ctx.createGain();
  g.gain.value = v;
  return g;
}

export function osc(ctx: BaseAudioContext, type: OscillatorType, freq: number): OscillatorNode {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  o.start();
  return o;
}

/** Shared sources: brown noise (deep, for roars), white noise (wind, bursts), a slow random wobble, the firing wave. */
export class SoundBank {
  readonly white: AudioBuffer;
  readonly brown: AudioBuffer;
  /** smooth random -1..1 at about 7 knots a second: combustion unevenness, burner flutter */
  readonly wobble: AudioBuffer;
  /** an exhaust pulse train: strong low harmonics rolling off, fixed random phases so it is not a buzzy saw */
  readonly firing: PeriodicWave;

  constructor(ctx: BaseAudioContext) {
    const sr = ctx.sampleRate;
    const len = sr * 4;
    this.white = ctx.createBuffer(1, len, sr);
    this.brown = ctx.createBuffer(1, len, sr);
    this.wobble = ctx.createBuffer(1, len, sr);
    const w = this.white.getChannelData(0);
    const b = this.brown.getChannelData(0);
    let last = 0;
    let peak = 0;
    for (let i = 0; i < len; i++) {
      w[i] = Math.random() * 2 - 1;
      last = (last + 0.02 * w[i]) / 1.02;
      b[i] = last;
      peak = Math.max(peak, Math.abs(last));
    }
    // brown noise drifts: take out the mean, scale to a peak of 1, and fade the ends together so the loop is seamless
    let mean = 0;
    for (let i = 0; i < len; i++) mean += b[i];
    mean /= len;
    const fade = Math.floor(sr * 0.05);
    for (let i = 0; i < len; i++) b[i] = (b[i] - mean) / peak;
    for (let i = 0; i < fade; i++) {
      const a = i / fade;
      b[i] = b[i] * a + b[len - fade + i] * (1 - a);
    }
    const wb = this.wobble.getChannelData(0);
    const knotsPerSec = 7;
    const knots = Array.from({ length: 4 * knotsPerSec }, () => Math.random() * 2 - 1);
    for (let i = 0; i < len; i++) {
      const x = (i / sr) * knotsPerSec;
      const k = Math.floor(x);
      const f = x - k;
      const s = f * f * (3 - 2 * f);
      wb[i] = knots[k % knots.length] * (1 - s) + knots[(k + 1) % knots.length] * s;
    }
    const H = 32;
    const re = new Float32Array(H + 1);
    const im = new Float32Array(H + 1);
    for (let n = 1; n <= H; n++) {
      const a = Math.exp(-n / 7) / n ** 0.6;
      const ph = Math.random() * Math.PI * 2;
      re[n] = a * Math.cos(ph);
      im[n] = a * Math.sin(ph);
    }
    this.firing = ctx.createPeriodicWave(re, im);
  }
}
