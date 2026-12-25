// Program provozu: náhodný, ale podle seedu opakovatelný sled úseků.
// Obsahuje vše, co je pro stroj normální: rozjezdy, držení otáček, pomalé rampy,
// skokové změny, dlouhý běh na 1800 ot/min s ustálenou teplotou,
// zastavení s vychladnutím (studený start) i krátké pauzy (teplý start).

export const PROGRAM_SPEED_MIN = 300;
export const PROGRAM_SPEED_MAX = 1800;

const MINUTE = 60;
// dlouhý běh na nejvyšších otáčkách: 25 až 35 min (teplota má časovou konstantu 5 min)
const HIGH_HOLD_MIN = 25 * MINUTE;
const HIGH_HOLD_MAX = 35 * MINUTE;

export class OperatingProgram {
  /** @param {ReturnType<import('./random.js').createRandom>} rng */
  constructor(rng) {
    this.rng = rng;
    this.segment = null;
    this.runSeconds = 0; // jak dlouho stroj běží od posledního rozjezdu
    this.runLimit = 0; // po jaké době běhu program stroj zastaví
    // dlouhý běh na nejvyšších otáčkách (teplota se ustálí): aspoň v každém druhém běhu
    this.periodsSinceHigh = 1; // první běh ho má vždy
    this.highAt = null; // po kolika sekundách běhu začne; null = v tomto běhu není
  }

  /**
   * Program začne znovu od aktuálního stavu stroje (při zapnutí ProgramActive).
   * Když stroj běží, program plynule naváže: nejdřív chvíli drží současné otáčky
   * a běh počítá od teď, takže stroj hned nezastaví.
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

  /** Naplánuje nový běh: jak dlouho potrvá a jestli v něm bude dlouhý běh na 1800 ot/min. */
  #planRunPeriod() {
    const rng = this.rng;
    this.runSeconds = 0;
    this.runLimit = rng.int(45 * MINUTE, 120 * MINUTE);
    if (this.periodsSinceHigh >= 1 || rng.next() < 0.5) {
      // začne tak, aby skončil před plánovaným zastavením
      this.highAt = rng.int(5 * MINUTE, this.runLimit - HIGH_HOLD_MAX);
      this.periodsSinceHigh = 0;
    } else {
      this.highAt = null;
      this.periodsSinceHigh++;
    }
  }

  /**
   * Spočítá povely na další sekundu.
   * @param {{running: boolean, speedSetpoint: number}} machine aktuální stav stroje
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
      // lineární rampa z výchozích na cílové otáčky
      speedSetpoint = seg.from + ((seg.to - seg.from) * seg.elapsed) / seg.duration;
    }
    return { running: seg.running, speedSetpoint: Math.round(speedSetpoint * 10) / 10 };
  }

  /** Náhodné cílové otáčky, aspoň o 150 ot/min jiné než současné. */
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

    // stroj stojí -> rozjezd
    if (!machine.running) {
      this.#planRunPeriod();
      const target = this.#pickTarget(0);
      return { type: 'start', running: true, from: target, to: target, duration: rng.int(2 * MINUTE, 10 * MINUTE), elapsed: 0 };
    }

    // stroj běží dost dlouho -> zastavení
    if (this.runSeconds >= this.runLimit) {
      // většinou dlouhé zastavení s vychladnutím, občas krátká pauza (teplý start)
      const duration = rng.next() < 0.7 ? rng.int(20 * MINUTE, 40 * MINUTE) : rng.int(2 * MINUTE, 8 * MINUTE);
      return { type: 'stop', running: false, from: current, to: current, duration, elapsed: 0 };
    }

    // dlouhý běh na 1800 ot/min, aby se teplota ustálila i při nejvyšších otáčkách
    if (this.highAt !== null && this.runSeconds >= this.highAt) {
      this.highAt = null;
      return { type: 'high', running: true, from: PROGRAM_SPEED_MAX, to: PROGRAM_SPEED_MAX, duration: rng.int(HIGH_HOLD_MIN, HIGH_HOLD_MAX), elapsed: 0 };
    }

    const target = this.#pickTarget(current);
    if (rng.next() < 0.5) {
      // skoková (rychlá) změna a pak držení otáček
      return { type: 'step', running: true, from: target, to: target, duration: rng.int(3 * MINUTE, 15 * MINUTE), elapsed: 0 };
    }
    // rampa: od rychlé (1 min) po pomalou (10 min)
    return { type: 'ramp', running: true, from: current, to: target, duration: rng.int(1 * MINUTE, 10 * MINUTE), elapsed: 0 };
  }
}
