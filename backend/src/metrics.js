// Výpočty z kmitání. RMS je sdílené se simulátorem (stejný výpočet jako v generátoru CSV).
import { rms } from '../../shared/signal.js';

export { rms };

/** Největší absolutní hodnota vzorku. */
export function peak(samples) {
  let max = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = Math.abs(samples[i]);
    if (value > max) max = value;
  }
  return max;
}

/**
 * Crest factor = špička / RMS. Když je RMS nulové (žádný signál), vrací null,
 * aby se nedělilo nulou.
 */
export function crestFactor(samples) {
  const r = rms(samples);
  if (!(r > 1e-9)) return null;
  return peak(samples) / r;
}
