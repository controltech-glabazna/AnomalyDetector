// Testy částí backendu bez OPC UA: crest factor, historie, skládání záznamů, kontrola povelů.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crestFactor, peak, rms } from '../src/metrics.js';
import { rms as sharedRms } from '../../shared/signal.js';
import { History } from '../src/history.js';
import { RecordAssembler } from '../src/assembler.js';
import { validateCommand } from '../src/commands.js';

// --- crest factor ---
test('crest factor sinusu je √2', () => {
  const samples = new Float32Array(2048);
  for (let i = 0; i < samples.length; i++) samples[i] = 3 * Math.sin((2 * Math.PI * 25 * i) / 2048);
  assert.ok(Math.abs(crestFactor(samples) - Math.SQRT2) < 1e-3);
  assert.ok(Math.abs(peak(samples) - 3) < 1e-3);
});

test('crest factor nulového signálu je null (žádné dělení nulou)', () => {
  assert.equal(crestFactor(new Float32Array(2048)), null);
  assert.equal(crestFactor([]), null);
});

test('backend používá stejné RMS jako simulátor', () => {
  assert.equal(rms, sharedRms);
});

// --- historie ---
test('historie drží jen posledních 30 minut', () => {
  const history = new History();
  for (let s = 0; s <= 40 * 60; s++) history.push({ t: s * 1000 });
  const list = history.list();
  assert.equal(list[0].t, 10 * 60 * 1000);
  assert.equal(list.length, 30 * 60 + 1);
  assert.equal(history.last.t, 40 * 60 * 1000);
});

// --- skládání záznamů ---
const KEYS = ['speed', 'temperature', 'waveform'];
const wave = (value) => Float32Array.from([value, -value]);

function makeAssembler(clock = { now: 0 }) {
  const records = [];
  const assembler = new RecordAssembler({
    measuredKeys: KEYS,
    onRecord: (record) => records.push(record),
    graceMs: 2000,
    now: () => clock.now,
  });
  return { assembler, records, clock };
}

test('hodnoty v libovolném pořadí se složí podle času zdroje, záznamy jdou popořadě', () => {
  const { assembler, records } = makeAssembler();
  assembler.setState('running', true);
  // dvě sekundy, hodnoty promíchané mezi sebou
  assembler.addMeasured('speed', 100, 2000);
  assembler.addMeasured('waveform', wave(1), 1000);
  assembler.addMeasured('temperature', 21, 2000);
  assembler.addMeasured('speed', 50, 1000);
  assert.equal(records.length, 0, 'zatím není nic kompletní');
  assembler.addMeasured('waveform', wave(2), 2000);
  assert.equal(records.length, 0, 'sekunda 2000 čeká na starší 1000');
  assembler.addMeasured('temperature', 20, 1000);
  assert.deepEqual(records.map((r) => r.t), [1000, 2000]);
  assert.equal(records[0].speed, 50);
  assert.equal(records[0].temperature, 20);
  assert.equal(records[1].speed, 100);
  assert.equal(records[1].rms, 2);
  assert.equal(records[1].running, true);
});

test('opakovaná nebo opožděná hodnota nevytvoří druhý záznam', () => {
  const { assembler, records } = makeAssembler();
  for (const key of KEYS) assembler.addMeasured(key, key === 'waveform' ? wave(1) : 1, 1000);
  for (const key of KEYS) assembler.addMeasured(key, key === 'waveform' ? wave(1) : 1, 1000);
  assembler.addMeasured('speed', 5, 500);
  assert.equal(records.length, 1);
});

test('chybějící hodnota se po čekání doplní poslední známou, skupina bez kmitání se zahodí', () => {
  const { assembler, records, clock } = makeAssembler();
  for (const key of KEYS) assembler.addMeasured(key, key === 'waveform' ? wave(1) : 7, 1000);
  clock.now = 10;
  assembler.addMeasured('waveform', wave(1), 2000); // chybí speed a temperature
  assembler.addMeasured('speed', 3, 3000); // chybí kmitání
  assembler.flush();
  assert.equal(records.length, 1, 'zatím se čeká');
  clock.now = 2100;
  assembler.flush();
  assert.deepEqual(records.map((r) => r.t), [1000, 2000]);
  assert.equal(records[1].speed, 7, 'doplněno z poslední známé hodnoty');
  assert.equal(records[1].filled, true, 'doplněný záznam je označený');
  assert.equal(records[0].filled, false);
  assert.equal(assembler.dropped, 1);
});

// --- povely ---
test('povely: povolené projdou, ostatní jsou odmítnuty', () => {
  const state = { faultMode: 0 };
  assert.equal(validateCommand({ tag: 'speedSetpoint', value: 1500 }, state).ok, true);
  assert.equal(validateCommand({ tag: 'speedSetpoint', value: 1801 }, state).ok, false);
  assert.equal(validateCommand({ tag: 'speedSetpoint', value: '1500' }, state).ok, false);
  assert.equal(validateCommand({ tag: 'running', value: 1 }, state).ok, false);
  assert.equal(validateCommand({ tag: 'running', value: true }, state).ok, true);
  assert.equal(validateCommand({ tag: 'faultMode', value: 1.5 }, state).ok, false);
  assert.equal(validateCommand({ tag: 'faultSpeedup', value: 0 }, state).ok, false);
  assert.equal(validateCommand({ tag: 'faultSeverity', value: 100 }, state).ok, true);
  assert.equal(validateCommand({ tag: 'speed', value: 100 }, state).ok, false, 'měřené hodnoty nejdou zapsat');
  assert.equal(validateCommand({ tag: 'faultType', value: 2 }, state).ok, false, 'typ jen v režimu ručně');
  assert.equal(validateCommand({ tag: 'faultType', value: 2 }, { faultMode: 1 }).ok, true);
  assert.equal(validateCommand(null, state).ok, false);
});
