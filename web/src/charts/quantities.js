// Veličiny a jejich grafy: popisky, jednotky, barvy a výchozí rozsahy os (stejné na obou stránkách).

export const QUANTITIES = [
  { key: 'speed', label: 'Otáčky', unit: 'ot/min', decimals: 0, color: '--chart-speed', defaultRange: [0, 2000] },
  { key: 'pressure', label: 'Tlak', unit: 'bar', decimals: 2, color: '--chart-pressure', defaultRange: [0, 7] },
  { key: 'current', label: 'Proud', unit: 'A', decimals: 1, color: '--chart-current', defaultRange: [0, 25] },
  { key: 'temperature', label: 'Teplota', unit: '°C', decimals: 1, color: '--chart-temperature', defaultRange: [0, 100] },
  { key: 'rms', label: 'RMS kmitání', unit: 'mm/s', decimals: 2, color: '--chart-rms', defaultRange: [0, 3] },
];

const byKey = Object.fromEntries(QUANTITIES.map((q) => [q.key, q]));

/** Grafy stránky Stroj. */
export const MACHINE_CHARTS = [
  { title: 'Otáčky', unit: 'ot/min', decimals: 0, defaultRange: byKey.speed.defaultRange, series: [
    { key: 'speed', label: 'Otáčky', color: '--chart-speed' },
    { key: 'speedSetpoint', label: 'Žádané', color: '--chart-setpoint', dash: true },
  ] },
  ...['pressure', 'current', 'temperature', 'rms'].map((key) => ({
    title: byKey[key].label, unit: byKey[key].unit, decimals: byKey[key].decimals, defaultRange: byKey[key].defaultRange,
    series: [{ key, label: byKey[key].label, color: byKey[key].color }],
  })),
  { title: 'Crest factor', unit: '', decimals: 2, defaultRange: [0, 6], series: [{ key: 'crest', label: 'Crest factor', color: '--chart-crest' }] },
];

/** Grafy stránky Anomálie: naměřeno a odhad sítě v jednom grafu. */
export const EXPECTED_CHARTS = QUANTITIES.map((q) => ({
  title: q.label, unit: q.unit, decimals: q.decimals, defaultRange: q.defaultRange,
  series: [
    { key: q.key, label: 'Naměřeno', color: q.color },
    { key: `expected_${q.key}`, label: 'Odhad sítě', color: '--chart-expected', dash: true },
  ],
}));

/**
 * Popis odchylky veličiny podle výsledku sítě: čeho se týká, ne co je za poruchu.
 * @param {string} key veličina
 * @param {{valueRatio: number, volatilityRatio: number|null, direction: 'above'|'below', volatility: 'low'|'high'}} d
 * @returns {string|null} věta, nebo null když je veličina pod hranicí
 */
export function describeDeviation(key, d) {
  if (!d) return null;
  const valueOver = d.valueRatio > 1;
  const volOver = d.volatilityRatio != null && d.volatilityRatio > 1;
  if (!valueOver && !volOver) return null;
  // větší z obou poměrů určuje, co se popíše
  if (volOver && (!valueOver || d.volatilityRatio >= d.valueRatio)) {
    const low = d.volatility === 'low';
    return {
      speed: low ? 'otáčky přestaly kolísat' : 'otáčky neobvykle skáčou',
      pressure: low ? 'tlak přestal kolísat' : 'tlak neobvykle skáče',
      current: low ? 'proud přestal kolísat' : 'proud neobvykle skáče',
      temperature: low ? 'teplota přestala kolísat' : 'teplota neobvykle skáče',
      rms: low ? 'vibrace přestaly kolísat' : 'vibrace neobvykle skáčou',
    }[key];
  }
  const above = d.direction === 'above';
  return {
    speed: 'otáčky neodpovídají tlaku a proudu',
    pressure: above ? 'tlak je vyšší, než odpovídá otáčkám' : 'tlak je nižší, než odpovídá otáčkám',
    current: above ? 'proud je vyšší, než odpovídá otáčkám a tlaku' : 'proud je nižší, než odpovídá otáčkám a tlaku',
    temperature: above ? 'teplota je vyšší, než odpovídá provozu' : 'teplota je nižší, než odpovídá provozu',
    rms: above ? 'vibrace jsou vyšší, než odpovídá otáčkám' : 'vibrace jsou nižší, než odpovídá otáčkám',
  }[key];
}

export const QUANTITY_LABELS = Object.fromEntries(QUANTITIES.map((q) => [q.key, q.label]));
export const FAULT_NAMES = { 1: 'špička teploty', 2: 'opotřebení ložiska', 3: 'ucpané sání', 4: 'zamrzlý senzor' };
