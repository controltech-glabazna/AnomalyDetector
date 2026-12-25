// Poruchy: typ, síla, rozvoj a režim „náhodně“.

export const FaultMode = { NONE: 0, MANUAL: 1, RANDOM: 2 };
export const FaultType = { NONE: 0, SPIKE: 1, BEARING: 2, CLOG: 3, FROZEN: 4 };

export const FAULT_NAMES = {
  [FaultType.NONE]: 'žádná',
  [FaultType.SPIKE]: 'špička',
  [FaultType.BEARING]: 'ložisko',
  [FaultType.CLOG]: 'ucpané sání',
  [FaultType.FROZEN]: 'zamrzlý senzor',
};

const DAY = 86400;
// za jak dlouho se porucha plně rozvine při zrychlení 1 (v sekundách)
const DEVELOP_SECONDS = {
  [FaultType.BEARING]: 14 * DAY,
  [FaultType.CLOG]: 2 * 3600,
};
// v režimu „náhodně“ se ložisko a sání rozvinou během první minuty
const RANDOM_DEVELOP_SECONDS = 60;

export class FaultController {
  /** @param {ReturnType<import('./random.js').createRandom>} rng */
  constructor(rng) {
    this.rng = rng;
    this.mode = FaultMode.NONE;
    this.type = FaultType.NONE;
    this.severity = 100; // síla poruchy v %
    this.speedup = 1; // zrychlení rozvoje poruchy
    this.active = false;
    this.progress = 0; // rozvoj 0 až 1
    this.spikeRemaining = 0; // kolik sekund ještě trvá špička
    this.randomTimer = 0; // odpočet do konce přestávky / poruchy v režimu „náhodně“
    this.fixedRandomSeverity = null; // jen generátor pro test: pevná síla v režimu „náhodně“ (jinak 50 až 100 %)
  }

  /** Jak moc je porucha rozvinutá, v % (rozvoj × síla). */
  get level() {
    return this.active ? this.progress * this.severity : 0;
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.#repair();
    if (mode === FaultMode.RANDOM) this.randomTimer = this.#randomPause();
  }

  /** Volá se jen v režimu „ručně“ (kontroluje PumpModel.write). */
  setType(type) {
    this.#repair();
    if (type !== FaultType.NONE) this.#start(type);
  }

  /** Posun o jednu sekundu: rozvoj poruchy a plánování v režimu „náhodně“. */
  step() {
    // špička skončila -> sama se vypne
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
          // porucha skončila (oprava) -> přestávka
          this.#repair();
          this.randomTimer = this.#randomPause();
        } else {
          // přestávka skončila -> nová náhodná porucha
          // náhodná síla se vylosuje vždy, aby pevná síla nezměnila pořadí a časy poruch
          const randomSeverity = Math.round(this.rng.uniform(50, 100));
          this.severity = this.fixedRandomSeverity ?? randomSeverity;
          this.#start(this.rng.int(1, 4));
          this.randomTimer = this.type === FaultType.SPIKE ? Infinity : this.rng.int(2 * 60, 10 * 60);
        }
      }
    }
  }

  /**
   * Projevy poruchy pro model stroje.
   * Vrací sílu jednotlivých projevů 0 až 1 a zvýšení měřené teploty u špičky.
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
      this.spikeRemaining--; // každá sekunda měření špičky ubere z její délky
    }
    return fx;
  }

  #start(type) {
    this.type = type;
    this.active = true;
    // špička a zamrzlý senzor jsou tu hned, ložisko a sání se rozvíjejí
    this.progress = DEVELOP_SECONDS[type] ? 0 : 1;
    if (type === FaultType.SPIKE) this.spikeRemaining = this.rng.int(2, 3);
  }

  /** Vypnutí poruchy = opravený stroj. */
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
