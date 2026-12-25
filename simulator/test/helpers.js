// Helper functions for the tests.
import { PumpModel } from '../src/model/pump.js';
import { rms } from '../../shared/signal.js';

export function runFor(model, seconds) {
  for (let i = 0; i < seconds; i++) model.step();
}

/** A machine settled at the given speed. */
export function steadyMachine(speed, { seed = 1, seconds = 30 * 60 } = {}) {
  const model = new PumpModel({ seed });
  model.write('SpeedSetpoint', speed);
  model.write('Running', speed > 0);
  runFor(model, seconds);
  return model;
}

/** Average of the measured values and RMS over `seconds` seconds. */
export function average(model, seconds = 60) {
  const sum = { speed: 0, pressure: 0, current: 0, temperature: 0, rms: 0, peak: 0 };
  for (let i = 0; i < seconds; i++) {
    model.step();
    for (const key of ['speed', 'pressure', 'current', 'temperature']) sum[key] += model.measured[key];
    sum.rms += rms(model.waveform);
    let peak = 0;
    for (const x of model.waveform) peak = Math.max(peak, Math.abs(x));
    sum.peak += peak;
  }
  for (const key in sum) sum[key] /= seconds;
  return sum;
}

export function correlation(a, b) {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    cov += (a[i] - ma) * (b[i] - mb);
    va += (a[i] - ma) ** 2;
    vb += (b[i] - mb) ** 2;
  }
  return cov / Math.sqrt(va * vb);
}
