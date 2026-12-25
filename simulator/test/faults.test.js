// Fault tests: each fault has its described effect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PumpModel } from '../src/model/pump.js';
import { FaultMode, FaultType } from '../src/model/faults.js';
import { runFor, steadyMachine, average } from './helpers.js';

/** A warm machine at 1500 rpm in the "manual" mode, severity 100 %. */
function warmMachine(speedup = 10000) {
  const model = steadyMachine(1500);
  model.write('FaultMode', FaultMode.MANUAL);
  model.write('FaultSeverity', 100);
  model.write('FaultSpeedup', speedup);
  return model;
}

test('FaultType can be written only in manual mode', () => {
  const model = new PumpModel();
  assert.equal(model.write('FaultType', FaultType.BEARING), 'invalid_state');
  model.write('FaultMode', FaultMode.RANDOM);
  assert.equal(model.write('FaultType', FaultType.BEARING), 'invalid_state');
  model.write('FaultMode', FaultMode.MANUAL);
  assert.equal(model.write('FaultType', FaultType.BEARING), null);
  assert.equal(model.write('FaultType', 5), 'out_of_range');
});

test('mode none turns the fault off', () => {
  const model = warmMachine();
  model.write('FaultType', FaultType.CLOG);
  runFor(model, 5);
  assert.equal(model.faults.active, true);
  model.write('FaultMode', FaultMode.NONE);
  assert.equal(model.faults.active, false);
  assert.equal(model.read().Simulation.FaultLevel, 0);
});

test('sensor spike: temperature jumps by ~30 °C for 2–3 s and the fault turns itself off', () => {
  const model = warmMachine();
  const before = model.temperature;
  model.write('FaultType', FaultType.SPIKE);
  const jumps = [];
  for (let i = 0; i < 6; i++) {
    model.step();
    jumps.push(model.measured.temperature - model.temperature);
  }
  const spikeSeconds = jumps.filter((d) => d > 25).length;
  assert.ok(spikeSeconds >= 2 && spikeSeconds <= 3, `the spike lasted ${spikeSeconds} s`);
  assert.ok(Math.max(...jumps) < 31);
  assert.ok(Math.abs(model.temperature - before) < 0.5, 'the actual temperature did not change');
  assert.equal(model.faults.active, false);
  assert.equal(model.faults.type, FaultType.NONE);
});

test('bearing wear: impacts and higher RMS, later temperature (up to +25 °C) and slightly higher current', () => {
  const healthy = average(warmMachine());
  const model = warmMachine();
  model.write('FaultType', FaultType.BEARING);
  runFor(model, 130); // full development in 14 days / 10000 ≈ 121 s
  assert.equal(model.faults.level, 100);
  const early = average(model);
  assert.ok(early.rms > 1.5 * healthy.rms, `RMS ${healthy.rms.toFixed(2)} -> ${early.rms.toFixed(2)}`);
  assert.ok(early.peak / early.rms > (healthy.peak / healthy.rms) * 1.2, 'impacts raise the peak/RMS ratio');
  assert.ok(early.temperature - healthy.temperature < 15, 'the temperature is only starting to rise');

  runFor(model, 30 * 60);
  const late = average(model);
  const tempRise = late.temperature - healthy.temperature;
  assert.ok(tempRise > 20 && tempRise < 27, `temperature +${tempRise.toFixed(1)} °C`);
  const currentRise = late.current - healthy.current;
  assert.ok(currentRise > 0.5 && currentRise < 2, `current +${currentRise.toFixed(2)} A`);
});

test('at speedup 1, bearing wear develops over 14 days', () => {
  const model = warmMachine(1);
  model.write('FaultType', FaultType.BEARING);
  runFor(model, 86400);
  assert.ok(Math.abs(model.faults.level - 100 / 14) < 0.1, `after 1 day ${model.faults.level.toFixed(2)} %`);
});

