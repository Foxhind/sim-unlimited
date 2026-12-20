import { hash } from '../world/traffic-flow';
import type { AmbientMix, PassBy } from './ambient-mix';
import { roadEngineIndex, roadEngines } from './road-engines';
import { filter, gain, loop, osc, type SoundBank } from './sound-bank';

/** Separate patches of road texture for the low rumble and the broad tyre peak. */
function rollingNoise(ctx: BaseAudioContext, bank: SoundBank, dest: AudioNode) {
  const band = (hz: number, q: number, level: number) => {
    const source = loop(ctx, bank.brown);
    // The brown buffer's spectral knee is fixed in samples, not in Hz.
    source.playbackRate.value = (48000 / ctx.sampleRate) * (0.94 + 0.12 * Math.random());
    const f = filter(ctx, 'bandpass', hz, q);
    source.connect(f).connect(gain(ctx, level)).connect(dest);
    return f.frequency;
  };
  // In the highway reference, the 640–1280 Hz octave carries about 28% of the
  // energy. Above it the rolling spectrum falls by roughly 10 dB per octave.
  return { rumble: band(150, 0.55, 0.56), tread: band(805, 1.45, 1.65) };
}

class RoadVoice {
  private pan: StereoPannerNode;
  private out: GainNode;
  private motor: OscillatorNode;
  private tone: GainNode;
  private tyres: GainNode;
  private noise: ReturnType<typeof rollingNoise>;
  private engine = -1;

  constructor(ctx: BaseAudioContext, bank: SoundBank, dest: AudioNode, private engines: ReturnType<typeof roadEngines>) {
    this.pan = ctx.createStereoPanner();
    this.out = gain(ctx, 0);
    this.out.connect(this.pan).connect(dest);
    this.motor = osc(ctx, 'sine', 80);
    // Slightly uneven firing keeps engines of the same type from beating in lockstep.
    loop(ctx, bank.wobble).connect(gain(ctx, 16)).connect(this.motor.detune);
    this.tone = gain(ctx, 0);
    this.motor.connect(this.tone).connect(this.out);
    this.tyres = gain(ctx, 0);
    this.noise = rollingNoise(ctx, bank, this.tyres);
    this.tyres.connect(this.out);
  }

  set(pass: PassBy, level: number, t: number): void {
    this.out.gain.setTargetAtTime(level * pass.level, t, 0.045);
    if (!pass.level) return;
    this.pan.pan.setTargetAtTime(0.65 * pass.pan, t, 0.035);
    const index = roadEngineIndex(pass.id), engine = this.engines[index];
    if (index !== this.engine) {
      this.motor.setPeriodicWave(engine.wave);
      this.engine = index;
    }
    const speed = Math.min(1, pass.speed / 30);
    const hz = engine.idle + (engine.cruise - engine.idle) * speed;
    this.motor.frequency.setTargetAtTime(pass.pitch * hz, t, 0.045);
    // Equal-power crossfade. Heavy diesels stay prominent for longer.
    const ratio = pass.speed / engine.crossoverMs;
    const motor = 1 / Math.sqrt(1 + ratio * ratio);
    // A few louder engines stand out above the tyres. Keep their character across
    // voice changes, and leave the idle trims alone.
    const load = (hash(pass.id) / 4294967296) ** 3;
    const boost = 1 + speed * (engine.cruiseBoost + 1.6 * load);
    this.tone.gain.setTargetAtTime(engine.gain * motor * boost, t, 0.07);
    this.tyres.gain.setTargetAtTime(engine.rollGain * ratio * motor, t, 0.07);
    this.noise.rumble.setTargetAtTime(pass.pitch * (105 + 0.15 * engine.roll * speed), t, 0.055);
    this.noise.tread.setTargetAtTime(pass.pitch * (540 + engine.roll * speed), t, 0.035);
  }
}

/** A fixed voice budget for direct passes, plus two decorrelated sides of the traffic bed. */
export class RoadNoise {
  private cars: RoadVoice[];
  private left: AudioParam;
  private right: AudioParam;

  constructor(ctx: BaseAudioContext, bank: SoundBank, dest: AudioNode, private mix: AmbientMix) {
    const road = filter(ctx, 'highpass', 35, -2);
    road.connect(dest);
    const engines = roadEngines(ctx);
    this.cars = mix.cars.map(() => new RoadVoice(ctx, bank, road, engines));
    const side = (pan: number) => {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      const out = gain(ctx, 0);
      rollingNoise(ctx, bank, out);
      out.connect(panner).connect(road);
      return out.gain;
    };
    this.left = side(-0.85);
    this.right = side(0.85);
  }

  update(t: number): void {
    const m = this.mix;
    // Soft saturation lets individual passes rise above an already busy road.
    let power = m.roadPower;
    for (const car of m.cars) power += car.level * car.level;
    const level = 0.56 * m.ground / Math.sqrt(1 + 0.65 * power);
    for (let i = 0; i < this.cars.length; i++) this.cars[i].set(m.cars[i], level, t);
    const bed = level * Math.sqrt(0.5 * m.roadPower);
    const fade = bed ? 0.24 : 0.07;
    this.left.setTargetAtTime(bed * Math.sqrt(1 - 0.8 * m.roadPan), t, fade);
    this.right.setTargetAtTime(bed * Math.sqrt(1 + 0.8 * m.roadPan), t, fade);
  }
}
