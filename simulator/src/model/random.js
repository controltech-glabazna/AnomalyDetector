// Randomness by seed. The same seed always gives the same sequence of numbers,
// so simulation results can be repeated.

/** Turns text into a 32-bit number (FNV-1a hash). */
function hashString(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Derives a separate seed for one part of the model (program, noise, faults...).
 * Each part has its own sequence, so e.g. turning faults on does not change the operating program.
 */
export function deriveSeed(seed, label) {
  return hashString(`${seed}:${label}`);
}

/**
 * Creates a random number generator (mulberry32 algorithm).
 * @param {number} seed
 */
export function createRandom(seed) {
  let state = seed >>> 0;
  let spareNormal = null;

  /** Uniform in the interval [0, 1). */
  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Normal distribution with mean 0 and standard deviation 1 (Box–Muller). */
  function normal() {
    if (spareNormal !== null) {
      const value = spareNormal;
      spareNormal = null;
      return value;
    }
    let u = 0;
    while (u === 0) u = next();
    const v = next();
    const magnitude = Math.sqrt(-2 * Math.log(u));
    spareNormal = magnitude * Math.sin(2 * Math.PI * v);
    return magnitude * Math.cos(2 * Math.PI * v);
  }

  return {
    next,
    normal,
    /** Uniform in the interval [min, max). */
    uniform: (min, max) => min + (max - min) * next(),
    /** Integer in the interval [min, max], both ends included. */
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
  };
}
