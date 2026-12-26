// Quantities and their charts: labels, units, colours and default axis ranges (the same on both pages).

export const QUANTITIES = [
  { key: 'speed', label: 'Speed', unit: 'rpm', decimals: 0, color: '--chart-speed', defaultRange: [0, 2000] },
  { key: 'pressure', label: 'Pressure', unit: 'bar', decimals: 2, color: '--chart-pressure', defaultRange: [0, 7] },
  { key: 'current', label: 'Current', unit: 'A', decimals: 1, color: '--chart-current', defaultRange: [0, 25] },
  { key: 'temperature', label: 'Temperature', unit: '°C', decimals: 1, color: '--chart-temperature', defaultRange: [0, 100] },
  { key: 'rms', label: 'Vibration RMS', unit: 'mm/s', decimals: 2, color: '--chart-rms', defaultRange: [0, 3] },
];

const byKey = Object.fromEntries(QUANTITIES.map((q) => [q.key, q]));

/** Charts of the Machine page. */
export const MACHINE_CHARTS = [
  { title: 'Speed', unit: 'rpm', decimals: 0, defaultRange: byKey.speed.defaultRange, series: [
    { key: 'speed', label: 'Speed', color: '--chart-speed' },
    { key: 'speedSetpoint', label: 'Setpoint', color: '--chart-setpoint', dash: true },
  ] },
  ...['pressure', 'current', 'temperature', 'rms'].map((key) => ({
    title: byKey[key].label, unit: byKey[key].unit, decimals: byKey[key].decimals, defaultRange: byKey[key].defaultRange,
    series: [{ key, label: byKey[key].label, color: byKey[key].color }],
  })),
  { title: 'Crest factor', unit: '', decimals: 2, defaultRange: [0, 6], series: [{ key: 'crest', label: 'Crest factor', color: '--chart-crest' }] },
];

/** Charts of the Anomalies page: measured value and the detector estimate in one chart. */
export const EXPECTED_CHARTS = QUANTITIES.map((q) => ({
  title: q.label, unit: q.unit, decimals: q.decimals, defaultRange: q.defaultRange,
  series: [
    { key: q.key, label: 'Measured', color: q.color },
    { key: `expected_${q.key}`, label: 'Estimate', color: '--chart-expected', dash: true },
  ],
}));

/**
 * Describes the deviation of a quantity from the detection result: what it concerns, not which fault it is.
 * @param {string} key quantity
 * @param {{valueRatio: number|null, volatilityRatio: number|null, direction: 'above'|'below', volatility: 'low'|'high'}} d
 * @returns {string|null} a sentence, or null when the quantity is below the limit
 */
export function describeDeviation(key, d) {
  if (!d) return null;
  const valueOver = d.valueRatio > 1;
  const volOver = d.volatilityRatio != null && d.volatilityRatio > 1;
  if (!valueOver && !volOver) return null;
  // the larger of the two ratios decides what is described
  if (volOver && (!valueOver || d.volatilityRatio >= d.valueRatio)) {
    const low = d.volatility === 'low';
    return {
      speed: low ? 'speed stopped fluctuating' : 'speed is jumping unusually',
      pressure: low ? 'pressure stopped fluctuating' : 'pressure is jumping unusually',
      current: low ? 'current stopped fluctuating' : 'current is jumping unusually',
      temperature: low ? 'temperature stopped fluctuating' : 'temperature is jumping unusually',
      rms: low ? 'vibration stopped fluctuating' : 'vibration is jumping unusually',
    }[key];
  }
  const above = d.direction === 'above';
  return {
    speed: 'speed does not match the other quantities',
    pressure: above ? 'pressure is higher than expected for the speed' : 'pressure is lower than expected for the speed',
    current: above ? 'current is higher than expected for the speed and pressure' : 'current is lower than expected for the speed and pressure',
    temperature: above ? 'temperature is higher than expected for the operation' : 'temperature is lower than expected for the operation',
    rms: above ? 'vibration is higher than expected for the speed' : 'vibration is lower than expected for the speed',
  }[key];
}

// keys are the same as in the backend and the detection service
export const ALGORITHM_LABELS = { autoencoder: 'Autoencoder', 'gradient-boosting': 'Gradient boosting' };
export const QUANTITY_LABELS = Object.fromEntries(QUANTITIES.map((q) => [q.key, q.label]));
export const FAULT_NAMES = { 1: 'sensor spike', 2: 'bearing wear', 3: 'clogged intake', 4: 'frozen sensor' };