test('clogged intake: pressure −50 %, lower current, noise in vibration, speed unchanged', () => {
  const healthy = average(warmMachine());
  const model = warmMachine();
  model.write('FaultType', FaultType.CLOG);
  runFor(model, 30); // 2 h / 10000 = 0.72 s
  const clogged = average(model);
  const pressureRatio = clogged.pressure / healthy.pressure;
  assert.ok(pressureRatio > 0.45 && pressureRatio < 0.55, `pressure ${(pressureRatio * 100).toFixed(0)} %`);
  assert.ok(clogged.current < healthy.current - 1, 'the current dropped');
  assert.ok(clogged.rms > 1.15 * healthy.rms, 'more noise in the vibration');
  assert.ok(Math.abs(clogged.speed - healthy.speed) < 3, 'speed unchanged');
});

test('at speedup 1, a clogged intake develops over 2 hours', () => {
  const model = warmMachine(1);
  model.write('FaultType', FaultType.CLOG);
  runFor(model, 3600);
  assert.ok(Math.abs(model.faults.level - 50) < 0.1);
  runFor(model, 3600);
  assert.equal(model.faults.level, 100);
});

test('frozen sensor: temperature holds exactly the last value, measures again after repair', () => {
  const model = warmMachine();
  model.step();
  const last = model.measured.temperature;
  model.write('FaultType', FaultType.FROZEN);
  model.write('Running', false); // the machine cools down, the sensor does not show it
  for (let i = 0; i < 300; i++) {
    model.step();
    assert.equal(model.measured.temperature, last);
  }
  assert.ok(model.temperature < last - 10, 'the actual temperature dropped in the meantime');
  model.write('FaultType', FaultType.NONE);
  model.step();
  assert.ok(Math.abs(model.measured.temperature - model.temperature) < 0.3);
});

test('after a bearing repair the temperature returns gradually', () => {
  const model = warmMachine();
  model.write('FaultType', FaultType.BEARING);
  runFor(model, 30 * 60);
  const hot = model.temperature;
  model.write('FaultType', FaultType.NONE);
  model.step();
  assert.ok(hot - model.temperature < 0.2, 'no jump down');
  runFor(model, 20 * 60);
  assert.ok(model.temperature < hot - 15, 'clearly cooler after 20 min');
});

test('random mode: pauses 3–10 min, fault 2–10 min, severity 50–100 %, development within a minute', () => {
  const model = steadyMachine(1500, { seed: 11, seconds: 60 });
  model.write('FaultMode', FaultMode.RANDOM);
  const events = []; // {start, end, type, severity, reachedFullAt}
  let current = null;
  let lastEnd = 0;
  const pauses = [];
  for (let t = 1; t <= 12 * 3600; t++) {
    model.step();
    const f = model.faults;
    if (f.active && !current) {
      pauses.push(t - lastEnd);
      current = { start: t, type: f.type, severity: f.severity, reachedFullAt: null };
    }
    if (current && f.active && current.reachedFullAt === null && Math.abs(f.level - f.severity) < 1e-9) {
      current.reachedFullAt = t;
    }
    if (!f.active && current) {
      current.end = t;
      events.push(current);
      current = null;
      lastEnd = t;
    }
  }
  assert.ok(events.length >= 20, `number of faults ${events.length}`);
  for (const type of [1, 2, 3, 4]) assert.ok(events.some((e) => e.type === type), `type ${type} appeared`);
  for (const p of pauses) assert.ok(p >= 3 * 60 && p <= 10 * 60 + 1, `pause ${p} s`);
  for (const e of events) {
    const duration = e.end - e.start;
    assert.ok(e.severity >= 50 && e.severity <= 100);
    if (e.type === FaultType.SPIKE) {
      assert.ok(duration >= 2 && duration <= 3, `spike ${duration} s`);
    } else {
      assert.ok(duration >= 2 * 60 && duration <= 10 * 60 + 1, `fault ${duration} s`);
    }
    if (e.type === FaultType.BEARING || e.type === FaultType.CLOG) {
      assert.ok(e.reachedFullAt - e.start <= 60, `development ${e.reachedFullAt - e.start} s`);
    }
  }
});
