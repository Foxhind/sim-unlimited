import { AmbientMix, type ListeningPoint, type PassBy } from './ambient-mix';
import { Birdsong } from './birdsong';
import { roadEngineIndex, roadEngines } from './road-engines';
import { filter, gain, loop, osc, type SoundBank } from './sound-bank';

/** Sparse impacts over the rain wash. Two playback rates keep the stereo pattern drifting. */
function droplets(ctx: BaseAudioContext, bank: SoundBank): AudioBuffer {
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(1, sr * 5, sr);
  const data = buf.getChannelData(0), noise = bank.white.getChannelData(0);
  for (let i = 0; i < 440; i++) {
    const start = Math.floor(Math.random() * data.length);
    const length = Math.floor(sr * (0.003 + 0.022 * Math.random()));
    const level = 0.12 + 0.55 * Math.random() ** 3;
    const step = 2 * Math.PI * (650 + Math.random() * 2200) / sr;
    for (let j = 0; j < length; j++) {
      const env = level * (1 - j / length) ** 3;
      data[(start + j) % data.length] += env * (noise[(start + j) % noise.length] + 0.5 * Math.sin(step * j));
    }
  }
  return buf;
}

/** Independent stereo noise bands. Vegetation follows the wind envelope alone. */
class Bed {
  private wind: GainNode;
  private rain: GainNode;
  private drops: AudioBufferSourceNode;
  private dropGain: GainNode;
  private leaves: GainNode;
  private grass: GainNode;

  constructor(ctx: BaseAudioContext, bank: SoundBank, drops: AudioBuffer, dest: AudioNode, private side: number) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = side * 0.86;
    pan.connect(dest);
    const band = (buf: AudioBuffer, hz: number, output: AudioNode = pan) => {
      const noise = loop(ctx, buf);
      noise.playbackRate.value = 0.94 + Math.random() * 0.12;
      const g = gain(ctx, 0);
      noise.connect(filter(ctx, 'bandpass', hz, 0.85)).connect(g).connect(output);
      return g;
    };
    // Only wind swells. The rain wash follows precipitation intensity alone.
    const swell = gain(ctx, 1);
    this.wind = band(bank.brown, 210, swell);
    swell.connect(pan);
    const mod = loop(ctx, bank.wobble);
    mod.playbackRate.value = 0.1 * (1 + side * 0.065);
    mod.connect(gain(ctx, 0.68)).connect(swell.gain);
    // Soften the upper frequencies of both the steady rain and the individual drops.
    const rainTone = filter(ctx, 'highshelf', 2500);
    rainTone.gain.value = -7;
    rainTone.connect(pan);
    this.rain = band(bank.white, 1500, rainTone);
    this.drops = loop(ctx, drops);
    // Control drop impacts independently of the steady rain.
    this.dropGain = gain(ctx, 0);
    this.drops.connect(filter(ctx, 'lowpass', 3200, 0)).connect(this.dropGain).connect(rainTone);
    this.leaves = band(bank.white, 1650);
    this.grass = band(bank.white, 3600);
  }

  set(m: AmbientMix, t: number): void {
    const s = this.side;
    // Use the same wind heard aloft, with a small lift towards nearby buildings.
    const wind = 0.41 * m.breeze * (1 + s * 0.38 * m.windPan);
    const city = 0.018 * m.ground * m.city.level * (1 + s * m.city.pan);
    this.wind.gain.setTargetAtTime(wind + city, t, 0.28);
    const rainGain = 0.165;
    this.rain.gain.setTargetAtTime(rainGain * m.rainLevel, t, 0.25);
    this.dropGain.gain.setTargetAtTime(rainGain * 1.47 * m.dropLevel, t, m.dropLevel ? 0.25 : 0.025);
    this.drops.playbackRate.setTargetAtTime(0.57 + 0.64 * m.rain + s * 0.06, t, 0.4);
    this.leaves.gain.setTargetAtTime(0.21 * m.trees.level * (1 + s * m.trees.pan), t, 0.42);
    this.grass.gain.setTargetAtTime(0.092 * m.grass.level * (1 + s * m.grass.pan), t, m.city.level > 0 ? 0.06 : 0.35);
  }
}

