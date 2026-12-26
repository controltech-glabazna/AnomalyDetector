// Command: npm run generate:starts -- --seeds 2101,2102 --out folder [--part 0 --parts 4]
// Saves healthy cold and warm starts for the test, each to its own CSV. An existing file is not computed again.
// --part and --parts split the list, so that several processes can share the work.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { generateStartCsv } from './dataset.js';
import { testStarts } from './starts.js';

const { values } = parseArgs({
  options: {
    seeds: { type: 'string' },
    out: { type: 'string' },
    part: { type: 'string', default: '0' },
    parts: { type: 'string', default: '1' },
  },
});
const seeds = (values.seeds ?? '').split(',').map(Number);
const [part, parts] = [Number(values.part), Number(values.parts)];
if (!values.out || seeds.length < 2 || !seeds.every((s) => Number.isInteger(s) && s > 0)) {
  console.error('Error: --out and at least two whole-number --seeds separated by a comma are needed.');
  process.exit(1);
}
if (!(Number.isInteger(parts) && parts > 0 && Number.isInteger(part) && part >= 0 && part < parts)) {
  console.error('Error: --part must be from 0 to --parts minus 1.');
  process.exit(1);
}

const folder = resolve(values.out);
mkdirSync(folder, { recursive: true });
const starts = testStarts(seeds).filter((_, i) => i % parts === part);
for (const start of starts) {
  const file = resolve(folder, `${start.kind}_${start.before}_${start.pause}_${start.speed}_${start.seed}.csv`);
  if (!existsSync(file)) writeFileSync(file, generateStartCsv(start));
}
console.log(`${starts.length} starts in ${folder}`);
