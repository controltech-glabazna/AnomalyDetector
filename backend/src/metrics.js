// Computations on vibration. RMS is shared with the simulator (the same computation as in the CSV generator).
import { rms } from '../../shared/signal.js';

export { rms };

/** The largest absolute value of a sample. */
export function peak(samples) {
  let max = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = Math.abs(samples[i]);
    if (value > max) max = value;
  }
  return max;
}

/**
 * Crest factor = peak / RMS. When RMS is zero (no signal), returns null
 * to avoid dividing by zero.
 */
export function crestFactor(samples) {
  const r = rms(samples);
  if (!(r > 1e-9)) return null;
  return peak(samples) / r;
}
