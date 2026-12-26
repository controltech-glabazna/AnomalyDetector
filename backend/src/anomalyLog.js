// List of anomalies (alarms of both the detector and z-score) and of actual faults from the simulator.
// Saved to data/anomaly-log.json, survives a backend restart.
//
// Actual faults are taken from the Simulation tags (FaultActive, FaultType). They serve ONLY
// to evaluate whether an alarm matched a fault. They are never sent to the detection service.
//
// The rules are the same as in the test (ml/src/anomaly/evaluate.py), with one difference: the test also has the same
// operation without faults and knows which alarms the fault did not cause. A live machine has no such twin,
// so a false alarm shortly after a repair is counted here as lingering:
// - caught during the fault: the alarm starts between the start and end of the fault (for a spike up to 60 s after its end),
// - after repair: the alarm starts within 60 s after the end of the fault,
// - lingering: the alarm starts within 15 min after the end of the fault (+60 s),
// - false alarm: anything else,
// - covered fault: an alarm of the given detector is already running when the fault starts; not counted in the success rate,
// - the algorithm: each alarm and fault carries the algorithm active at that time; the statistics (of z-score too)
//   use only those of the algorithm active now. A fault during which the algorithm was switched is not counted,
// - a fault enters "x of n" once the detector catches it, or 60 s after its end.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AUTOENCODER } from './detector.js';

export const DETECTION_MARGIN_MS = 60_000;
export const LINGER_MS = 15 * 60_000;
export const SPIKE = 1;
export const DETECTORS = ['net', 'zscore'];
const MAX_ANOMALIES = 500;

function emptyLog(now) {
  return { startedAt: now, anomalies: [], faults: [] };
}

