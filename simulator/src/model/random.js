// Náhoda podle seedu. Stejný seed dá vždy stejnou posloupnost čísel,
// takže jdou výsledky simulace zopakovat.

/** Z textu udělá 32bitové číslo (hash FNV-1a). */
function hashString(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Odvodí samostatný seed pro jednu část modelu (program, šum, poruchy...).
 * Každá část má vlastní posloupnost, takže např. zapnutí poruch nezmění program provozu.
 */
export function deriveSeed(seed, label) {
  return hashString(`${seed}:${label}`);
}

/**
 * Vytvoří generátor náhodných čísel (algoritmus mulberry32).
 * @param {number} seed
 */
export function createRandom(seed) {
  let state = seed >>> 0;
  let spareNormal = null;

  /** Rovnoměrně v intervalu [0, 1). */
  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Normální rozdělení se střední hodnotou 0 a směrodatnou odchylkou 1 (Box–Muller). */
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
    /** Rovnoměrně v intervalu [min, max). */
    uniform: (min, max) => min + (max - min) * next(),
    /** Celé číslo v intervalu [min, max] včetně obou krajů. */
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
  };
}
