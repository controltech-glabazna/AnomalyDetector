// Model of a pump with an electric motor. It does not depend on OPC UA:
// step() always moves the machine by 1 second; the live server calls it once per second,
// the CSV generator as fast as possible in a row.

import { createRandom, deriveSeed } from './random.js';
import { OperatingProgram } from './program.js';
import { FaultController, FaultMode, FaultType } from './faults.js';
import { VibrationGenerator, WAVEFORM_LENGTH } from './vibration.js';
import { NOMINAL_SPEED, MAX_SETPOINT, AMBIENT_TEMPERATURE } from './constants.js';

const SPEED_TAU = 2; // speed time constant, s
const THERMAL_TAU = 300; // temperature time constant, s (about 5 minutes)

const NOMINAL_PRESSURE = 4; // bar at nominal speed
const IDLE_CURRENT = 4; // A, current of the motor when on but without load
const LOAD_CURRENT = 10; // extra A at nominal speed (14 A in total)
const NOMINAL_CURRENT = IDLE_CURRENT + LOAD_CURRENT;
const NOMINAL_TEMPERATURE_RISE = 38; // °C above ambient at nominal current (22 + 38 = 60 °C)

// slow load variation around 1.0 with a standard deviation of about 1 %
const LOAD_REVERSION = 1 / 600; // how fast the load returns to its mean value (~10 min)
const LOAD_STEP = 0.01 * Math.sqrt(2 * LOAD_REVERSION);

// fault effects at full severity
const CLOG_PRESSURE_DROP = 0.5; // pressure −50 %
const CLOG_LOAD_DROP = 0.3; // load component of the current −30 %
const BEARING_TEMPERATURE_RISE = 25; // °C
const BEARING_CURRENT_RISE = 1; // A

// measurement noise (standard deviation)
const NOISE = { speed: 0.5, pressure: 0.01, current: 0.05, temperature: 0.05 };

/** Result of the write check: null = OK, otherwise an error code. */
export const WriteError = {
  OUT_OF_RANGE: 'out_of_range',
  TYPE_MISMATCH: 'type_mismatch',
  INVALID_STATE: 'invalid_state',
  UNKNOWN_TAG: 'unknown_tag',
};

export class PumpModel {
  /** @param {{seed?: number}} [options] */
  constructor({ seed = 1 } = {}) {
    this.seed = seed;
    // each part has its own randomness, so that they do not affect one another
    this.noiseRng = createRandom(deriveSeed(seed, 'noise'));
    this.loadRng = createRandom(deriveSeed(seed, 'load'));
    this.program = new OperatingProgram(createRandom(deriveSeed(seed, 'program')));
    this.faults = new FaultController(createRandom(deriveSeed(seed, 'faults')));
    this.vibration = new VibrationGenerator(createRandom(deriveSeed(seed, 'vibration')));

    this.time = 0; // number of elapsed seconds

    // controls
    this.running = false;
    this.speedSetpoint = NOMINAL_SPEED;
    this.programActive = false;

    // actual state of the machine
    this.speed = 0;
    this.load = 1;
    this.temperature = AMBIENT_TEMPERATURE; // actual temperature (without noise and sensor faults)

    // measured values (what an OPC UA client sees)
    this.measured = { speed: 0, pressure: 0, current: 0, temperature: AMBIENT_TEMPERATURE };
    this.frozenTemperature = null;
    this.waveform = new Float32Array(WAVEFORM_LENGTH);
  }