/** Date and time for the file name: 20261225-171811. */
function stamp(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export class AnomalyLog {
  /**
   * @param {object} options
   * @param {string|null} options.file path to the file (null = do not save, tests)
   * @param {() => number} [options.now]
   * @param {string} [options.algorithm] the algorithm active now
   */
  constructor({ file, now = () => Date.now(), onChange = () => {}, algorithm = AUTOENCODER }) {
    this.algorithm = algorithm;
    this.file = file;
    this.now = now;
    this.onChange = onChange; // called after a change is saved (the web gets the new list)
    this.log = emptyLog(now());
    this.active = { net: null, zscore: null }; // alarms running right now (reference into log.anomalies)
    this.openFault = null;
    this.lastDetectionT = null;
    this.saveTimer = null;
    this.load();
  }

  load() {
    if (!this.file || !existsSync(this.file)) return;
    try {
      this.log = JSON.parse(readFileSync(this.file, 'utf8'));
      // records saved before gradient boosting was added belong to the autoencoder
      for (const x of [...this.log.anomalies, ...this.log.faults]) x.algorithm ??= AUTOENCODER;
      // nothing is running after a restart: close open records
      for (const a of this.log.anomalies) if (a.end === null) a.end = a.lastT ?? a.start;
      for (const f of this.log.faults) if (f.end === null) f.end = f.start;
    } catch {
      this.log = emptyLog(this.now());
    }
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 1000);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.log, null, 1));
    }
    this.onChange();
  }

  /**
   * "New demo": renames the old file with the date and time and starts an empty list.
   * @returns {string|null} new name of the old file
   */
  reset() {
    clearTimeout(this.saveTimer);
    let archived = null;
    if (this.file && existsSync(this.file)) {
      archived = join(dirname(this.file), `anomaly-log-${stamp(this.now())}.json`);
      this.saveNow(); // write the current state to the file, then rename it
      renameSync(this.file, archived);
    }
    this.log = emptyLog(this.now());
    this.active = { net: null, zscore: null };
    this.openFault = null;
    this.saveNow();
    return archived;
  }

  // --- actual faults (from the Simulation tags, for evaluation only) ---

  /** Called with every record from the simulator. */
  onRecord(record) {
    const t = record.t;
    const active = record.faultActive === true && record.faultType > 0;
    if (this.openFault && (!active || record.faultType !== this.openFault.type)) {
      this.openFault.end = this.openFault.lastT;
      this.openFault = null;
      this.save();
    }
    if (active && !this.openFault) {
      const fault = {
        type: record.faultType,
        algorithm: this.algorithm,
        switched: false, // was the algorithm switched while the fault was being evaluated?
        start: t,
        end: null,
        lastT: t,
        // if an alarm of the detector is already running, the fault is covered and not counted in the success rate
        covered: { net: this.active.net !== null, zscore: this.active.zscore !== null },
        detected: { net: null, zscore: null }, // delay in ms, once the detector caught the fault while it lasted
      };
      this.log.faults.push(fault);
      this.openFault = fault;
      this.save();
    }
    if (this.openFault) this.openFault.lastT = t;
  }

  // --- detector alarms ---

  /**
   * Called with every detection result.
   * @param {number} t time of the window (ms)
   * @param {{net: boolean, zscore: boolean}} alarms is the alarm on? (net = the detector)
   * @param {object} details for the description: { score, contributions, order, details } from the service
   */
  onDetection(t, alarms, details) {
    this.lastDetectionT = t;
    for (const detector of DETECTORS) {
      const current = this.active[detector];
      if (alarms[detector] && !current) this.#start(detector, t, details);
      if (!alarms[detector] && current) this.#end(detector, t);
      if (alarms[detector] && this.active[detector]) this.#update(this.active[detector], t, details);
    }
  }

  /** The detector stopped monitoring (data outage, training): close running alarms. */
  closeActive() {
    for (const detector of DETECTORS) if (this.active[detector]) this.#end(detector, this.active[detector].lastT);
  }

  /** The algorithm was switched: closes running alarms and takes the current fault out of the statistics. */
  setAlgorithm(algorithm) {
    this.closeActive();
    const now = this.now();
    for (const f of this.log.faults) {
      // a spike that has ended can still be caught for 60 s, unless both detectors have already caught it
      const waiting = f.type === SPIKE && f.end !== null && now <= f.end + DETECTION_MARGIN_MS && DETECTORS.some((d) => !f.covered[d] && f.detected[d] === null);
      if (f.end === null || waiting) f.switched = true;
    }
    this.algorithm = algorithm;
    this.save();
  }

  #start(detector, t, details) {
    const anomaly = { detector, algorithm: this.algorithm, start: t, end: null, lastT: t, outcome: this.#classify(detector, t), peak: null };
    this.#update(anomaly, t, details);
    this.log.anomalies.push(anomaly);
    if (this.log.anomalies.length > MAX_ANOMALIES) this.log.anomalies.shift();
    this.active[detector] = anomaly;
    this.save();
  }

  #end(detector, t) {
    const anomaly = this.active[detector];
    anomaly.end = t;
    this.active[detector] = null;
    this.save();
  }

  /** For the detector it remembers the moment with the highest score (main quantity and description of the deviation). */
  #update(anomaly, t, details) {
    anomaly.lastT = t;
    if (anomaly.detector !== 'net' || !details) return;
    if (!anomaly.peak || details.score > anomaly.peak.score) {
      anomaly.peak = { t, score: details.score, contributions: details.contributions, order: details.order, details: details.details };
    }
  }

  /** Classifies an alarm by the same rules as the test. */
  #classify(detector, t) {
    const faults = this.log.faults;
    for (let i = faults.length - 1; i >= 0; i--) {
      const f = faults[i];
      const end = f.end ?? Infinity; // a fault still running
      if (t < f.start) continue;
      const duringEnd = f.type === SPIKE ? end + DETECTION_MARGIN_MS : end;
      if (t <= duringEnd) {
        const delay = t - f.start;
        if (!f.switched && !f.covered[detector] && f.detected[detector] === null) f.detected[detector] = delay;
        return { kind: 'fault', faultType: f.type, delay };
      }
      if (t <= end + DETECTION_MARGIN_MS) return { kind: 'afterRepair', faultType: f.type };
      if (t <= end + DETECTION_MARGIN_MS + LINGER_MS) return { kind: 'lingering', faultType: f.type };
      break; // older faults are even further in the past
    }
    return { kind: 'false' };
  }

  // --- summary for the web ---

  /** Statistics for comparing the active algorithm with z-score, both from the same faults. */
  stats() {
    const now = this.now(); // the 60 s limit runs in real time, even when the detector is not monitoring
    const result = {};
    const faults = this.log.faults.filter((f) => f.algorithm === this.algorithm && !f.switched);
    for (const detector of DETECTORS) {
      const alarms = this.log.anomalies.filter((a) => a.detector === detector && a.algorithm === this.algorithm);
      const counted = faults.filter((f) => {
        if (f.covered[detector]) return false;
        if (f.detected[detector] !== null) return true; // a caught fault counts at once
        return f.end !== null && now > f.end + DETECTION_MARGIN_MS; // otherwise only after the limit has passed
      });
      const delays = counted.map((f) => f.detected[detector]).filter((d) => d !== null).sort((a, b) => a - b);
      result[detector] = {
        alarms: alarms.length,
        fault: alarms.filter((a) => a.outcome.kind === 'fault').length,
        afterRepair: alarms.filter((a) => a.outcome.kind === 'afterRepair').length,
        lingering: alarms.filter((a) => a.outcome.kind === 'lingering').length,
        false: alarms.filter((a) => a.outcome.kind === 'false').length,
        detected: delays.length,
        faultsCounted: counted.length,
        covered: faults.filter((f) => f.covered[detector]).length,
        medianDelayMs: delays.length ? delays[Math.floor((delays.length - 1) / 2)] : null,
      };
    }
    return result;
  }

  /** What is sent to the web. */
  view() {
    return {
      startedAt: this.log.startedAt,
      anomalies: this.log.anomalies.slice(-100),
      faults: this.log.faults.slice(-100),
      stats: this.stats(),
    };
  }
}
