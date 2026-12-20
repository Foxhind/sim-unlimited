import { hash, vehicleType } from '../world/traffic-flow';

// Firing rate at idle and at 30 m/s, rise in rolling noise frequency, output trim and relative
// harmonics. Alternating strong and weak orders give the diesels their uneven beat.
const ENGINES = [
  // Passenger cars: compact, subdued saloon, sport, low burble.
  { idle: 36, cruise: 142, roll: 395, gain: 0.18, partials: [1, .39, .24, .11, .06] },
  { idle: 30, cruise: 108, roll: 315, gain: 0.17, partials: [1, .18, .08, .02] },
  { idle: 48, cruise: 180, roll: 370, gain: 0.21, partials: [.62, 1, .38, .24, .12, .04] },
  { idle: 28, cruise: 90,  roll: 275, gain: 0.23, partials: [.6, 1, .17, .57, .13, .19, .07] },
  // Rigid trucks.
  { idle: 25, cruise: 78, roll: 240, gain: 0.26, partials: [1, .58, .69, .21, .38, .13, .14, .08] },
  { idle: 32, cruise: 92, roll: 200, gain: 0.25, partials: [.45, .78, 1, .16, .12, .41, .08, .04, .15] },
  // Tractor units.
  { idle: 20, cruise: 58, roll: 160, gain: 0.31, partials: [.65, 1, .32, .86, .21, .48, .17, .2, .1, .1] },
  { idle: 27, cruise: 71, roll: 180, gain: 0.29, partials: [1, .43, .91, .35, .24, .63, .13, .08, .23] },
] as const;

/** The same appearance follows a vehicle through junctions and voice reassignment. */
export function roadEngineIndex(appearance: number): number {
  const type = vehicleType(appearance), seed = hash(appearance & 65535);
  return type === 0 ? seed % 4 : (type === 1 ? 4 : 6) + seed % 2;
}

/** Eight shared wavetables for all road voices, built once per audio context. */
export function roadEngines(ctx: BaseAudioContext) {
  return ENGINES.map(({ idle, cruise, roll, gain, partials }, index) => {
    const real = new Float32Array(partials.length + 1), imag = new Float32Array(real.length);
    for (let i = 0; i < partials.length; i++) {
      const phase = i * i * 0.73;
      real[i + 1] = partials[i] * Math.cos(phase);
      imag[i + 1] = partials[i] * Math.sin(phase);
    }
    const passengerCar = index < 4;
    const crossoverMs = passengerCar ? 9 : 11;
    const rollGain = passengerCar ? 1.1 : 1;
    const cruiseBoost = passengerCar ? 0 : 1.25;
    return { idle, cruise, roll, gain, crossoverMs, rollGain, cruiseBoost, wave: ctx.createPeriodicWave(real, imag) };
  });
}