/** One pitched motor and a moving noise band for tyres or exhaust. */
class TrafficVoice {
  private pan: StereoPannerNode;
  private out: GainNode;
  private motor: OscillatorNode;
  private tone: GainNode;
  private tyres?: AudioParam;
  private noise: BiquadFilterNode;
  private firing: PeriodicWave;
  private prop = false;
  private engine = -1;

  constructor(ctx: BaseAudioContext, bank: SoundBank, dest: AudioNode, private engines?: ReturnType<typeof roadEngines>) {
    this.pan = ctx.createStereoPanner();
    this.out = gain(ctx, 0);
    this.out.connect(this.pan).connect(dest);
    this.motor = osc(ctx, 'sine', 80);
    this.tone = gain(ctx, 0);
    this.motor.connect(this.tone).connect(this.out);
    this.noise = filter(ctx, 'bandpass', 400, 0.72);
    const rumble = loop(ctx, bank.brown).connect(this.noise);
    if (!engines) {
      rumble.connect(this.out);
      loop(ctx, bank.brown).connect(filter(ctx, 'lowpass', 130)).connect(this.out);
    } else {
      const rolling = gain(ctx, 0);
      rumble.connect(rolling).connect(this.out);
      this.tyres = rolling.gain;
    }
    this.firing = bank.firing;
  }

  set(pass: PassBy, ground: number, t: number): void {
    const level = ground * pass.level;
    this.out.gain.setTargetAtTime(level * (this.engines ? 0.53 : 0.86), t, 0.05);
    if (!level) return;
    this.pan.pan.setTargetAtTime(pass.pan, t, 0.035);
    if (this.engines && this.tyres) {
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
      this.tone.gain.setTargetAtTime(engine.gain * motor, t, 0.07);
      this.tyres.setTargetAtTime(ratio * motor, t, 0.07);
      this.noise.frequency.setTargetAtTime(pass.pitch * (190 + engine.roll * speed), t, 0.055);
      return;
    }
    if (pass.prop !== this.prop) {
      this.prop = pass.prop;
      if (this.prop) this.motor.setPeriodicWave(this.firing);
      else this.motor.type = 'sine';
    }
    const rpm = pass.power;
    const hz = this.prop ? 40 + 83 * rpm : 520 + 960 * rpm;
    this.motor.frequency.setTargetAtTime(pass.pitch * hz, t, 0.045);
    this.tone.gain.setTargetAtTime(this.prop ? 0.34 : 0.023, t, 0.07);
    this.noise.frequency.setTargetAtTime(pass.pitch * (210 + 620 * rpm), t, 0.055);
  }
}

export class Ambience {
  private mix = new AmbientMix();
  private beds: Bed[];
  private birds: Birdsong[];
  private cars: TrafficVoice[];
  private plane: TrafficVoice;
  private next = 0;

  constructor(private ctx: BaseAudioContext, bank: SoundBank, dest: AudioNode) {
    const drops = droplets(ctx, bank);
    this.birds = [new Birdsong(ctx, dest, false), new Birdsong(ctx, dest, true)];
    this.beds = [-1, 1].map((s) => new Bed(ctx, bank, drops, dest, s));
    // Share one stereo low-pass across the road voices, including the engine harmonics.
    const road = filter(ctx, 'lowpass', 650, 0);
    road.connect(dest);
    const engines = roadEngines(ctx);
    this.cars = this.mix.cars.map(() => new TrafficVoice(ctx, bank, road, engines));
    this.plane = new TrafficVoice(ctx, bank, dest);
  }

  /** Web Audio performs all interpolation between control ticks. */
  get due(): boolean {
    return this.ctx.currentTime >= this.next;
  }

  update(p: ListeningPoint): void {
    const t = this.ctx.currentTime;
    this.next = t + 1 / 16;
    const m = this.mix;
    m.update(p, t);
    for (const bed of this.beds) bed.set(m, t);
    for (const bird of this.birds) bird.set(p, m.birds.level, t);
    let energy = 0;
    for (const car of m.cars) energy += car.level * car.level;
    const roadGain = m.ground / Math.sqrt(Math.max(1, energy));
    for (let i = 0; i < this.cars.length; i++) this.cars[i].set(m.cars[i], roadGain, t);
    this.plane.set(m.plane, m.ground, t);
  }
}
