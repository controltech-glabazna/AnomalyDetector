// Detector in the backend: state (Not trained, Training, Collecting data, Monitoring, Error),
// sending windows to the detection service and running the training after a click on "Learn".
//
// The most important rule: only five quantities go to the service (buildScorePayload).
// Nothing from the Simulation folder (fault type, severity and progress) gets there.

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
export const TRAINING_SEED = 101; // seed of the training data (the test uses different ones)
export const TRAINING_HOURS = 24; // length of the training data (chosen by tuning, see README)

/** Error codes. Logic uses the code, the text is only for display. */
export const ErrorCode = {
  SERVICE_UNREACHABLE: 'SERVICE_UNREACHABLE', // the detection service does not respond
  SERVICE_ERROR: 'SERVICE_ERROR', // the service itself reports an error
  TRAINING_FAILED: 'TRAINING_FAILED',
};

/** Window for the detector: only five quantities from the last 60 records. */
export function buildScorePayload(records) {
  const payload = {};
  for (const name of QUANTITIES) payload[name] = records.map((r) => r[name]);
  return payload;
}

/**
 * Is the window usable? 60 consecutive records, 1 s apart (±30 %), none filled in
 * with the last known value, and all values are numbers.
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
   * @param {string} options.mlUrl address of the service, e.g. http://127.0.0.1:8100
   * @param {() => object[]} options.getHistory records (newest last)
   * @param {(tag: string, value: number) => Promise<{ok: boolean, status?: string}>} options.writeFaultMode turns faults off
   * @param {number} [options.intervalMs] expected spacing of records (tests speed it up)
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

    this.ml = { reachable: false, state: null, error: null, threshold: null }; // last state of the service
    this.trainingRun = false; // training run by the backend is in progress
    this.training = null; // training progress { phase, fraction, message }
    this.error = null; // last error (of training or of the service), text for the web
    this.errorCode = null; // code of that error (ErrorCode)
    this.faultsLocked = false;
    this.windowValid = false;
    this.needReset = true; // after a data outage reset the alarm in the service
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

  /** State for the web. */
  get status() {
    return {
      state: this.state,
      training: this.training,
      error: this.error,
      errorCode: this.errorCode,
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

  /** Sets the last error; #setError(null) clears it. */
  #setError(code, message = null) {
    this.errorCode = code;
    this.error = message;
  }

  get #unreachableText() {
    return `The detection service is not running (${this.mlUrl})`;
  }

  #emitStatus() {
    this.emit('status', this.status);
  }

  async #poll() {
    const before = JSON.stringify(this.status);
    try {
      const { data } = await request(`${this.mlUrl}/status`, { timeoutMs: 2000 });
      this.ml = { reachable: true, state: data.state, error: data.error, threshold: data.model?.threshold ?? null };
      if (!this.trainingRun && this.errorCode === ErrorCode.SERVICE_UNREACHABLE) this.#setError(null);
      if (data.state === 'error' && data.error) this.#setError(ErrorCode.SERVICE_ERROR, data.error);
    } catch {
      this.ml = { ...this.ml, reachable: false };
      if (!this.trainingRun) this.#setError(ErrorCode.SERVICE_UNREACHABLE, this.#unreachableText);
    }
    if (JSON.stringify(this.status) !== before) this.#emitStatus();
  }

  /** Called after every new record. */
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
      // service unavailable: the next /status check corrects the state
    } finally {
      this.scoring = false;
    }
  }

  #progress(phase, fraction, message) {
    this.training = { phase, fraction, message };
    this.#emitStatus();
  }

  /**
   * Training after a click on "Learn". Returns at once, progress is sent as the state.
   * @returns {{ok: boolean, error?: string}}
   */
  train() {
    if (this.trainingRun || this.ml.state === 'training') return { ok: false, error: 'Training is already running' };
    if (!this.ml.reachable) return { ok: false, error: this.#unreachableText };
    this.#runTraining();
    return { ok: true };
  }

  async #runTraining() {
    this.trainingRun = true;
    this.faultsLocked = true;
    this.#setError(null);
    try {
      // 1) turn faults off and lock them
      this.#progress('faults', 0, 'Turning faults off and locking them');
      const write = await this.writeFaultMode('faultMode', 0);
      if (!write.ok) throw new Error(`Faults cannot be turned off (${write.status}). Is the simulator connected?`);

      // 2) accelerated generation of training data (the same model as the live simulator)
      this.#progress('generating', 0, `Generating ${this.trainingHours} h of data`);
      await this.#generate();

      // 3)–5) training, limits and saving are done by the service; progress is read from /status
      const start = await request(`${this.mlUrl}/train`, { method: 'POST', body: { csv: this.#trainingCsv() } });
      if (!start.ok) throw new Error(start.data?.detail ?? `Training could not be started (${start.status})`);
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
      this.training = { phase: 'done', fraction: 1, message: 'Trained' };
    } catch (error) {
      this.#setError(ErrorCode.TRAINING_FAILED, `Training failed: ${error.message}`);
      this.training = null;
    } finally {
      // 6) unlock faults, the detector goes on to monitoring (once the window is full)
      this.trainingRun = false;
      this.faultsLocked = false;
      this.needReset = true;
      this.#emitStatus();
    }
  }

  /** Path to the training data inside data/, e.g. training/train_seed101_24h.csv. */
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
      child.on('exit', (code) => (code === 0 ? resolveRun() : rejectRun(new Error(`the generator failed: ${stderr.trim()}`))));
    });
  }
}
