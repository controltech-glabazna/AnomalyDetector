// Kmitání: 1 sekunda signálu, 2048 vzorků (mm/s).
// Zdravý stroj: otáčková frekvence, její dvojnásobek, průchod lopatek a šum.
// Ložisko přidá krátké rázy, ucpané sání přidá šum.

import { NOMINAL_SPEED } from './constants.js';

export const SAMPLE_RATE = 2048; // vzorků za sekundu
export const WAVEFORM_LENGTH = 2048; // 1 sekunda

const BLADES = 6; // počet lopatek oběžného kola
const BEARING_DEFECT_RATIO = 3.57; // frekvence rázů poškozeného ložiska = 3,57 × otáčková frekvence
const RESONANCE_HZ = 620; // vlastní frekvence konstrukce, na které ráz „zazvoní“
const IMPACT_DECAY_S = 0.004; // jak rychle zvonění po rázu odezní

// amplitudy (špičkové hodnoty) při jmenovitých otáčkách, mm/s
// RMS = sqrt((1,7² + 0,8² + 0,6²) / 2 + 0,5²) ≈ 1,48 mm/s
const AMP_1X = 1.7;
const AMP_2X = 0.8;
const AMP_BLADE = 0.6;
const NOISE = 0.5; // směrodatná odchylka šumu
const NOISE_FLOOR = 0.02; // šum senzoru i u stojícího stroje
const CLOG_NOISE = 1.2; // šum navíc při plně ucpaném sání
const IMPACT_AMP = 8; // síla rázu při plně opotřebeném ložisku

const TWO_PI = 2 * Math.PI;

export class VibrationGenerator {
  /** @param {ReturnType<import('./random.js').createRandom>} rng */
  constructor(rng) {
    this.rng = rng;
    // fáze se mezi sekundami zachovává, signál navazuje
    this.phase1x = rng.uniform(0, TWO_PI);
    this.phase2x = rng.uniform(0, TWO_PI);
    this.phaseBlade = rng.uniform(0, TWO_PI);
    this.samplesToImpact = 0; // kolik vzorků zbývá do dalšího rázu ložiska
    this.impactAge = Infinity; // kolik vzorků uplynulo od posledního rázu
    this.impactAmp = 0;
  }

  /**
   * Vygeneruje jednu sekundu kmitání.
   * @param {{speed: number, bearing: number, clog: number}} input otáčky a síla poruch 0 až 1
   * @returns {Float32Array}
   */
  generate({ speed, bearing, clog }) {
    const rng = this.rng;
    const out = new Float32Array(WAVEFORM_LENGTH);
    const f1 = Math.max(0, speed) / 60; // otáčková frekvence v Hz
    // síla kmitání roste s otáčkami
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

      // rázy opotřebeného ložiska: krátké zazvonění konstrukce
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
