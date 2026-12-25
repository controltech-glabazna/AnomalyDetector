// Tests of backend parts without OPC UA: crest factor, history, assembling records, command checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crestFactor, peak, rms } from '../src/metrics.js';
import { rms as sharedRms } from '../../shared/signal.js';
import { History } from '../src/history.js';
import { RecordAssembler } from '../src/assembler.js';
import { validateCommand } from '../src/commands.js';

// --- crest factor ---
test('crest factor of a sine is √2', () => {
  const samples = new Float32Array(2048);
  for (let i = 0; i < samples.length; i++) samples[i] = 3 * Math.sin((2 * Math.PI * 25 * i) / 2048);
  assert.ok(Math.abs(crestFactor(samples) - Math.SQRT2) < 1e-3);
  assert.ok(Math.abs(peak(samples) - 3) < 1e-3);
});

test('crest factor of a zero signal is null (no division by zero)', () => {
  assert.equal(crestFactor(new Float32Array(2048)), null);
  assert.equal(crestFactor([]), null);
});

test('the backend uses the same RMS as the simulator', () => {
  assert.equal(rms, sharedRms);
});

// --- history ---
test('history keeps only the last 30 minutes', () => {
  const history = new History();
  for (let s = 0; s <= 40 * 60; s++) history.push({ t: s * 1000 });
  const list = history.list();
  assert.equal(list[0].t, 10 * 60 * 1000);
  assert.equal(list.length, 30 * 60 + 1);
  assert.equal(history.last.t, 40 * 60 * 1000);
});

// --- assembling records ---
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

test('values in any order are assembled by source time, records go in order', () => {
  const { assembler, records } = makeAssembler();
  assembler.setState('running', true);
  // two seconds, values mixed together
  assembler.addMeasured('speed', 100, 2000);
  assembler.addMeasured('waveform', wave(1), 1000);
  assembler.addMeasured('temperature', 21, 2000);
  assembler.addMeasured('speed', 50, 1000);
  assert.equal(records.length, 0, 'nothing is complete yet');
  assembler.addMeasured('waveform', wave(2), 2000);
  assert.equal(records.length, 0, 'second 2000 waits for the older 1000');
  assembler.addMeasured('temperature', 20, 1000);
  assert.deepEqual(records.map((r) => r.t), [1000, 2000]);
  assert.equal(records[0].speed, 50);
  assert.equal(records[0].temperature, 20);
  assert.equal(records[1].speed, 100);
  assert.equal(records[1].rms, 2);
  assert.equal(records[1].running, true);
});

test('a repeated or late value does not create a second record', () => {
  const { assembler, records } = makeAssembler();
  for (const key of KEYS) assembler.addMeasured(key, key === 'waveform' ? wave(1) : 1, 1000);
  for (const key of KEYS) assembler.addMeasured(key, key === 'waveform' ? wave(1) : 1, 1000);
  assembler.addMeasured('speed', 5, 500);
  assert.equal(records.length, 1);
});

test('a missing value is filled in with the last known one after waiting, a group without vibration is dropped', () => {
  const { assembler, records, clock } = makeAssembler();
  for (const key of KEYS) assembler.addMeasured(key, key === 'waveform' ? wave(1) : 7, 1000);
  clock.now = 10;
  assembler.addMeasured('waveform', wave(1), 2000); // speed and temperature are missing
  assembler.addMeasured('speed', 3, 3000); // vibration is missing
  assembler.flush();
  assert.equal(records.length, 1, 'still waiting');
  clock.now = 2100;
  assembler.flush();
  assert.deepEqual(records.map((r) => r.t), [1000, 2000]);
  assert.equal(records[1].speed, 7, 'filled in from the last known value');
  assert.equal(records[1].filled, true, 'a filled-in record is marked');
  assert.equal(records[0].filled, false);
  assert.equal(assembler.dropped, 1);
});

// --- commands ---
test('commands: allowed ones pass, others are rejected', () => {
  const state = { faultMode: 0 };
  assert.equal(validateCommand({ tag: 'speedSetpoint', value: 1500 }, state).ok, true);
  assert.equal(validateCommand({ tag: 'speedSetpoint', value: 1801 }, state).ok, false);
  assert.equal(validateCommand({ tag: 'speedSetpoint', value: '1500' }, state).ok, false);
  assert.equal(validateCommand({ tag: 'running', value: 1 }, state).ok, false);
  assert.equal(validateCommand({ tag: 'running', value: true }, state).ok, true);
  assert.equal(validateCommand({ tag: 'faultMode', value: 1.5 }, state).ok, false);
  assert.equal(validateCommand({ tag: 'faultSpeedup', value: 0 }, state).ok, false);
  assert.equal(validateCommand({ tag: 'faultSeverity', value: 100 }, state).ok, true);
  assert.equal(validateCommand({ tag: 'speed', value: 100 }, state).ok, false, 'measured values cannot be written');
  assert.equal(validateCommand({ tag: 'faultType', value: 2 }, state).ok, false, 'type only in manual mode');
  assert.equal(validateCommand({ tag: 'faultType', value: 2 }, { faultMode: 1 }).ok, true);
  assert.equal(validateCommand(null, state).ok, false);
});
