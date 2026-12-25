// Seznam anomálií (hlášení sítě i z-score) a skutečných poruch ze simulátoru.
// Ukládá se do data/anomaly-log.json a přežije restart backendu.
//
// Skutečné poruchy se zjišťují z tagů Simulation (FaultActive, FaultType). Slouží JEN
// k vyhodnocení, jestli hlášení odpovídalo poruše. Do služby sítě se nikdy neposílají.
//
// Pravidla jsou stejná jako v testu (ml/src/anomaly/evaluate.py):
// - zachyceno během poruchy: hlášení začne mezi začátkem a koncem poruchy (u špičky do 60 s po konci),
// - až po opravě: hlášení začne do 60 s po konci poruchy,
// - doznívání: hlášení začne do 15 min po konci poruchy (+60 s),
// - planý poplach: jinak,
// - překrytá porucha: když porucha začne, hlášení daného detektoru už běží; do úspěšnosti se nepočítá,
// - porucha se do „x z n“ započítá, až když ji detektor zachytí, nebo až 60 s po jejím konci.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const DETECTION_MARGIN_MS = 60_000;
export const LINGER_MS = 15 * 60_000;
export const SPIKE = 1;
export const DETECTORS = ['net', 'zscore'];
const MAX_ANOMALIES = 500;

function emptyLog(now) {
  return { startedAt: now, anomalies: [], faults: [] };
}

/** Datum a čas do názvu souboru: 20261225-171811. */
function stamp(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export class AnomalyLog {
  /**
   * @param {object} options
   * @param {string|null} options.file cesta k souboru (null = neukládat, testy)
   * @param {() => number} [options.now]
   */
  constructor({ file, now = () => Date.now(), onChange = () => {} }) {
    this.file = file;
    this.now = now;
    this.onChange = onChange; // volá se po uložení změny (web dostane nový seznam)
    this.log = emptyLog(now());
    this.active = { net: null, zscore: null }; // právě běžící hlášení (odkaz do log.anomalies)
    this.openFault = null;
    this.lastDetectionT = null;
    this.saveTimer = null;
    this.load();
  }

  load() {
    if (!this.file || !existsSync(this.file)) return;
    try {
      this.log = JSON.parse(readFileSync(this.file, 'utf8'));
      // po restartu nic neběží: otevřené záznamy uzavřít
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
   * „Nová ukázka“: starý soubor přejmenuje s datem a časem a začne prázdný seznam.
   * @returns {string|null} nový název starého souboru
   */
  reset() {
    clearTimeout(this.saveTimer);
    let archived = null;
    if (this.file && existsSync(this.file)) {
      archived = join(dirname(this.file), `anomaly-log-${stamp(this.now())}.json`);
      this.saveNow(); // aktuální stav do souboru, pak přejmenovat
      renameSync(this.file, archived);
    }
    this.log = emptyLog(this.now());
    this.active = { net: null, zscore: null };
    this.openFault = null;
    this.saveNow();
    return archived;
  }

  // --- skutečné poruchy (z tagů Simulation, jen k vyhodnocení) ---

  /** Volá se s každým záznamem ze simulátoru. */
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
        start: t,
        end: null,
        lastT: t,
        // když hlášení detektoru už běží, je porucha překrytá a do úspěšnosti se nepočítá
        covered: { net: this.active.net !== null, zscore: this.active.zscore !== null },
        detected: { net: null, zscore: null }, // zpoždění v ms, když detektor poruchu zachytil během ní
      };
      this.log.faults.push(fault);
      this.openFault = fault;
      this.save();
    }
    if (this.openFault) this.openFault.lastT = t;
  }

  // --- hlášení detektorů ---

  /**
   * Volá se s každým výsledkem sítě.
   * @param {number} t čas okna (ms)
   * @param {{net: boolean, zscore: boolean}} alarms platí hlášení?
   * @param {object} details pro popis: { score, contributions, details } ze služby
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

  /** Detektor přestal hlídat (výpadek dat, učení): běžící hlášení uzavřít. */
  closeActive() {
    for (const detector of DETECTORS) if (this.active[detector]) this.#end(detector, this.active[detector].lastT);
  }

  #start(detector, t, details) {
    const anomaly = { detector, start: t, end: null, lastT: t, outcome: this.#classify(detector, t), peak: null };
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

  /** U sítě si pamatuje okamžik s nejvyšším skóre (hlavní veličina a popis odchylky). */
  #update(anomaly, t, details) {
    anomaly.lastT = t;
    if (anomaly.detector !== 'net' || !details) return;
    if (!anomaly.peak || details.score > anomaly.peak.score) {
      anomaly.peak = { t, score: details.score, contributions: details.contributions, details: details.details };
    }
  }

  /** Zařazení hlášení podle stejných pravidel jako v testu. */
  #classify(detector, t) {
    const faults = this.log.faults;
    for (let i = faults.length - 1; i >= 0; i--) {
      const f = faults[i];
      const end = f.end ?? Infinity; // běžící porucha
      if (t < f.start) continue;
      const duringEnd = f.type === SPIKE ? end + DETECTION_MARGIN_MS : end;
      if (t <= duringEnd) {
        const delay = t - f.start;
        if (!f.covered[detector] && f.detected[detector] === null) f.detected[detector] = delay;
        return { kind: 'fault', faultType: f.type, delay };
      }
      if (t <= end + DETECTION_MARGIN_MS) return { kind: 'afterRepair', faultType: f.type };
      if (t <= end + DETECTION_MARGIN_MS + LINGER_MS) return { kind: 'lingering', faultType: f.type };
      break; // starší poruchy jsou ještě dál v minulosti
    }
    return { kind: 'false' };
  }

  // --- přehled pro web ---

  /** Statistika pro srovnání sítě a z-score. */
  stats() {
    const now = this.now(); // lhůta 60 s běží v čase, i když detektor zrovna nehlídá
    const result = {};
    for (const detector of DETECTORS) {
      const alarms = this.log.anomalies.filter((a) => a.detector === detector);
      const counted = this.log.faults.filter((f) => {
        if (f.covered[detector]) return false;
        if (f.detected[detector] !== null) return true; // zachycená se počítá hned
        return f.end !== null && now > f.end + DETECTION_MARGIN_MS; // jinak až po uplynutí lhůty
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
        covered: this.log.faults.filter((f) => f.covered[detector]).length,
        medianDelayMs: delays.length ? delays[Math.floor((delays.length - 1) / 2)] : null,
      };
    }
    return result;
  }

  /** Co se posílá na web. */
  view() {
    return {
      startedAt: this.log.startedAt,
      anomalies: this.log.anomalies.slice(-100),
      faults: this.log.faults.slice(-100),
      stats: this.stats(),
    };
  }
}
