// Accelerated data generation: the same model as the live server, always a 1-second step, just without waiting.

import { PumpModel } from './model/pump.js';
import { FaultMode } from './model/faults.js';
import { rms } from '../../shared/signal.js';
import { runTestStart, runTrainingStarts } from './starts.js';

const COLUMNS = ['t', 'speed', 'pressure', 'current', 'temperature', 'rms'];

function csvRow(model, t) {
  const m = model.measured;
  return [
    t,
    m.speed.toFixed(1),
    m.pressure.toFixed(3),
    m.current.toFixed(3),
    m.temperature.toFixed(2),
    rms(model.waveform).toFixed(4),
  ];
}

/**
 * Computes the given operating time following the operating program and returns the CSV as a string.
 * @param {{seconds: number, seed: number, faults?: boolean, faultSeverity?: number|null, startSeconds?: number}} options
 *   faults = true turns on the "random" mode and adds the columns fault_type, fault_level
 *   faultSeverity = fixed fault severity in % (otherwise random, 50 to 100 %)
 *   startSeconds = length of the series of healthy starts added after the program (training data)
 */
export function generateCsv({ seconds, seed, faults = false, faultSeverity = null, startSeconds = 0 }) {
  const model = new PumpModel({ seed });
  model.write('ProgramActive', true);
  if (faults) model.write('FaultMode', FaultMode.RANDOM);
  if (faultSeverity !== null) model.faults.fixedRandomSeverity = faultSeverity;

  const header = [...COLUMNS];
  if (faults) header.push('fault_type', 'fault_level');
  const lines = [header.join(',')];

  let t = 0;
  const step = () => {
    model.step();
    const row = csvRow(model, t++);
    if (faults) row.push(model.faults.type, model.faults.level.toFixed(1));
    lines.push(row.join(','));
  };
  while (t < seconds) step();
  if (startSeconds > 0) runTrainingStarts(model, startSeconds, step);
  return lines.join('\n') + '\n';
}

/** One healthy start for the test (see starts.js) as a CSV. */
export function generateStartCsv(start) {
  const lines = [COLUMNS.join(',')];
  runTestStart(start, (model, t) => lines.push(csvRow(model, t).join(',')));
  return lines.join('\n') + '\n';
}
