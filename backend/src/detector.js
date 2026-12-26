// Detector in the backend: state (Not trained, Training, Collecting data, Monitoring, Error),
// sending windows to the detection service and running the training after a click on "Learn".
//
// The most important rule: only five quantities go to the service (buildScorePayload).
// Nothing from the Simulation folder (fault type, severity and progress) gets there.

import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const QUANTITIES = ['speed', 'pressure', 'current', 'temperature', 'rms'];
export const WINDOW = 60;
// The temperature model of gradient boosting looks 15 min back and the deviation is averaged over 60 s,
// so it needs 15 min 59 s of uninterrupted history. Nothing longer is sent.
export const MAX_HISTORY = 15 * 60 + WINDOW - 1;

/** Algorithms the user can choose from (the keys are the same as in the detection service). */
export const AUTOENCODER = 'autoencoder';
export const BOOSTING = 'gradient-boosting';
export const ALGORITHMS = [AUTOENCODER, BOOSTING];

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_DATA_DIR = resolve(process.env.DATA_DIR ?? resolve(PROJECT_ROOT, 'data'));
const GENERATOR = resolve(PROJECT_ROOT, 'simulator', 'src', 'generate.js');
export const TRAINING_SEED = 101; // seed of the training data (the test uses different ones)
export const TRAINING_HOURS = 24; // length of the operating program in the training data (chosen by tuning, see README)
export const TRAINING_START_HOURS = 24; // length of the series of healthy cold and warm starts added after it

/** Error codes. Logic uses the code, the text is only for display. */
export const ErrorCode = {
  SERVICE_UNREACHABLE: 'SERVICE_UNREACHABLE', // the detection service does not respond
  SERVICE_ERROR: 'SERVICE_ERROR', // the service itself reports an error
  TRAINING_FAILED: 'TRAINING_FAILED',
};

/** Data for the detector: only five quantities from the given records. */
export function buildScorePayload(records) {
  const payload = {};
  for (const name of QUANTITIES) payload[name] = records.map((r) => r[name]);
  return payload;
}

/**
 * The newest uninterrupted history: consecutive records 1 s apart (±30 %), none filled in
 * with the last known value, and all values are numbers. At most MAX_HISTORY records.
 * An outage or a filled-in record starts the history again.
 */
