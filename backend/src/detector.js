// Detektor v backendu: stav (Nenaučeno, Učení, Sbírám data, Hlídání, Chyba),
// posílání oken do služby neuronové sítě a řízení učení po kliknutí na „Naučit“.
//
// Nejdůležitější pravidlo: do služby jde jen pět veličin (buildScorePayload).
// Nic ze složky Simulation (typ, síla a průběh poruchy) se tam nedostane.

import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const QUANTITIES = ['speed', 'pressure', 'current', 'temperature', 'rms'];
export const WINDOW = 60;

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_DATA_DIR = resolve(process.env.DATA_DIR ?? resolve(PROJECT_ROOT, 'data'));
const GENERATOR = resolve(PROJECT_ROOT, 'simulator', 'src', 'generate.js');
export const TRAINING_SEED = 101; // seed dat pro učení (test používá jiné)
export const TRAINING_HOURS = 24; // délka dat pro učení (vybráno laděním, viz README)

/** Okno pro síť: jen pět veličin z posledních 60 záznamů. */
export function buildScorePayload(records) {
  const payload = {};
  for (const name of QUANTITIES) payload[name] = records.map((r) => r[name]);
  return payload;
}

/**
 * Je okno použitelné? 60 záznamů po sobě, rozestup 1 s (±30 %), žádný doplněný
 * poslední známou hodnotou a všechny hodnoty jsou čísla.
 */
export function isWindowValid(records, intervalMs = 1000) {
  if (records.length < WINDOW) return false;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.filled) return false;
    if (!QUANTITIES.every((name) => Number.isFinite(r[name]))) return false;
    if (i > 0) {
      const gap = r.t - records[i - 1].t;
      if (gap < 0.7 * intervalMs || gap > 1.3 * intervalMs) return false;
    }
  }
  return true;
}

