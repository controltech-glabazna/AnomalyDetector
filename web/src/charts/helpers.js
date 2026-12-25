// Helper functions for the uPlot charts.

/** Colour from a CSS variable in theme.css, e.g. cssVar('--chart-speed'). */
export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Rounds away from zero to a "nice" number (1, 2, 2.5, 5 × 10^n). */
function niceStep(value) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.abs(value) || 1));
  for (const m of [1, 2, 2.5, 5, 10]) if (Math.abs(value) <= m * magnitude) return m * magnitude;
  return 10 * magnitude;
}

/**
 * Fixed default axis range that expands only when the data exceeds it.
 * The noise of a healthy machine thus does not stretch over the whole chart.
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

/** The same for a signal around zero (vibration): range ±limit, expands symmetrically. */
export function symmetricRange(limit) {
  return (u, dataMin, dataMax) => {
    const extent = Math.max(Math.abs(dataMin ?? 0), Math.abs(dataMax ?? 0));
    const value = extent > limit ? niceStep(extent * 1.05) : limit;
    return [-value, value];
  };
}

/** A gap longer than this (s) is not connected in the chart. Records arrive every 1 s. */
const GAP_SECONDS = 2.5;

/**
 * Prepares data for uPlot: [times in s, ...values]. Inserts null at an outage,
 * so the line does not connect across the gap.
 * @param {object[]} records records from the backend (t in ms)
 * @param {string[]} keys which values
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
/** Number in English format with a fixed number of decimal places. */
export function formatNumber(value, decimals = 1) {
  if (value == null || !Number.isFinite(value)) return '–';
  if (!formatters.has(decimals)) {
    formatters.set(decimals, new Intl.NumberFormat('en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
  }
  return formatters.get(decimals).format(value);
}

/** Time HH:MM:SS (24-hour). */
export function formatTime(ms) {
  if (!ms) return '–';
  return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
