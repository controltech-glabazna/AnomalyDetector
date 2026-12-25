// Tagy simulátoru, které backend odebírá, a povely, které přijímá z webu.

/** Měřené hodnoty: mění se v každém kroku simulátoru a mají společný čas zdroje. */
export const MEASURED_TAGS = [
  { key: 'speed', nodeId: 'ns=1;s=Pump.Speed' },
  { key: 'pressure', nodeId: 'ns=1;s=Pump.Pressure' },
  { key: 'current', nodeId: 'ns=1;s=Pump.Current' },
  { key: 'temperature', nodeId: 'ns=1;s=Pump.Temperature' },
  { key: 'waveform', nodeId: 'ns=1;s=Pump.VibrationWaveform' },
  { key: 'faultActive', nodeId: 'ns=1;s=Simulation.FaultActive' },
  { key: 'faultLevel', nodeId: 'ns=1;s=Simulation.FaultLevel' },
];

/**
 * Stav ovládání (zapisovatelné tagy). Do záznamu se přidá poslední známá hodnota.
 * kind: boolean | int | number, min/max: povolený rozsah.
 */
export const STATE_TAGS = [
  { key: 'running', nodeId: 'ns=1;s=Pump.Running', kind: 'boolean' },
  { key: 'speedSetpoint', nodeId: 'ns=1;s=Pump.SpeedSetpoint', kind: 'number', min: 0, max: 1800 },
  { key: 'programActive', nodeId: 'ns=1;s=Simulation.ProgramActive', kind: 'boolean' },
  { key: 'faultMode', nodeId: 'ns=1;s=Simulation.FaultMode', kind: 'int', min: 0, max: 2 },
  { key: 'faultType', nodeId: 'ns=1;s=Simulation.FaultType', kind: 'int', min: 0, max: 4 },
  { key: 'faultSeverity', nodeId: 'ns=1;s=Simulation.FaultSeverity', kind: 'number', min: 0, max: 100 },
  { key: 'faultSpeedup', nodeId: 'ns=1;s=Simulation.FaultSpeedup', kind: 'number', min: 1, max: 10000 },
];

export const FAULT_MODE_MANUAL = 1;
