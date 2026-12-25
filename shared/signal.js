// Výpočty nad signálem kmitání, sdílené simulátorem (generátor CSV) a backendem (živá data).
// Oba musí počítat stejně, proto je funkce jen tady.

/**
 * RMS = odmocnina z průměru druhých mocnin vzorků.
 * @param {ArrayLike<number>} samples vzorky kmitání (array nebo Float32Array)
 * @returns {number} RMS; pro prázdný vstup 0
 */
export function rms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sumOfSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    sumOfSquares += samples[i] * samples[i];
  }
  return Math.sqrt(sumOfSquares / samples.length);
}
