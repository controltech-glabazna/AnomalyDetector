// Command: npm run generate -- [--hours 8] [--seed 1] [--faults] [--fault-severity 100] [--starts 24] [--out path.csv]
// Computes the given operating time without OPC UA and saves it to a CSV (default folder: data/ in the project root).
// --starts adds a series of healthy cold and warm starts of the given length in hours (training data).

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
    starts: { type: 'string', default: '0' },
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
const startHours = Number(values.starts);
if (!(startHours >= 0) || (startHours > 0 && values.faults)) {
  console.error('Error: --starts must be a number of hours and cannot be combined with --faults.');
  process.exit(1);
}
if (!(hours > 0) || !Number.isInteger(seed)) {
  console.error('Error: --hours must be a positive number and --seed an integer.');
  process.exit(1);
}

const seconds = Math.round(hours * 3600);
const defaultName = `pump_seed${seed}_${values.hours}h${startHours ? `_starts${values.starts}h` : ''}${values.faults ? '_faults' : ''}${faultSeverity !== null ? `_sev${faultSeverity}` : ''}.csv`;
const outPath = resolve(values.out ?? resolve(projectRoot, 'data', defaultName));

const started = Date.now();
const csv = generateCsv({ seconds, seed, faults: values.faults, faultSeverity, startSeconds: Math.round(startHours * 3600) });
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, csv);

console.log(`Saved ${seconds + Math.round(startHours * 3600)} rows (${hours} h${startHours ? ` + ${startHours} h of starts` : ''}, seed ${seed}${values.faults ? ', with faults' : ''}${faultSeverity !== null ? `, severity ${faultSeverity} %` : ''}) to ${outPath}`);
console.log(`Took ${((Date.now() - started) / 1000).toFixed(1)} s`);
