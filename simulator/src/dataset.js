// Accelerated data generation: the same model as the live server, always a 1-second step, just without waiting.

import { PumpModel } from './model/pump.js';
import { FaultMode } from './model/faults.js';
import { rms } from '../../shared/signal.js';

/**
 * Computes the given operating time following the operating program and returns the CSV as a string.
 * @param {{seconds: number, seed: number, faults?: boolean}} options
 *   faults = true turns on the "random" mode and adds the columns fault_type, fault_level
 *   faultSeverity = fixed fault severity in % (otherwise random, 50 to 100 %)
 */
export function generateCsv({ seconds, seed, faults = false, faultSeverity = null }) {
  const model = new PumpModel({ seed });
  model.write('ProgramActive', true);
  if (faults) model.write('FaultMode', FaultMode.RANDOM);
  if (faultSeverity !== null) model.faults.fixedRandomSeverity = faultSeverity;

  const header = ['t', 'speed', 'pressure', 'current', 'temperature', 'rms'];
  if (faults) header.push('fault_type', 'fault_level');
  const lines = [header.join(',')];

  for (let t = 0; t < seconds; t++) {
    model.step();
    const m = model.measured;
    const row = [
      t,
      m.speed.toFixed(1),
      m.pressure.toFixed(3),
      m.current.toFixed(3),
      m.temperature.toFixed(2),
      rms(model.waveform).toFixed(4),
    ];
    if (faults) row.push(model.faults.type, model.faults.level.toFixed(1));
    lines.push(row.join(','));
  }
  return lines.join('\n') + '\n';
}
