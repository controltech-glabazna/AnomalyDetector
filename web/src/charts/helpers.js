// Pomocné funkce pro grafy uPlot.

/** Barva z CSS proměnné v theme.css, např. cssVar('--chart-speed'). */
export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Zaokrouhlí nahoru/dolů na „hezké“ číslo (1, 2, 2,5, 5 × 10^n). */
function niceStep(value) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.abs(value) || 1));
  for (const m of [1, 2, 2.5, 5, 10]) if (Math.abs(value) <= m * magnitude) return m * magnitude;
  return 10 * magnitude;
}

/**
 * Pevný výchozí rozsah osy, který se rozšíří, jen když ho data překročí.
 * Šum zdravého stroje se tak neroztáhne přes celý graf.
 * @param {[number, number]} defaultRange
 * @returns {(u: object, dataMin: number|null, dataMax: number|null) => [number, number]}
 */
export function expandingRange([defaultMin, defaultMax]) {
  return (u, dataMin, dataMax) => {
    let min = defaultMin;
    let max = defaultMax;
    if (dataMax != null && dataMax > max) max = niceStep(dataMax * 1.05);
    if (dataMin != null && dataMin < min) min = -niceStep(-dataMin * 1.05);
    return [min, max];
  };
}

/** Totéž pro signál kolem nuly (kmitání): rozsah ±limit, rozšíří se souměrně. */
export function symmetricRange(limit) {
  return (u, dataMin, dataMax) => {
    const extent = Math.max(Math.abs(dataMin ?? 0), Math.abs(dataMax ?? 0));
    const value = extent > limit ? niceStep(extent * 1.05) : limit;
    return [-value, value];
  };
}

/** Mezera větší než tato hodnota (s) se v grafu nespojí. Záznamy chodí po 1 s. */
const GAP_SECONDS = 2.5;

/**
 * Připraví data pro uPlot: [časy v s, ...hodnoty]. Při výpadku vloží null,
 * takže čára se přes mezeru nespojí.
 * @param {object[]} records záznamy z backendu (t v ms)
 * @param {string[]} keys které hodnoty
 */
export function buildTimeData(records, keys) {
  const x = [];
  const ys = keys.map(() => []);
  let previous = null;
  for (const record of records) {
    const t = record.t / 1000;
    if (previous !== null && t - previous > GAP_SECONDS) {
      x.push((t + previous) / 2);
      ys.forEach((y) => y.push(null));
    }
    x.push(t);
    keys.forEach((key, i) => ys[i].push(record[key] ?? null));
    previous = t;
  }
  return [x, ...ys];
}

const formatters = new Map();
/** Číslo v českém formátu s pevným počtem desetinných míst. */
export function formatNumber(value, decimals = 1) {
  if (value == null || !Number.isFinite(value)) return '–';
  if (!formatters.has(decimals)) {
    formatters.set(decimals, new Intl.NumberFormat('cs-CZ', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
  }
  return formatters.get(decimals).format(value);
}

/** Čas HH:MM:SS. */
export function formatTime(ms) {
  if (!ms) return '–';
  return new Date(ms).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