export function uninterruptedHistory(records, intervalMs = 1000) {
  let start = records.length;
  while (start > 0 && records.length - start < MAX_HISTORY) {
    const r = records[start - 1];
    if (r.filled || !QUANTITIES.every((name) => Number.isFinite(r[name]))) break;
    if (start < records.length) {
      const gap = records[start].t - r.t;
      if (gap < 0.7 * intervalMs || gap > 1.3 * intervalMs) break;
    }
    start--;
  }
  return records.slice(start);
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
   * @param {number} [options.trainingStartHours]
   */
  constructor({ mlUrl, getHistory, writeFaultMode, intervalMs = 1000, dataDir = DEFAULT_DATA_DIR, trainingHours = TRAINING_HOURS, trainingStartHours = TRAINING_START_HOURS, pollMs = 2000 }) {
    super();
    this.mlUrl = mlUrl;
    this.getHistory = getHistory;
    this.writeFaultMode = writeFaultMode;
    this.intervalMs = intervalMs;
    this.dataDir = dataDir;
    this.trainingHours = trainingHours;
    this.trainingStartHours = trainingStartHours;
    this.pollMs = pollMs;

    this.settingsFile = resolve(dataDir, 'detector-settings.json');
    this.algorithm = this.#loadAlgorithm(); // the chosen algorithm, the same for all browsers
    // last state of the service; algorithms: { [name]: { state, error, model } }
    this.ml = { reachable: false, training: null, algorithms: {} };
    this.trainingRun = false; // training run by the backend is in progress
    this.training = null; // training progress { phase, fraction, message }
    this.error = null; // last error (of training or of the service), text for the web
    this.errorCode = null; // code of that error (ErrorCode)
    this.faultsLocked = false;
    this.historyLength = 0; // length of the uninterrupted history in seconds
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
      algorithm: this.algorithm,
      temperatureReadyInMin: this.temperatureReadyInMin,
      training: this.training,
      error: this.error,
      errorCode: this.errorCode,
      faultsLocked: this.faultsLocked,
      threshold: this.#service?.model?.threshold ?? null,
    };
  }

  /** State of the chosen algorithm in the service. */
  get #service() {
    return this.ml.algorithms[this.algorithm];
  }

  /** In how many minutes the temperature estimate is available; null = it is available, or the algorithm does not wait for it. */
  get temperatureReadyInMin() {
    if (this.algorithm !== BOOSTING || this.historyLength >= MAX_HISTORY) return null;
    return Math.ceil((MAX_HISTORY - this.historyLength) / 60);
  }

  get state() {
    if (this.trainingRun || this.ml.training) return 'training';
    if (!this.ml.reachable) return 'error';
    if (this.#service?.state === 'untrained') return 'untrained';
    if (this.#service?.state === 'error') return 'error';
    return this.historyLength >= WINDOW ? 'monitoring' : 'collecting';
  }

  #loadAlgorithm() {
    try {
      const { algorithm } = JSON.parse(readFileSync(this.settingsFile, 'utf8'));
      if (ALGORITHMS.includes(algorithm)) return algorithm;
    } catch {
      // no choice saved yet
    }
    return AUTOENCODER;
  }

  /**
   * Switches the algorithm. The history of measurements stays, so the countdown for temperature goes on.
   * The service resets the alarms by itself when the first window for another algorithm arrives.
   * @returns {{ok: boolean, error?: string}}
   */
  setAlgorithm(algorithm) {
    if (!ALGORITHMS.includes(algorithm)) return { ok: false, error: 'Unknown algorithm' };
    if (this.state === 'training') return { ok: false, error: 'The algorithm cannot be switched during training' };
    if (algorithm === this.algorithm) return { ok: true };
    try {
      mkdirSync(this.dataDir, { recursive: true });
      writeFileSync(this.settingsFile, JSON.stringify({ algorithm }, null, 1));
    } catch (error) {
      return { ok: false, error: `The choice could not be saved: ${error.message}` };
    }
    this.algorithm = algorithm;
    this.lastResult = null;
    if (this.errorCode !== ErrorCode.SERVICE_UNREACHABLE) this.#setError(null); // it concerned the other algorithm
    this.#takeServiceError();
    this.emit('switch', algorithm);
    this.#emitStatus();
    return { ok: true };
  }

  #setService(data) {
    this.ml = { reachable: true, training: data.training, algorithms: data.algorithms };
  }

  #takeServiceError() {
    if (this.#service?.state === 'error' && this.#service.error) this.#setError(ErrorCode.SERVICE_ERROR, this.#service.error);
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
      this.#setService(data);
      if (!this.trainingRun && this.errorCode === ErrorCode.SERVICE_UNREACHABLE) this.#setError(null);
      this.#takeServiceError();
    } catch {
      this.ml = { ...this.ml, reachable: false };
      if (!this.trainingRun) this.#setError(ErrorCode.SERVICE_UNREACHABLE, this.#unreachableText);
    }
    if (JSON.stringify(this.status) !== before) this.#emitStatus();
  }

  /** Called after every new record. */
  async onRecord() {
    const before = JSON.stringify(this.status);
    const records = uninterruptedHistory(this.getHistory(), this.intervalMs);
    this.historyLength = records.length;
    if (records.length < WINDOW) this.needReset = true;
    if (JSON.stringify(this.status) !== before) this.#emitStatus(); // a new state or another minute of the countdown

    if (this.state !== 'monitoring' || this.scoring) return;
    this.scoring = true;
    const algorithm = this.algorithm;
    try {
      if (this.needReset) {
        await request(`${this.mlUrl}/reset`, { method: 'POST' });
        this.needReset = false;
      }
      const { ok, data } = await request(`${this.mlUrl}/score`, {
        method: 'POST',
        // the autoencoder works with the last 60 s only
        body: { algorithm, ...buildScorePayload(algorithm === BOOSTING ? records : records.slice(-WINDOW)) },
      });
      // a result that arrives after a switch belongs to the previous algorithm
      if (ok && algorithm === this.algorithm) {
        this.lastResult = { t: records.at(-1).t, ...data, algorithm };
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
   * Training of the chosen algorithm after a click on "Learn". Returns at once, progress is sent as the state.
   * @returns {{ok: boolean, error?: string}}
   */
  train() {
    if (this.state === 'training') return { ok: false, error: 'Training is already running' };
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
      this.#progress('generating', 0, `Generating ${this.trainingHours + this.trainingStartHours} h of data`);
      await this.#generate();

      // 3)–5) training, limits and saving are done by the service; progress is read from /status
      const start = await request(`${this.mlUrl}/train`, { method: 'POST', body: { algorithm: this.algorithm, csv: this.#trainingCsv() } });
      if (!start.ok) throw new Error(start.data?.detail ?? `Training could not be started (${start.status})`);
      for (;;) {
        await new Promise((r) => setTimeout(r, 500));
        const { data } = await request(`${this.mlUrl}/status`);
        this.#setService(data);
        if (data.training) {
          this.#progress(data.progress.phase, data.progress.fraction, data.progress.message);
          continue;
        }
        if (this.#service.error) throw new Error(this.#service.error);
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

  /** Path to the training data inside data/, e.g. training/train_seed101_24h_starts24h.csv. */
  #trainingCsv() {
    return `training/train_seed${TRAINING_SEED}_${this.trainingHours}h_starts${this.trainingStartHours}h.csv`;
  }

  #generate() {
    const out = resolve(this.dataDir, this.#trainingCsv());
    mkdirSync(dirname(out), { recursive: true });
    const args = [GENERATOR, '--hours', String(this.trainingHours), '--starts', String(this.trainingStartHours), '--seed', String(TRAINING_SEED), '--out', out];
    return new Promise((resolveRun, rejectRun) => {
      const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d) => (stderr += d));
      child.on('error', rejectRun);
      child.on('exit', (code) => (code === 0 ? resolveRun() : rejectRun(new Error(`the generator failed: ${stderr.trim()}`))));
    });
  }
}
