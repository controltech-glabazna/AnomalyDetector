// Zrychlené generování dat: stejný model jako živý server, vždy krok 1 sekunda, jen bez čekání.

import { PumpModel } from './model/pump.js';
import { FaultMode } from './model/faults.js';
import { rms } from '../../shared/signal.js';

/**
 * Spočítá zadanou dobu provozu podle programu a vrátí CSV jako string.
 * @param {{seconds: number, seed: number, faults?: boolean}} options
 *   faults = true zapne režim „náhodně“ a přidá sloupce fault_type, fault_level
 *   faultSeverity = pevná síla poruch v % (jinak náhodně 50 až 100 %)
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