  /** Moves the machine by 1 second. */
  step() {
    this.time++;

    // 1) the operating program sets the commands
    if (this.programActive) {
      const command = this.program.next({ running: this.running, speedSetpoint: this.speedSetpoint });
      this.running = command.running;
      this.speedSetpoint = command.speedSetpoint;
    }

    // 2) fault development
    this.faults.step();
    const fx = this.faults.effects();

    // 3) physics of the machine
    const target = this.running ? this.speedSetpoint : 0;
    this.speed += (target - this.speed) * (1 - Math.exp(-1 / SPEED_TAU));
    if (target === 0 && this.speed < 0.5) this.speed = 0;

    this.load += (1 - this.load) * LOAD_REVERSION + LOAD_STEP * this.loadRng.normal();

    const ratio = this.speed / NOMINAL_SPEED;
    const bearingLate = fx.bearing * fx.bearing; // temperature and current react only once the wear is advanced

    // pressure grows with the square of the speed
    const pressure = NOMINAL_PRESSURE * ratio * ratio * this.load * (1 - CLOG_PRESSURE_DROP * fx.clog);
    // current: magnetisation + load (the pump torque grows with the square of the speed)
    const motorCurrent = this.running
      ? IDLE_CURRENT + LOAD_CURRENT * ratio * ratio * this.load * (1 - CLOG_LOAD_DROP * fx.clog)
      : 0;
    // bearing: extra current to overcome friction
    const current = this.running ? motorCurrent + BEARING_CURRENT_RISE * bearingLate : 0;
    // the temperature moves with a delay towards a steady value given by the motor losses (~ current²)
    // and by the heat from bearing friction (which already includes its extra current)
    const steadyTemperature =
      AMBIENT_TEMPERATURE + NOMINAL_TEMPERATURE_RISE * (motorCurrent / NOMINAL_CURRENT) ** 2 + BEARING_TEMPERATURE_RISE * bearingLate;
    this.temperature += (steadyTemperature - this.temperature) * (1 - Math.exp(-1 / THERMAL_TAU));

    // 4) measurement with noise and sensor faults
    const n = this.noiseRng;
    const previousTemperature = this.measured.temperature;
    let measuredTemperature = this.temperature + NOISE.temperature * n.normal() + fx.spikeDegrees;
    if (fx.frozen) {
      // a frozen sensor holds exactly the last measured value
      if (this.frozenTemperature === null) this.frozenTemperature = previousTemperature;
      measuredTemperature = this.frozenTemperature;
    } else {
      this.frozenTemperature = null;
    }

    this.measured = {
      speed: this.speed > 0 ? Math.max(0, this.speed + NOISE.speed * n.normal()) : 0,
      pressure: Math.max(0, pressure + NOISE.pressure * n.normal()),
      current: this.running ? current + NOISE.current * n.normal() : 0,
      temperature: measuredTemperature,
    };

    // 5) vibration
    this.waveform = this.vibration.generate({ speed: this.speed, bearing: fx.bearing, clog: fx.clog });
  }

  /** All tags as the OPC UA server shows them. */
  read() {
    return {
      Pump: {
        Running: this.running,
        SpeedSetpoint: this.speedSetpoint,
        Speed: this.measured.speed,
        Pressure: this.measured.pressure,
        Current: this.measured.current,
        Temperature: this.measured.temperature,
        VibrationWaveform: this.waveform,
      },
      Simulation: {
        ProgramActive: this.programActive,
        FaultMode: this.faults.mode,
        FaultType: this.faults.type,
        FaultSeverity: this.faults.severity,
        FaultSpeedup: this.faults.speedup,
        FaultActive: this.faults.active,
        FaultLevel: this.faults.level,
      },
    };
  }

  /**
   * Tag write (the same rules apply to OPC UA).
   * @param {string} name tag name, e.g. 'SpeedSetpoint'
   * @param {boolean|number} value
   * @returns {string|null} null = written, otherwise a code from WriteError
   */
  write(name, value) {
    switch (name) {
      case 'Running':
        if (typeof value !== 'boolean') return WriteError.TYPE_MISMATCH;
        this.running = value;
        this.programActive = false; // a manual change turns the program off
        return null;

      case 'SpeedSetpoint':
        if (!isNumber(value)) return WriteError.TYPE_MISMATCH;
        if (value < 0 || value > MAX_SETPOINT) return WriteError.OUT_OF_RANGE;
        this.speedSetpoint = value;
        this.programActive = false;
        return null;

      case 'ProgramActive':
        if (typeof value !== 'boolean') return WriteError.TYPE_MISMATCH;
        if (value && !this.programActive) this.program.reset({ running: this.running, speedSetpoint: this.speedSetpoint });
        this.programActive = value;
        return null;

      case 'FaultMode':
        if (!Number.isInteger(value)) return WriteError.TYPE_MISMATCH;
        if (value < FaultMode.NONE || value > FaultMode.RANDOM) return WriteError.OUT_OF_RANGE;
        this.faults.setMode(value);
        return null;

      case 'FaultType':
        if (!Number.isInteger(value)) return WriteError.TYPE_MISMATCH;
        if (value < FaultType.NONE || value > FaultType.FROZEN) return WriteError.OUT_OF_RANGE;
        if (this.faults.mode !== FaultMode.MANUAL) return WriteError.INVALID_STATE;
        this.faults.setType(value);
        return null;

      case 'FaultSeverity':
        if (!isNumber(value)) return WriteError.TYPE_MISMATCH;
        if (value < 0 || value > 100) return WriteError.OUT_OF_RANGE;
        this.faults.severity = value;
        return null;

      case 'FaultSpeedup':
        if (!isNumber(value)) return WriteError.TYPE_MISMATCH;
        if (value < 1 || value > 10000) return WriteError.OUT_OF_RANGE;
        this.faults.speedup = value;
        return null;

      default:
        return WriteError.UNKNOWN_TAG;
    }
  }
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