async function request(url, { method = 'GET', body, timeoutMs = 3000 } = {}) {
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

export class Detector extends EventEmitter {
  /**
   * @param {object} options
   * @param {string} options.mlUrl adresa služby, např. http://127.0.0.1:8100
   * @param {() => object[]} options.getHistory záznamy (nejnovější poslední)
   * @param {(tag: string, value: number) => Promise<{ok: boolean, status?: string}>} options.writeFaultMode vypnutí poruch
   * @param {number} [options.intervalMs] očekávaný rozestup záznamů (testy ho zrychlují)
   * @param {string} [options.dataDir]
   * @param {number} [options.trainingHours]
   */
  constructor({ mlUrl, getHistory, writeFaultMode, intervalMs = 1000, dataDir = DEFAULT_DATA_DIR, trainingHours = TRAINING_HOURS, pollMs = 2000 }) {
    super();
    this.mlUrl = mlUrl;
    this.getHistory = getHistory;
    this.writeFaultMode = writeFaultMode;
    this.intervalMs = intervalMs;
    this.dataDir = dataDir;
    this.trainingHours = trainingHours;
    this.pollMs = pollMs;

    this.ml = { reachable: false, state: null, error: null, threshold: null }; // poslední stav služby
    this.trainingRun = false; // učení řízené backendem právě běží
    this.training = null; // průběh učení { phase, fraction, message }
    this.error = null; // poslední chyba (učení nebo služby)
    this.faultsLocked = false;
    this.windowValid = false;
    this.needReset = true; // po výpadku dat vynulovat hlášení ve službě
    this.scoring = false;
    this.lastResult = null;
    this.timer = null;
  }

  start() {
    this.#poll();
    this.timer = setInterval(() => this.#poll(), this.pollMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Stav pro web. */
  get status() {
    return {
      state: this.state,
      training: this.training,
      error: this.error,
      faultsLocked: this.faultsLocked,
      threshold: this.ml.threshold,
    };
  }

  get state() {
    if (this.trainingRun || this.ml.state === 'training') return 'training';
    if (!this.ml.reachable) return 'error';
    if (this.ml.state === 'untrained') return 'untrained';
    if (this.ml.state === 'error') return 'error';
    return this.windowValid ? 'monitoring' : 'collecting';
  }

  #emitStatus() {
    this.emit('status', this.status);
  }

  async #poll() {
    const before = JSON.stringify(this.status);
    try {
      const { data } = await request(`${this.mlUrl}/status`, { timeoutMs: 2000 });
      this.ml = { reachable: true, state: data.state, error: data.error, threshold: data.model?.threshold ?? null };
      if (!this.trainingRun && this.error?.startsWith('Služba neuronové sítě')) this.error = null;
      if (data.state === 'error' && data.error) this.error = data.error;
    } catch {
      this.ml = { ...this.ml, reachable: false };
      if (!this.trainingRun) this.error = `Služba neuronové sítě neběží (${this.mlUrl})`;
    }
    if (JSON.stringify(this.status) !== before) this.#emitStatus();
  }

  /** Volá se po každém novém záznamu. */
  async onRecord() {
    const before = this.state;
    const records = this.getHistory().slice(-WINDOW);
    this.windowValid = isWindowValid(records, this.intervalMs);
    if (!this.windowValid) this.needReset = true;
    if (this.state !== before) this.#emitStatus();

    if (this.state !== 'monitoring' || this.scoring) return;
    this.scoring = true;
    try {
      if (this.needReset) {
        await request(`${this.mlUrl}/reset`, { method: 'POST' });
        this.needReset = false;
      }
      const { ok, data } = await request(`${this.mlUrl}/score`, { method: 'POST', body: buildScorePayload(records) });
      if (ok) {
        this.lastResult = { t: records.at(-1).t, ...data };
        this.emit('result', this.lastResult);
      }
    } catch {
      // služba nedostupná: stav opraví další kontrola /status
    } finally {
      this.scoring = false;
    }
  }

  #progress(phase, fraction, message) {
    this.training = { phase, fraction, message };
    this.#emitStatus();
  }

  /**
   * Učení po kliknutí na „Naučit“. Vrací hned, průběh se posílá jako stav.
   * @returns {{ok: boolean, error?: string}}
   */
  train() {
    if (this.trainingRun || this.ml.state === 'training') return { ok: false, error: 'Učení už běží' };
    if (!this.ml.reachable) return { ok: false, error: `Služba neuronové sítě neběží (${this.mlUrl})` };
    this.#runTraining();
    return { ok: true };
  }

  async #runTraining() {
    this.trainingRun = true;
    this.faultsLocked = true;
    this.error = null;
    try {
      // 1) vypnout a zamknout poruchy
      this.#progress('faults', 0, 'Vypínám a zamykám poruchy');
      const write = await this.writeFaultMode('faultMode', 0);
      if (!write.ok) throw new Error(`Poruchy nejde vypnout (${write.status}). Je simulátor připojený?`);

      // 2) zrychlené generování 8 h dat (stejný model jako živý simulátor)
      this.#progress('generating', 0, `Generuji ${this.trainingHours} h dat`);
      await this.#generate();

      // 3)–5) učení, hranice a uložení řeší služba; průběh čteme z /status
      const start = await request(`${this.mlUrl}/train`, { method: 'POST', body: { csv: this.#trainingCsv() } });
      if (!start.ok) throw new Error(start.data?.detail ?? `Učení nešlo spustit (${start.status})`);
      for (;;) {
        await new Promise((r) => setTimeout(r, 500));
        const { data } = await request(`${this.mlUrl}/status`);
        this.ml = { reachable: true, state: data.state, error: data.error, threshold: data.model?.threshold ?? null };
        if (data.state === 'training') {
          this.#progress(data.progress.phase, data.progress.fraction, data.progress.message);
          continue;
        }
        if (data.error) throw new Error(data.error);
        break;
      }
      this.training = { phase: 'done', fraction: 1, message: 'Naučeno' };
    } catch (error) {
      this.error = `Učení selhalo: ${error.message}`;
      this.training = null;
    } finally {
      // 6) odemknout poruchy, detektor přejde na hlídání (po naplnění okna)
      this.trainingRun = false;
      this.faultsLocked = false;
      this.needReset = true;
      this.#emitStatus();
    }
  }

  /** Cesta k datům pro učení uvnitř data/, např. training/train_seed101_24h.csv. */
  #trainingCsv() {
    return `training/train_seed${TRAINING_SEED}_${this.trainingHours}h.csv`;
  }

  #generate() {
    const out = resolve(this.dataDir, this.#trainingCsv());
    mkdirSync(dirname(out), { recursive: true });
    const args = [GENERATOR, '--hours', String(this.trainingHours), '--seed', String(TRAINING_SEED), '--out', out];
    return new Promise((resolveRun, rejectRun) => {
      const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d) => (stderr += d));
      child.on('error', rejectRun);
      child.on('exit', (code) => (code === 0 ? resolveRun() : rejectRun(new Error(`generátor skončil s chybou: ${stderr.trim()}`))));
    });
  }
}
