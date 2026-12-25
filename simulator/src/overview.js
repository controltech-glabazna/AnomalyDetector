// Příkaz: npm run overview
// Krátký přehled: ustálené hodnoty při několika otáčkách a projev každé poruchy.

import { PumpModel } from './model/pump.js';
import { FaultMode, FaultType, FAULT_NAMES } from './model/faults.js';
import { rms } from '../../shared/signal.js';

const SEED = 1;

/** Průměr měřených hodnot za posledních `seconds` sekund běhu. */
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
    stav: label,
    'otáčky': v.speed.toFixed(0),
    'tlak bar': v.pressure.toFixed(2),
    'proud A': v.current.toFixed(2),
    'teplota °C': v.temperature.toFixed(1),
    'RMS mm/s': v.rms.toFixed(2),
    'špička mm/s': v.peak.toFixed(2),
  };
}

// --- 1) zdravý stroj při různých otáčkách (po 30 min ustálení, průměr z 60 s) ---
const speedRows = [];
for (const setpoint of [0, 300, 750, 1000, 1500, 1800]) {
  const model = new PumpModel({ seed: SEED });
  model.write('SpeedSetpoint', setpoint);
  model.write('Running', setpoint > 0);
  runFor(model, 30 * 60);
  speedRows.push(row(setpoint === 0 ? 'vypnuto' : `${setpoint} ot/min`, average(model, 60)));
}
console.log('\nZdravý stroj, ustálený stav (průměr 60 s po 30 min běhu):');
console.table(speedRows);

// --- 2) poruchy při 1500 ot/min, síla 100 %, zrychlení 10000 ---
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

const faultRows = [row('bez poruchy', average(warmMachine(), 60))];

// špička: nejvyšší naměřená teplota během prvních 5 s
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

// ložisko: rázy hned, teplota až později
{
  const model = warmMachine();
  model.write('FaultType', FaultType.BEARING);
  runFor(model, 3 * 60); // plně rozvinuto za ~121 s
  faultRows.push(row(`${FAULT_NAMES[FaultType.BEARING]} po 3 min`, average(model, 60)));
  runFor(model, 20 * 60);
  faultRows.push(row(`${FAULT_NAMES[FaultType.BEARING]} po 24 min`, average(model, 60)));
}

// ucpané sání
{
  const model = warmMachine();
  model.write('FaultType', FaultType.CLOG);
  runFor(model, 60);
  faultRows.push(row(FAULT_NAMES[FaultType.CLOG], average(model, 60)));
}

// zamrzlý senzor: teplota stojí, i když stroj zastavíme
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
  faultRows.push(row(`${FAULT_NAMES[FaultType.FROZEN]} (stroj vypnut, ${distinct} různá hodnota za 5 min, skutečně ${model.temperature.toFixed(1)} °C)`, v));
}

console.log('\nPoruchy při 1500 ot/min, síla 100 %, zrychlení 10000:');
console.table(faultRows);
