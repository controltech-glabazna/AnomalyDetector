// Operating program: a sequence of segments that is random but repeatable by seed.
// It contains everything that is normal for the machine: run-ups, holding a speed, slow ramps,
// step changes, a long run at 1800 rpm with settled temperature,
// stops with a full cool-down (cold start) and short pauses (warm start).

export const PROGRAM_SPEED_MIN = 300;
export const PROGRAM_SPEED_MAX = 1800;

const MINUTE = 60;
// long run at the highest speed: 25 to 35 min (the temperature has a time constant of 5 min)
const HIGH_HOLD_MIN = 25 * MINUTE;
const HIGH_HOLD_MAX = 35 * MINUTE;

export class OperatingProgram {
  /** @param {ReturnType<import('./random.js').createRandom>} rng */
  constructor(rng) {
    this.rng = rng;
    this.segment = null;
    this.runSeconds = 0; // how long the machine has been running since the last run-up
    this.runLimit = 0; // the running time after which the program stops the machine
    // long run at the highest speed (the temperature settles): at least in every second run
    this.periodsSinceHigh = 1; // the first run always has it
    this.highAt = null; // how many seconds into the run it starts; null = not in this run
  }

  /**
   * The program starts again from the current state of the machine (when ProgramActive is turned on).
   * If the machine is running, the program takes over smoothly: it first holds the current speed for a while
   * and counts the run from now, so the machine does not stop right away.
   * @param {{running: boolean, speedSetpoint: number}} machine
   */
  reset(machine) {
    this.segment = null;
    if (machine.running) {
      this.#planRunPeriod();
      const current = machine.speedSetpoint;
      this.segment = { type: 'hold', running: true, from: current, to: current, duration: this.rng.int(1 * MINUTE, 5 * MINUTE), elapsed: 0 };
    }
  }

  /** Plans a new run: how long it will last and whether it will include a long run at 1800 rpm. */
  #planRunPeriod() {
    const rng = this.rng;
    this.runSeconds = 0;
    this.runLimit = rng.int(45 * MINUTE, 120 * MINUTE);
    if (this.periodsSinceHigh >= 1 || rng.next() < 0.5) {
      // starts early enough to finish before the planned stop
      this.highAt = rng.int(5 * MINUTE, this.runLimit - HIGH_HOLD_MAX);
      this.periodsSinceHigh = 0;
    } else {
      this.highAt = null;
      this.periodsSinceHigh++;
    }
  }

  /**
   * Computes the commands for the next second.
   * @param {{running: boolean, speedSetpoint: number}} machine current state of the machine
   * @returns {{running: boolean, speedSetpoint: number}}
   */
  next(machine) {
    if (!this.segment || this.segment.elapsed >= this.segment.duration) {
      this.segment = this.#nextSegment(machine);
    }
    const seg = this.segment;
    seg.elapsed++;
    if (seg.running) this.runSeconds++;

    let speedSetpoint = seg.to;
    if (seg.type === 'ramp') {
      // linear ramp from the initial to the target speed
      speedSetpoint = seg.from + ((seg.to - seg.from) * seg.elapsed) / seg.duration;
    }
    return { running: seg.running, speedSetpoint: Math.round(speedSetpoint * 10) / 10 };
  }

  /** Random target speed, at least 150 rpm away from the current one. */
  #pickTarget(current) {
    let target;
    do {
      target = Math.round(this.rng.uniform(PROGRAM_SPEED_MIN, PROGRAM_SPEED_MAX));
    } while (Math.abs(target - current) < 150);
    return target;
  }

  #nextSegment(machine) {
    const rng = this.rng;
    const current = machine.speedSetpoint;

    // the machine is stopped -> run-up
    if (!machine.running) {
      this.#planRunPeriod();
      const target = this.#pickTarget(0);
      return { type: 'start', running: true, from: target, to: target, duration: rng.int(2 * MINUTE, 10 * MINUTE), elapsed: 0 };
    }

    // the machine has been running long enough -> stop
    if (this.runSeconds >= this.runLimit) {
      // mostly a long stop with a cool-down, sometimes a short pause (warm start)
      const duration = rng.next() < 0.7 ? rng.int(20 * MINUTE, 40 * MINUTE) : rng.int(2 * MINUTE, 8 * MINUTE);
      return { type: 'stop', running: false, from: current, to: current, duration, elapsed: 0 };
    }

    // long run at 1800 rpm, so that the temperature settles even at the highest speed
    if (this.highAt !== null && this.runSeconds >= this.highAt) {
      this.highAt = null;
      return { type: 'high', running: true, from: PROGRAM_SPEED_MAX, to: PROGRAM_SPEED_MAX, duration: rng.int(HIGH_HOLD_MIN, HIGH_HOLD_MAX), elapsed: 0 };
    }

    const target = this.#pickTarget(current);
    if (rng.next() < 0.5) {
      // step (fast) change, then holding the speed
      return { type: 'step', running: true, from: target, to: target, duration: rng.int(3 * MINUTE, 15 * MINUTE), elapsed: 0 };
    }
    // ramp: from fast (1 min) to slow (10 min)
    return { type: 'ramp', running: true, from: current, to: target, duration: rng.int(1 * MINUTE, 10 * MINUTE), elapsed: 0 };
  }
}
