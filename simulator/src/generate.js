// Příkaz: npm run generate -- [--hours 8] [--seed 1] [--faults] [--fault-severity 100] [--out cesta.csv]
// Spočítá zadanou dobu provozu bez OPC UA a uloží ji do CSV (výchozí složka data/ v kořeni projektu).

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { generateCsv } from './dataset.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const { values } = parseArgs({
  options: {
    hours: { type: 'string', default: '8' },
    seed: { type: 'string', default: '1' },
    faults: { type: 'boolean', default: false },
    'fault-severity': { type: 'string' },
    out: { type: 'string' },
  },
});

const hours = Number(values.hours);
const seed = Number(values.seed);
const faultSeverity = values['fault-severity'] === undefined ? null : Number(values['fault-severity']);
if (faultSeverity !== null && (!values.faults || !(faultSeverity >= 0 && faultSeverity <= 100))) {
  console.error('Chyba: --fault-severity musí být 0 až 100 a jde jen s --faults.');
  process.exit(1);
}
if (!(hours > 0) || !Number.isInteger(seed)) {
  console.error('Chyba: --hours musí být kladné číslo a --seed celé číslo.');
  process.exit(1);
}

const seconds = Math.round(hours * 3600);
const defaultName = `pump_seed${seed}_${values.hours}h${values.faults ? '_faults' : ''}${faultSeverity !== null ? `_sev${faultSeverity}` : ''}.csv`;
const outPath = resolve(values.out ?? resolve(projectRoot, 'data', defaultName));

const started = Date.now();
const csv = generateCsv({ seconds, seed, faults: values.faults, faultSeverity });
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, csv);

console.log(`Uloženo ${seconds} řádků (${hours} h, seed ${seed}${values.faults ? ', s poruchami' : ''}${faultSeverity !== null ? `, síla ${faultSeverity} %` : ''}) do ${outPath}`);
console.log(`Trvalo ${((Date.now() - started) / 1000).toFixed(1)} s`);
