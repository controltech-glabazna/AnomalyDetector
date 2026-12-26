// Test of accelerated CSV generation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCsv, generateStartCsv } from '../src/dataset.js';
import { testStarts } from '../src/starts.js';
import { PumpModel } from '../src/model/pump.js';
import { rms } from '../../shared/signal.js';

test('the CSV has the right columns and number of rows', () => {
  const lines = generateCsv({ seconds: 100, seed: 1 }).trimEnd().split('\n');
  assert.equal(lines[0], 't,speed,pressure,current,temperature,rms');
  assert.equal(lines.length, 101);
  assert.equal(lines[1].split(',').length, 6);
});

test('with faults, the columns fault_type and fault_level are added', () => {
  const lines = generateCsv({ seconds: 3600, seed: 1, faults: true }).trimEnd().split('\n');
  assert.equal(lines[0], 't,speed,pressure,current,temperature,rms,fault_type,fault_level');
  const faultRows = lines.slice(1).filter((l) => l.split(',')[6] !== '0');
  assert.ok(faultRows.length > 0, 'at least one fault happened within an hour');
});

test('fixed fault severity: the same faults at the same times, only at 100 % severity', () => {
  const parse = (csv) => csv.trimEnd().split('\n').slice(1).map((l) => l.split(','));
  const random = parse(generateCsv({ seconds: 2 * 3600, seed: 3, faults: true }));
  const full = parse(generateCsv({ seconds: 2 * 3600, seed: 3, faults: true, faultSeverity: 100 }));
  assert.deepEqual(full.map((r) => r[6]), random.map((r) => r[6]), 'types and times of faults did not change');
  const levels = full.filter((r) => r[6] !== '0' && r[6] !== '1').map((r) => Number(r[7]));
  assert.ok(levels.length > 0);
  assert.equal(Math.max(...levels), 100, 'a fully developed fault has a level of 100 %');
  const randomMax = Math.max(...random.filter((r) => r[6] !== '0').map((r) => Number(r[7])));
  assert.ok(randomMax <= 100);
});

test('the same seed gives the same file, a different seed a different one', () => {
  const a = generateCsv({ seconds: 1800, seed: 5 });
  const b = generateCsv({ seconds: 1800, seed: 5 });
  const c = generateCsv({ seconds: 1800, seed: 6 });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('the generator uses the same model and the same RMS computation as live mode', () => {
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

test('a series of starts follows the program without changing it and is repeatable', () => {
  const options = { seconds: 1800, seed: 5, startSeconds: 4 * 3600 };
  const csv = generateCsv(options);
  assert.equal(csv, generateCsv(options));
  assert.ok(csv.startsWith(generateCsv({ seconds: 1800, seed: 5 })), 'the rows of the program are the same as without the starts');
  assert.equal(csv.trimEnd().split('\n').length, 1 + 1800 + 4 * 3600);
});

test('the series contains cold, warm and hot starts, exactly 300 and 1800 rpm, and no pause under a minute', () => {
  const rows = generateCsv({ seconds: 60, seed: 101, startSeconds: 24 * 3600 }).trimEnd().split('\n').slice(1).map((l) => l.split(',').map(Number));
  const starts = [];
  let stopped = 0; // the motor is off = the current is exactly 0
  rows.forEach(([, , , current, temperature], i) => {
    if (current === 0) stopped++;
    else {
      if (stopped && i > 60 && i + 30 < rows.length) starts.push({ pause: stopped, temperature, speed: rows[i + 30][1] });
      stopped = 0;
    }
  });
  assert.ok(starts.length >= 60, `${starts.length} starts`);
  assert.ok(Math.min(...starts.map((s) => s.pause)) >= 60);
  for (const [name, low, high] of [['cold', 0, 30], ['warm', 30, 50], ['hot', 60, 100]]) {
    assert.ok(starts.filter((s) => s.temperature >= low && s.temperature < high).length >= 5, name);
  }
  for (const speed of [300, 1800]) assert.ok(starts.filter((s) => Math.abs(s.speed - speed) < 3).length >= 3, `${speed} rpm`);
});

test('starts of the test: cold ones with every seed, warm ones with two, the machine starts after the pause', () => {
  const starts = testStarts([7, 8, 9]);
  assert.equal(starts.filter((s) => s.kind === 'cold').length, 30);
  assert.equal(starts.filter((s) => s.kind === 'warm').length, 144);
  assert.equal(new Set(starts.map((s) => JSON.stringify(s))).size, starts.length, 'none is repeated');
  const speed = generateStartCsv({ before: 900, pause: 2, speed: 600, seed: 7 }).trimEnd().split('\n').slice(1).map((l) => Number(l.split(',')[1]));
  assert.equal(speed.length, (30 + 2 + 10) * 60);
  assert.ok(Math.abs(speed[1799] - 900) < 3);
  assert.equal(speed[1919], 0);
  assert.ok(speed[1920] > 0 && Math.abs(speed.at(-1) - 600) < 3);
});
