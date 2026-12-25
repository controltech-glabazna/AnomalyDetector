// Computations on the vibration signal, shared by the simulator (CSV generator) and the backend (live data).
// Both must compute the same way, so the function lives only here.

/**
 * RMS = square root of the mean of the squared samples.
 * @param {ArrayLike<number>} samples vibration samples (array or Float32Array)
 * @returns {number} RMS; 0 for empty input
 */
export function rms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sumOfSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    sumOfSquares += samples[i] * samples[i];
  }
  return Math.sqrt(sumOfSquares / samples.length);
}
