// Vibration: 1 second of signal, 2048 samples (mm/s).
// Healthy machine: rotational frequency, twice that frequency, blade pass and noise.
// Bearing wear adds short impacts, a clogged intake adds noise.

import { NOMINAL_SPEED } from './constants.js';

export const SAMPLE_RATE = 2048; // samples per second
export const WAVEFORM_LENGTH = 2048; // 1 second

const BLADES = 6; // number of impeller blades
const BEARING_DEFECT_RATIO = 3.57; // impact frequency of a damaged bearing = 3.57 × rotational frequency
const RESONANCE_HZ = 620; // natural frequency of the structure, which an impact makes ring
const IMPACT_DECAY_S = 0.004; // how fast the ringing fades after an impact

// amplitudes (peak values) at nominal speed, mm/s
// RMS = sqrt((1.7² + 0.8² + 0.6²) / 2 + 0.5²) ≈ 1.48 mm/s
const AMP_1X = 1.7;
const AMP_2X = 0.8;
const AMP_BLADE = 0.6;
const NOISE = 0.5; // standard deviation of the noise
const NOISE_FLOOR = 0.02; // sensor noise, present even when the machine is stopped
const CLOG_NOISE = 1.2; // extra noise with a fully clogged intake
const IMPACT_AMP = 8; // impact strength with a fully worn bearing

const TWO_PI = 2 * Math.PI;

export class VibrationGenerator {
  /** @param {ReturnType<import('./random.js').createRandom>} rng */
  constructor(rng) {
    this.rng = rng;
    // the phase carries over between seconds, so the signal is continuous
    this.phase1x = rng.uniform(0, TWO_PI);
    this.phase2x = rng.uniform(0, TWO_PI);
    this.phaseBlade = rng.uniform(0, TWO_PI);
    this.samplesToImpact = 0; // samples left until the next bearing impact
    this.impactAge = Infinity; // samples since the last impact
    this.impactAmp = 0;
  }

  /**
   * Generates one second of vibration.
   * @param {{speed: number, bearing: number, clog: number}} input speed and fault strengths, 0 to 1
   * @returns {Float32Array}
   */
  generate({ speed, bearing, clog }) {
    const rng = this.rng;
    const out = new Float32Array(WAVEFORM_LENGTH);
    const f1 = Math.max(0, speed) / 60; // rotational frequency in Hz
    // vibration strength grows with speed
    const scale = Math.pow(Math.max(0, speed) / NOMINAL_SPEED, 1.5);
    const noiseSigma = Math.sqrt(NOISE_FLOOR ** 2 + (NOISE * scale) ** 2 + (CLOG_NOISE * clog * scale) ** 2);

    const dt = 1 / SAMPLE_RATE;
    const step1x = TWO_PI * f1 * dt;
    const impactInterval = f1 > 0.5 ? SAMPLE_RATE / (BEARING_DEFECT_RATIO * f1) : Infinity;
    const decaySamples = IMPACT_DECAY_S * SAMPLE_RATE;
    const resonanceStep = TWO_PI * RESONANCE_HZ * dt;

    for (let i = 0; i < WAVEFORM_LENGTH; i++) {
      this.phase1x = (this.phase1x + step1x) % TWO_PI;
      this.phase2x = (this.phase2x + 2 * step1x) % TWO_PI;
      this.phaseBlade = (this.phaseBlade + BLADES * step1x) % TWO_PI;

      let x =
        scale * (AMP_1X * Math.sin(this.phase1x) + AMP_2X * Math.sin(this.phase2x) + AMP_BLADE * Math.sin(this.phaseBlade)) +
        noiseSigma * rng.normal();

      // impacts of a worn bearing: a short ringing of the structure
      if (bearing > 0 && impactInterval !== Infinity) {
        this.samplesToImpact--;
        if (this.samplesToImpact <= 0) {
          this.samplesToImpact += impactInterval;
          this.impactAge = 0;
          this.impactAmp = IMPACT_AMP * bearing * scale * rng.uniform(0.7, 1.3);
        }
      }
      if (this.impactAge < 10 * decaySamples) {
        x += this.impactAmp * Math.exp(-this.impactAge / decaySamples) * Math.sin(resonanceStep * this.impactAge);
        this.impactAge++;
      }

      out[i] = x;
    }
    return out;
  }
}
