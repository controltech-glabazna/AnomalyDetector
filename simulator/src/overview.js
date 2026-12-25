// Command: npm run overview
// A short overview: steady values at several speeds and the effect of each fault.

import { PumpModel } from './model/pump.js';
import { FaultMode, FaultType, FAULT_NAMES } from './model/faults.js';
import { rms } from '../../shared/signal.js';

const SEED = 1;

/** Average of the measured values over the next `seconds` seconds of operation. */
function average(model, seconds) {
  const sum = { speed: 0, pressure: 0, current: 0, temperature: 0, rms: 0, peak: 0 };
  for (let i = 0; i < seconds; i++) {
    model.step();
    for (const key of ['speed', 'pressure', 'current', 'temperature']) sum[key] += model.measured[key];
    sum.rms += rms(model.waveform);
    sum.peak += Math.max(...model.waveform.map(Math.abs));
  }
  for (const key in sum) sum[key] /= seconds;
  return sum;
}

function runFor(model, seconds) {
  for (let i = 0; i < seconds; i++) model.step();
}

function row(label, v) {
  return {
    state: label,
    'speed rpm': v.speed.toFixed(0),
    'pressure bar': v.pressure.toFixed(2),
    'current A': v.current.toFixed(2),
    'temperature °C': v.temperature.toFixed(1),
    'RMS mm/s': v.rms.toFixed(2),
    'peak mm/s': v.peak.toFixed(2),
  };
}

// --- 1) healthy machine at different speeds (after 30 min of settling, 60 s average) ---
const speedRows = [];
for (const setpoint of [0, 300, 750, 1000, 1500, 1800]) {
  const model = new PumpModel({ seed: SEED });
  model.write('SpeedSetpoint', setpoint);
  model.write('Running', setpoint > 0);
  runFor(model, 30 * 60);
  speedRows.push(row(setpoint === 0 ? 'off' : `${setpoint} rpm`, average(model, 60)));
}
console.log('\nHealthy machine, steady state (60 s average after 30 min of running):');
console.table(speedRows);

// --- 2) faults at 1500 rpm, severity 100 %, speedup 10000 ---
function warmMachine() {
  const model = new PumpModel({ seed: SEED });
  model.write('SpeedSetpoint', 1500);
  model.write('Running', true);
  runFor(model, 30 * 60);
  model.write('FaultMode', FaultMode.MANUAL);
  model.write('FaultSeverity', 100);
  model.write('FaultSpeedup', 10000);
  return model;
}

const faultRows = [row('no fault', average(warmMachine(), 60))];

// spike: the highest measured temperature during the first 5 s
{
  const model = warmMachine();
  model.write('FaultType', FaultType.SPIKE);
  const temps = [];
  for (let i = 0; i < 5; i++) {
    model.step();
    temps.push(model.measured.temperature);
  }
  const v = average(model, 10);
  v.temperature = Math.max(...temps);
  const spikeSeconds = temps.filter((t) => t > v.temperature - 5).length;
  faultRows.push(row(`${FAULT_NAMES[FaultType.SPIKE]} (max, ${spikeSeconds} s)`, v));
}

// bearing: impacts right away, temperature only later
{
  const model = warmMachine();
  model.write('FaultType', FaultType.BEARING);
  runFor(model, 3 * 60); // fully developed in ~121 s
  faultRows.push(row(`${FAULT_NAMES[FaultType.BEARING]} after 3 min`, average(model, 60)));
  runFor(model, 20 * 60);
  faultRows.push(row(`${FAULT_NAMES[FaultType.BEARING]} after 24 min`, average(model, 60)));
}

// clogged intake
{
  const model = warmMachine();
  model.write('FaultType', FaultType.CLOG);
  runFor(model, 60);
  faultRows.push(row(FAULT_NAMES[FaultType.CLOG], average(model, 60)));
}

// frozen sensor: the temperature stays still even when we stop the machine
{
  const model = warmMachine();
  model.write('FaultType', FaultType.FROZEN);
  model.write('Running', false);
  const temps = [];
  for (let i = 0; i < 300; i++) {
    model.step();
    temps.push(model.measured.temperature);
  }
  const distinct = new Set(temps).size;
  const v = average(model, 1);
  faultRows.push(row(`${FAULT_NAMES[FaultType.FROZEN]} (machine off, ${distinct} distinct value in 5 min, actual ${model.temperature.toFixed(1)} °C)`, v));
}

console.log('\nFaults at 1500 rpm, severity 100 %, speedup 10000:');
console.table(faultRows);
