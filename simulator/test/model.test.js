// Tests of the machine model without faults.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PumpModel } from '../src/model/pump.js';
import { runFor, steadyMachine, average, correlation } from './helpers.js';

test('values grow with speed', () => {
  const results = [600, 1200, 1800].map((speed) => average(steadyMachine(speed)));
  for (const key of ['speed', 'pressure', 'current', 'temperature', 'rms']) {
    assert.ok(results[0][key] < results[1][key], `${key}: 600 < 1200`);
    assert.ok(results[1][key] < results[2][key], `${key}: 1200 < 1800`);
  }
});

test('values at nominal speed match the specification', () => {
  const v = average(steadyMachine(1500));
  assert.ok(Math.abs(v.speed - 1500) < 5, `speed ${v.speed}`);
  assert.ok(Math.abs(v.pressure - 4) < 0.2, `pressure ${v.pressure}`);
  assert.ok(Math.abs(v.current - 14) < 0.5, `current ${v.current}`);
  assert.ok(Math.abs(v.temperature - 60) < 2, `temperature ${v.temperature}`);
  assert.ok(Math.abs(v.rms - 1.5) < 0.15, `RMS ${v.rms}`);
});

test('machine off: zero speed and current, ambient temperature', () => {
  const v = average(steadyMachine(0));
  assert.equal(v.speed, 0);
  assert.equal(v.current, 0);
  assert.ok(Math.abs(v.temperature - 22) < 0.5);
  assert.ok(v.rms < 0.1);
});

test('speed approaches the setpoint smoothly within seconds', () => {
  const model = new PumpModel({ seed: 2 });
  model.write('SpeedSetpoint', 1500);
  model.write('Running', true);
  model.step();
  assert.ok(model.speed > 100 && model.speed < 1000, `after 1 s ${model.speed}`);
  runFor(model, 14);
  assert.ok(Math.abs(model.speed - 1500) < 15, `after 15 s ${model.speed}`);
});

test('temperature lags (time constant about 5 minutes)', () => {
  const model = new PumpModel({ seed: 3 });
  model.write('SpeedSetpoint', 1500);
  model.write('Running', true);
  const rise = 60 - 22;
  runFor(model, 30);
  assert.ok(model.temperature - 22 < 0.15 * rise, `after 30 s ${model.temperature}`);
  runFor(model, 270);
  const fraction = (model.temperature - 22) / rise;
  assert.ok(fraction > 0.55 && fraction < 0.7, `after 5 min ${(fraction * 100).toFixed(0)} % of the change`);
});

test('load varies by about 1 % and shows in pressure and current at the same time', () => {
  const model = steadyMachine(1500, { seed: 4 });
  const pressure = [];
  const current = [];
  for (let i = 0; i < 2 * 3600; i++) {
    model.step();
    pressure.push(model.measured.pressure);
    current.push(model.measured.current);
  }
  const mean = pressure.reduce((s, x) => s + x, 0) / pressure.length;
  const std = Math.sqrt(pressure.reduce((s, x) => s + (x - mean) ** 2, 0) / pressure.length);
  assert.ok(std / mean > 0.003 && std / mean < 0.03, `pressure variation ${((std / mean) * 100).toFixed(2)} %`);
  assert.ok(correlation(pressure, current) > 0.5, 'pressure and current vary together');
});

test('measured values have noise', () => {
  const model = steadyMachine(1500, { seed: 5 });
  const temps = new Set();
  for (let i = 0; i < 10; i++) {
    model.step();
    temps.add(model.measured.temperature);
  }
  assert.equal(temps.size, 10);
});

test('a write out of range is rejected', () => {
  const model = new PumpModel();
  assert.equal(model.write('SpeedSetpoint', 1801), 'out_of_range');
  assert.equal(model.write('SpeedSetpoint', -1), 'out_of_range');
  assert.equal(model.write('SpeedSetpoint', NaN), 'type_mismatch');
  assert.equal(model.write('FaultMode', 3), 'out_of_range');
  assert.equal(model.write('FaultMode', 1.5), 'type_mismatch');
  assert.equal(model.write('FaultSeverity', 100.1), 'out_of_range');
  assert.equal(model.write('FaultSpeedup', 0.5), 'out_of_range');
  assert.equal(model.write('FaultSpeedup', 10001), 'out_of_range');
  assert.equal(model.write('Running', 1), 'type_mismatch');
  assert.equal(model.write('Speed', 100), 'unknown_tag');
  assert.equal(model.write('SpeedSetpoint', 1800), null);
  assert.equal(model.write('FaultSpeedup', 10000), null);
});

test('a manual change of speed or Running turns the program off', () => {
  const model = new PumpModel();
  model.write('ProgramActive', true);
  model.write('SpeedSetpoint', 1000);
  assert.equal(model.programActive, false);
  model.write('ProgramActive', true);
  model.write('Running', false);
  assert.equal(model.programActive, false);
});
