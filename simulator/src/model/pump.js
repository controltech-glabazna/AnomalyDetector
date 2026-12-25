// Model čerpadla s elektromotorem. Nezávisí na OPC UA:
// step() vždy posune stroj o 1 sekundu, živý server ho volá jednou za sekundu,
// generátor CSV co nejrychleji za sebou.

import { createRandom, deriveSeed } from './random.js';
import { OperatingProgram } from './program.js';
import { FaultController, FaultMode, FaultType } from './faults.js';
import { VibrationGenerator, WAVEFORM_LENGTH } from './vibration.js';
import { NOMINAL_SPEED, MAX_SETPOINT, AMBIENT_TEMPERATURE } from './constants.js';

const SPEED_TAU = 2; // časová konstanta otáček, s
const THERMAL_TAU = 300; // časová konstanta teploty, s (asi 5 minut)

const NOMINAL_PRESSURE = 4; // bar při jmenovitých otáčkách
const IDLE_CURRENT = 4; // A, proud zapnutého motoru bez zátěže
const LOAD_CURRENT = 10; // A navíc při jmenovitých otáčkách (celkem 14 A)
const NOMINAL_CURRENT = IDLE_CURRENT + LOAD_CURRENT;
const NOMINAL_TEMPERATURE_RISE = 38; // °C nad okolím při jmenovitém proudu (22 + 38 = 60 °C)

// pomalé kolísání zátěže kolem 1,0 se směrodatnou odchylkou asi 1 %
const LOAD_REVERSION = 1 / 600; // za jak dlouho se zátěž vrací ke střední hodnotě (~10 min)
const LOAD_STEP = 0.01 * Math.sqrt(2 * LOAD_REVERSION);

// projevy poruch při plné síle
const CLOG_PRESSURE_DROP = 0.5; // tlak −50 %
const CLOG_LOAD_DROP = 0.3; // zátěžová složka proudu −30 %
const BEARING_TEMPERATURE_RISE = 25; // °C
const BEARING_CURRENT_RISE = 1; // A

// šum měření (směrodatná odchylka)
const NOISE = { speed: 0.5, pressure: 0.01, current: 0.05, temperature: 0.05 };

/** Výsledek kontroly zápisu: null = v pořádku, jinak kód chyby. */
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
    // každá část má vlastní náhodu, aby se navzájem neovlivňovaly
    this.noiseRng = createRandom(deriveSeed(seed, 'noise'));
    this.loadRng = createRandom(deriveSeed(seed, 'load'));
    this.program = new OperatingProgram(createRandom(deriveSeed(seed, 'program')));
    this.faults = new FaultController(createRandom(deriveSeed(seed, 'faults')));
    this.vibration = new VibrationGenerator(createRandom(deriveSeed(seed, 'vibration')));

    this.time = 0; // počet uplynulých sekund

    // ovládání
    this.running = false;
    this.speedSetpoint = NOMINAL_SPEED;
    this.programActive = false;

    // skutečný stav stroje
    this.speed = 0;
    this.load = 1;
    this.temperature = AMBIENT_TEMPERATURE; // skutečná teplota (bez šumu a poruch senzoru)

    // naměřené hodnoty (to, co vidí OPC UA klient)
    this.measured = { speed: 0, pressure: 0, current: 0, temperature: AMBIENT_TEMPERATURE };
    this.frozenTemperature = null;
    this.waveform = new Float32Array(WAVEFORM_LENGTH);
  }

  /** Posune stroj o 1 sekundu. */
  step() {
    this.time++;

    // 1) program provozu nastaví povely
    if (this.programActive) {
      const command = this.program.next({ running: this.running, speedSetpoint: this.speedSetpoint });
      this.running = command.running;
      this.speedSetpoint = command.speedSetpoint;
    }

    // 2) rozvoj poruchy
    this.faults.step();
    const fx = this.faults.effects();

    // 3) fyzika stroje
    const target = this.running ? this.speedSetpoint : 0;
    this.speed += (target - this.speed) * (1 - Math.exp(-1 / SPEED_TAU));
    if (target === 0 && this.speed < 0.5) this.speed = 0;

    this.load += (1 - this.load) * LOAD_REVERSION + LOAD_STEP * this.loadRng.normal();

    const ratio = this.speed / NOMINAL_SPEED;
    const bearingLate = fx.bearing * fx.bearing; // teplota a proud přicházejí až s pokročilým opotřebením

    // tlak roste s druhou mocninou otáček
    const pressure = NOMINAL_PRESSURE * ratio * ratio * this.load * (1 - CLOG_PRESSURE_DROP * fx.clog);
    // proud: magnetizace + zátěž (moment čerpadla roste s druhou mocninou otáček)
    const motorCurrent = this.running
      ? IDLE_CURRENT + LOAD_CURRENT * ratio * ratio * this.load * (1 - CLOG_LOAD_DROP * fx.clog)
      : 0;
    // ložisko: proud navíc na překonání tření
    const current = this.running ? motorCurrent + BEARING_CURRENT_RISE * bearingLate : 0;
    // teplota se zpožděním míří k ustálené hodnotě danou ztrátami v motoru (~ proud²)
    // a teplem z tření ložiska (to už v sobě zahrnuje i jeho proud navíc)
    const steadyTemperature =
      AMBIENT_TEMPERATURE + NOMINAL_TEMPERATURE_RISE * (motorCurrent / NOMINAL_CURRENT) ** 2 + BEARING_TEMPERATURE_RISE * bearingLate;
    this.temperature += (steadyTemperature - this.temperature) * (1 - Math.exp(-1 / THERMAL_TAU));

    // 4) měření se šumem a poruchami senzoru
    const n = this.noiseRng;
    const previousTemperature = this.measured.temperature;
    let measuredTemperature = this.temperature + NOISE.temperature * n.normal() + fx.spikeDegrees;
    if (fx.frozen) {
      // zamrzlý senzor drží přesně poslední naměřenou hodnotu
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

    // 5) kmitání
    this.waveform = this.vibration.generate({ speed: this.speed, bearing: fx.bearing, clog: fx.clog });
  }

  /** Všechny tagy, jak je ukazuje OPC UA server. */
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
   * Zápis tagu (stejná pravidla platí pro OPC UA).
   * @param {string} name název tagu, např. 'SpeedSetpoint'
   * @param {boolean|number} value
   * @returns {string|null} null = zapsáno, jinak kód z WriteError
   */
  write(name, value) {
    switch (name) {
      case 'Running':
        if (typeof value !== 'boolean') return WriteError.TYPE_MISMATCH;
        this.running = value;
        this.programActive = false; // ruční změna vypne program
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
