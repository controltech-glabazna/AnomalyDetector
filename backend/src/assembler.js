// Skládání záznamů: hodnoty z OPC UA chodí po jednotlivých tagech a v libovolném pořadí.
// Simulátor dá všem měřeným hodnotám z jednoho kroku stejný čas zdroje (source timestamp),
// podle něj je tady seskupíme do jednoho záznamu za sekundu.
// - žádná sekunda se neztratí: záznam se vydá, jakmile má všechny měřené hodnoty
// - žádná se nezdvojí: čas, který už byl vydán (nebo je starší), se zahodí
// - záznamy jdou vždy ve vzestupném pořadí času

import { rms, crestFactor } from './metrics.js';

export class RecordAssembler {
  /**
   * @param {object} options
   * @param {string[]} options.measuredKeys klíče měřených hodnot (včetně 'waveform')
   * @param {(record: object, waveform: Float32Array) => void} options.onRecord
   * @param {number} [options.graceMs] jak dlouho čekat na chybějící hodnotu, než se záznam doplní
   * @param {() => number} [options.now] hodiny (kvůli testům)
   */
  constructor({ measuredKeys, onRecord, graceMs = 2000, now = () => Date.now() }) {
    this.measuredKeys = measuredKeys;
    this.onRecord = onRecord;
    this.graceMs = graceMs;
    this.now = now;
    this.pending = new Map(); // čas zdroje (ms) -> { values, firstSeen }
    this.lastEmitted = -Infinity; // čas posledního vydaného záznamu
    this.lastKnown = {}; // poslední vydané měřené hodnoty
    this.state = {}; // poslední stav ovládání (running, speedSetpoint, ...)
    this.dropped = 0; // kolik neúplných skupin bez kmitání bylo zahozeno
  }

  /** Stav ovládání: poslední hodnota se přidá do dalšího záznamu. */
  setState(key, value) {
    this.state[key] = value;
  }

  /** Měřená hodnota s časem zdroje v ms. */
  addMeasured(key, value, sourceTime) {
    if (sourceTime <= this.lastEmitted) return; // už vydáno nebo opožděné -> zahodit
    let group = this.pending.get(sourceTime);
    if (!group) {
      group = { values: {}, firstSeen: this.now() };
      this.pending.set(sourceTime, group);
    }
    group.values[key] = value;
    this.flush();
  }

  /**
   * Vydá hotové záznamy v pořadí. Volá se po každé hodnotě a pravidelně z časovače,
   * aby se neúplná skupina po uplynutí graceMs doplnila poslední známou hodnotou.
   * (OPC UA nepošle hodnotu, kterou server mezi vzorky nezachytil; kmitání ale musí být.)
   */
  flush() {
    const times = [...this.pending.keys()].sort((a, b) => a - b);
    for (const time of times) {
      const group = this.pending.get(time);
      const complete = this.measuredKeys.every((key) => key in group.values);
      if (!complete) {
        const waited = this.now() - group.firstSeen >= this.graceMs;
        if (!waited) break; // čekáme na zbytek; novější záznamy nesmí předběhnout
        if (!('waveform' in group.values)) {
          this.pending.delete(time);
          this.dropped++;
          continue;
        }
      }
      this.pending.delete(time);
      this.#emit(time, group.values);
    }
  }

  /** Zapomene rozpracované skupiny (při novém připojení). Čas posledního záznamu zůstává. */
  clearPending() {
    this.pending.clear();
  }

  #emit(time, values) {
    const merged = { ...this.lastKnown, ...values };
    const { waveform, ...measured } = merged;
    // filled = některá hodnota chyběla a doplnila se poslední známá.
    // Takový záznam se zobrazí, ale do okna pro síť nesmí (vypadal by jako zamrzlý snímač).
    const filled = this.measuredKeys.some((key) => !(key in values));
    this.lastKnown = merged;
    this.lastEmitted = time;
    const record = {
      t: time,
      ...measured,
      rms: rms(waveform),
      crest: crestFactor(waveform),
      filled,
      ...this.state,
    };
    this.onRecord(record, waveform);
  }
}
