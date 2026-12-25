// Faults: type, severity, development and the "random" mode.

export const FaultMode = { NONE: 0, MANUAL: 1, RANDOM: 2 };
export const FaultType = { NONE: 0, SPIKE: 1, BEARING: 2, CLOG: 3, FROZEN: 4 };

export const FAULT_NAMES = {
  [FaultType.NONE]: 'none',
  [FaultType.SPIKE]: 'sensor spike',
  [FaultType.BEARING]: 'bearing wear',
  [FaultType.CLOG]: 'clogged intake',
  [FaultType.FROZEN]: 'frozen sensor',
};

const DAY = 86400;
// how long a fault takes to develop fully at speedup 1 (in seconds)
const DEVELOP_SECONDS = {
  [FaultType.BEARING]: 14 * DAY,
  [FaultType.CLOG]: 2 * 3600,
};
// in the "random" mode, bearing wear and clogged intake develop during the first minute
const RANDOM_DEVELOP_SECONDS = 60;

export class FaultController {
  /** @param {ReturnType<import('./random.js').createRandom>} rng */
  constructor(rng) {
    this.rng = rng;
    this.mode = FaultMode.NONE;
    this.type = FaultType.NONE;
    this.severity = 100; // fault severity in %
    this.speedup = 1; // speedup of the fault development
    this.active = false;
    this.progress = 0; // development, 0 to 1
    this.spikeRemaining = 0; // how many seconds of the spike remain
    this.randomTimer = 0; // countdown to the end of the pause / fault in the "random" mode
    this.fixedRandomSeverity = null; // only for the test data generator: fixed severity in the "random" mode (otherwise 50 to 100 %)
  }

  /** How far the fault has developed, in % (development × severity). */
  get level() {
    return this.active ? this.progress * this.severity : 0;
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.#repair();
    if (mode === FaultMode.RANDOM) this.randomTimer = this.#randomPause();
  }

  /** Called only in the "manual" mode (checked by PumpModel.write). */
  setType(type) {
    this.#repair();
    if (type !== FaultType.NONE) this.#start(type);
  }

  /** One second forward: fault development and scheduling in the "random" mode. */
  step() {
    // the spike is over -> it turns itself off
    if (this.active && this.type === FaultType.SPIKE && this.spikeRemaining <= 0) {
      this.#repair();
      if (this.mode === FaultMode.RANDOM) this.randomTimer = this.#randomPause();
    }

    if (this.mode === FaultMode.MANUAL && this.active) {
      const developSeconds = DEVELOP_SECONDS[this.type];
      if (developSeconds) this.progress = Math.min(1, this.progress + this.speedup / developSeconds);
    }

    if (this.mode === FaultMode.RANDOM) {
      this.randomTimer--;
      if (this.active && DEVELOP_SECONDS[this.type]) {
        this.progress = Math.min(1, this.progress + 1 / RANDOM_DEVELOP_SECONDS);
      }
      if (this.randomTimer <= 0) {
        if (this.active) {
          // the fault is over (repair) -> pause
          this.#repair();
          this.randomTimer = this.#randomPause();
        } else {
          // the pause is over -> a new random fault
          // the random severity is always drawn, so that a fixed severity does not change the order and times of faults
          const randomSeverity = Math.round(this.rng.uniform(50, 100));
          this.severity = this.fixedRandomSeverity ?? randomSeverity;
          this.#start(this.rng.int(1, 4));
          this.randomTimer = this.type === FaultType.SPIKE ? Infinity : this.rng.int(2 * 60, 10 * 60);
        }
      }
    }
  }

  /**
   * Effects of the fault for the machine model.
   * Returns the strength of each effect, 0 to 1, and the rise of the measured temperature during a spike.
   */
  effects() {
    const amount = this.level / 100;
    const fx = { bearing: 0, clog: 0, spikeDegrees: 0, frozen: false };
    if (!this.active) return fx;
    if (this.type === FaultType.BEARING) fx.bearing = amount;
    if (this.type === FaultType.CLOG) fx.clog = amount;
    if (this.type === FaultType.FROZEN) fx.frozen = amount > 0;
    if (this.type === FaultType.SPIKE && this.spikeRemaining > 0) {
      fx.spikeDegrees = 30 * amount;
      this.spikeRemaining--; // each measured second of the spike shortens what is left of it
    }
    return fx;
  }

  #start(type) {
    this.type = type;
    this.active = true;
    // the spike and the frozen sensor appear at once, bearing wear and clogged intake develop
    this.progress = DEVELOP_SECONDS[type] ? 0 : 1;
    if (type === FaultType.SPIKE) this.spikeRemaining = this.rng.int(2, 3);
  }

  /** Turning the fault off = a repaired machine. */
  #repair() {
    this.type = FaultType.NONE;
    this.active = false;
    this.progress = 0;
    this.spikeRemaining = 0;
  }

  #randomPause() {
    return this.rng.int(3 * 60, 10 * 60);
  }
}
