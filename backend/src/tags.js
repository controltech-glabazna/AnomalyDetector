// Simulator tags the backend subscribes to, and the commands it accepts from the web.

/** Measured values: they change in every simulator step and share a source time. */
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
 * State of the controls (writable tags). The last known value is added to the record.
 * kind: boolean | int | number, min/max: allowed range.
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
