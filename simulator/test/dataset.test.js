// Test zrychleného generování CSV.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCsv } from '../src/dataset.js';
import { PumpModel } from '../src/model/pump.js';
import { rms } from '../../shared/signal.js';

test('CSV má správné sloupce a počet řádků', () => {
  const lines = generateCsv({ seconds: 100, seed: 1 }).trimEnd().split('\n');
  assert.equal(lines[0], 't,speed,pressure,current,temperature,rms');
  assert.equal(lines.length, 101);
  assert.equal(lines[1].split(',').length, 6);
});

test('s poruchami přibudou sloupce fault_type a fault_level', () => {
  const lines = generateCsv({ seconds: 3600, seed: 1, faults: true }).trimEnd().split('\n');
  assert.equal(lines[0], 't,speed,pressure,current,temperature,rms,fault_type,fault_level');
  const faultRows = lines.slice(1).filter((l) => l.split(',')[6] !== '0');
  assert.ok(faultRows.length > 0, 'během hodiny proběhla aspoň jedna porucha');
});

test('pevná síla poruch: stejné poruchy ve stejných časech, jen se silou 100 %', () => {
  const parse = (csv) => csv.trimEnd().split('\n').slice(1).map((l) => l.split(','));
  const random = parse(generateCsv({ seconds: 2 * 3600, seed: 3, faults: true }));
  const full = parse(generateCsv({ seconds: 2 * 3600, seed: 3, faults: true, faultSeverity: 100 }));
  assert.deepEqual(full.map((r) => r[6]), random.map((r) => r[6]), 'typy a časy poruch se nezměnily');
  const levels = full.filter((r) => r[6] !== '0' && r[6] !== '1').map((r) => Number(r[7]));
  assert.ok(levels.length > 0);
  assert.equal(Math.max(...levels), 100, 'plně rozvinutá porucha má úroveň 100 %');
  const randomMax = Math.max(...random.filter((r) => r[6] !== '0').map((r) => Number(r[7])));
  assert.ok(randomMax <= 100);
});

test('stejný seed dá stejný soubor, jiný seed jiný', () => {
  const a = generateCsv({ seconds: 1800, seed: 5 });
  const b = generateCsv({ seconds: 1800, seed: 5 });
  const c = generateCsv({ seconds: 1800, seed: 6 });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('generátor používá stejný model a stejný výpočet RMS jako živý režim', () => {
  const lines = generateCsv({ seconds: 300, seed: 9 }).trimEnd().split('\n').slice(1);
  const model = new PumpModel({ seed: 9 });
  model.write('ProgramActive', true);
  for (let t = 0; t < 300; t++) {
    model.step();
    const cols = lines[t].split(',');
    assert.equal(cols[1], model.measured.speed.toFixed(1));
    assert.equal(cols[4], model.measured.temperature.toFixed(2));
    assert.equal(cols[5], rms(model.waveform).toFixed(4));
  }
});
