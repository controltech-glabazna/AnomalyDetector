// Command: npm run generate -- [--hours 8] [--seed 1] [--faults] [--fault-severity 100] [--out path.csv]
// Computes the given operating time without OPC UA and saves it to a CSV (default folder: data/ in the project root).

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
  console.error('Error: --fault-severity must be 0 to 100 and works only with --faults.');
  process.exit(1);
}
if (!(hours > 0) || !Number.isInteger(seed)) {
  console.error('Error: --hours must be a positive number and --seed an integer.');
  process.exit(1);
}

const seconds = Math.round(hours * 3600);
const defaultName = `pump_seed${seed}_${values.hours}h${values.faults ? '_faults' : ''}${faultSeverity !== null ? `_sev${faultSeverity}` : ''}.csv`;
const outPath = resolve(values.out ?? resolve(projectRoot, 'data', defaultName));

const started = Date.now();
const csv = generateCsv({ seconds, seed, faults: values.faults, faultSeverity });
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, csv);

console.log(`Saved ${seconds} rows (${hours} h, seed ${seed}${values.faults ? ', with faults' : ''}${faultSeverity !== null ? `, severity ${faultSeverity} %` : ''}) to ${outPath}`);
console.log(`Took ${((Date.now() - started) / 1000).toFixed(1)} s`);
