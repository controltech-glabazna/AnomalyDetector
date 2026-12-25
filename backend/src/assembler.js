// Assembling records: values from OPC UA arrive tag by tag and in any order.
// The simulator gives all measured values from one step the same source timestamp,
// which is used here to group them into one record per second.
// - no second is lost: a record is emitted as soon as it has all measured values
// - none is duplicated: a time that was already emitted (or is older) is dropped
// - records always go in ascending order of time

import { rms, crestFactor } from './metrics.js';

export class RecordAssembler {
  /**
   * @param {object} options
   * @param {string[]} options.measuredKeys keys of the measured values (including 'waveform')
   * @param {(record: object, waveform: Float32Array) => void} options.onRecord
   * @param {number} [options.graceMs] how long to wait for a missing value before the record is filled in
   * @param {() => number} [options.now] clock (for tests)
   */
  constructor({ measuredKeys, onRecord, graceMs = 2000, now = () => Date.now() }) {
    this.measuredKeys = measuredKeys;
    this.onRecord = onRecord;
    this.graceMs = graceMs;
    this.now = now;
    this.pending = new Map(); // source time (ms) -> { values, firstSeen }
    this.lastEmitted = -Infinity; // time of the last emitted record
    this.lastKnown = {}; // last emitted measured values
    this.state = {}; // last state of the controls (running, speedSetpoint, ...)
    this.dropped = 0; // how many incomplete groups without vibration were dropped
  }

  /** State of the controls: the last value is added to the next record. */
  setState(key, value) {
    this.state[key] = value;
  }

  /** A measured value with its source time in ms. */
  addMeasured(key, value, sourceTime) {
    if (sourceTime <= this.lastEmitted) return; // already emitted or late -> drop
    let group = this.pending.get(sourceTime);
    if (!group) {
      group = { values: {}, firstSeen: this.now() };
      this.pending.set(sourceTime, group);
    }
    group.values[key] = value;
    this.flush();
  }

  /**
   * Emits finished records in order. Called after every value and regularly from a timer,
   * so that an incomplete group is filled in with the last known value once graceMs has passed.
   * (OPC UA does not send a value the server missed between samples; vibration must be present, though.)
   */
  flush() {
    const times = [...this.pending.keys()].sort((a, b) => a - b);
    for (const time of times) {
      const group = this.pending.get(time);
      const complete = this.measuredKeys.every((key) => key in group.values);
      if (!complete) {
        const waited = this.now() - group.firstSeen >= this.graceMs;
        if (!waited) break; // waiting for the rest; newer records must not overtake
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

  /** Forgets unfinished groups (on a new connection). The time of the last record stays. */
  clearPending() {
    this.pending.clear();
  }

  #emit(time, values) {
    const merged = { ...this.lastKnown, ...values };
    const { waveform, ...measured } = merged;
    // filled = some value was missing and was filled in with the last known one.
    // Such a record is displayed, but must not enter the detector window (it would look like a frozen sensor).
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
