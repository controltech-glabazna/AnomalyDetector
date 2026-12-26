// Backend: OPC UA -> one record per second -> 30 min of history -> WebSocket for the web.
// Run: npm start   (environment variables PORT, OPCUA_URL, ML_URL, ALLOWED_ORIGINS)
// Listens only on 127.0.0.1 and accepts a WebSocket only from the web page (Origin header check).

import http from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { OpcuaSource } from './opcuaSource.js';
import { RecordAssembler } from './assembler.js';
import { History } from './history.js';
import { validateCommand } from './commands.js';
import { MEASURED_TAGS, STATE_TAGS } from './tags.js';
import { Detector, DEFAULT_DATA_DIR } from './detector.js';
import { AnomalyLog } from './anomalyLog.js';
import { join } from 'node:path';

export const DEFAULT_PORT = 3100;
export const DEFAULT_OPCUA_URL = 'opc.tcp://localhost:4860/UA/PumpSimulator';
export const LISTEN_HOST = '127.0.0.1'; // this computer only, not the whole network
export const DEFAULT_ML_URL = 'http://127.0.0.1:8100'; // detection service
// pages from which a browser may open the WebSocket (the web on port 5180)
export const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:5180', 'http://127.0.0.1:5180'];

/**
 * May the WebSocket connect? A browser sends an Origin header with the address of the page
 * that opens the connection. A foreign page thus cannot control the machine through the user's browser.
 * Programs outside a browser (tests, tools) do not send Origin and are allowed,
 * but they can reach the backend only from this computer.
 */
export function isOriginAllowed(origin, allowedOrigins) {
  if (!origin) return true;
  return allowedOrigins.includes(origin);
}

// clear texts for OPC UA write errors
const WRITE_ERRORS = {
  BadOutOfRange: 'The value is out of the allowed range',
  BadInvalidState: 'Not possible now (the fault type works only in Manual mode)',
  BadTypeMismatch: 'Wrong value type',
  NotConnected: 'The simulator is not connected',
};

/** Vibration for the web: a plain array rounded to thousandths (smaller JSON). */
function waveformToJson(t, samples) {
  return { t, samples: Array.from(samples, (x) => Math.round(x * 1000) / 1000) };
}

/**
 * @param {object} [options]
 * @param {number} [options.port] 0 = any free port (tests)
 * @param {string} [options.opcuaUrl]
 * @param {number} [options.staleMs] how long without a record until data counts as out of date
 * @param {number} [options.reconnectDelayMs]
 * @param {number} [options.watchdogMs] how long without data until the connection is made again
 * @param {string[]} [options.allowedOrigins] pages from which a browser may open the WebSocket
 * @param {string} [options.mlUrl] address of the detection service
 * @param {object} [options.detectorOptions] detector options for tests (intervalMs, dataDir, trainingHours, trainingStartHours, pollMs)
 * @param {string|null} [options.anomalyLogFile] file with the anomaly list (null = do not save, tests)
 */
export async function startBackend({
  port = DEFAULT_PORT,
  opcuaUrl = DEFAULT_OPCUA_URL,
  allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
  staleMs = 3000,
  reconnectDelayMs = 2000,
  watchdogMs = 5000,
  mlUrl = DEFAULT_ML_URL,
  detectorOptions = {},
  anomalyLogFile = join(detectorOptions.dataDir ?? DEFAULT_DATA_DIR, 'anomaly-log.json'),
} = {}) {
  const history = new History();
  const detectionHistory = new History(); // detection results for 30 min (score and estimate charts)
  const switches = new History(); // when the algorithm was switched: { t, algorithm }, marked in the charts
  let lastWaveform = null;
  let lastRecordReceivedAt = 0; // when the last record arrived (by the backend clock)
  let connectedAt = 0;

  const status = {
    opcua: 'disconnected', // connecting | connected | disconnected
    dataStale: true, // true = data is out of date
    lastRecordTime: null, // source time of the last record (ms)
    detector: null, // state of the detector (filled in below)
  };

  // --- WebSocket ---
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(status));
      return;
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    // a connection from a foreign page is refused already at the handshake (HTTP 403)
    verifyClient: ({ origin }, done) => done(isOriginAllowed(origin, allowedOrigins), 403, 'Forbidden origin'),
  });

  const send = (ws, message) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  };
  const broadcast = (message) => {
    const text = JSON.stringify(message);
    for (const ws of wss.clients) if (ws.readyState === ws.OPEN) ws.send(text);
  };
  const updateStatus = (changes) => {
    const changed = Object.entries(changes).some(([key, value]) => status[key] !== value);
    Object.assign(status, changes);
    if (changed) broadcast({ type: 'status', status });
  };

  wss.on('connection', (ws) => {
    // a new browser gets the whole history, the last vibration and the state
    send(ws, {
      type: 'snapshot',
      history: history.list(),
      waveform: lastWaveform,
      status,
      detection: detector.lastResult,
      detectionHistory: detectionHistory.list(),
      switches: switches.list(),
      anomalyLog: anomalyLog.view(),
    });
    ws.on('message', async (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (message?.type === 'newDemo') {
        // "New demo": clear the anomaly list, the comparison and the detector charts; the model stays
        const archived = anomalyLog.reset();
        detectionHistory.records.length = 0;
        switches.records.length = 0;
        detector.lastResult = null;
        broadcast({ type: 'demoReset', anomalyLog: anomalyLog.view(), archived: archived ? archived.split(/[\\/]/).pop() : null });
        return;
      }
      if (message?.type === 'setAlgorithm') {
        // the choice belongs to the server: all browsers get the new state
        const result = detector.setAlgorithm(message.algorithm);
        send(ws, { type: 'algorithmResult', ok: result.ok, error: result.error });
        return;
      }
      if (message?.type === 'train') {
        const result = detector.train();
        send(ws, { type: 'trainResult', ok: result.ok, error: result.error });
        return;
      }
      if (message?.type !== 'command') return;
      const reply = (ok, error) => send(ws, { type: 'commandResult', id: message.id, tag: message.tag, ok, error });
      // faults are locked during training
      if (detector.faultsLocked && String(message.tag).startsWith('fault')) {
        return reply(false, 'Faults are locked during training');
      }
      const check = validateCommand(message, assembler.state);
      if (!check.ok) return reply(false, check.error);
      const result = await source.write(check.tag, check.value);
      reply(result.ok, result.ok ? undefined : (WRITE_ERRORS[result.status] ?? `Write failed (${result.status})`));
    });
  });

  // --- records ---
  const assembler = new RecordAssembler({
    measuredKeys: MEASURED_TAGS.map((tag) => tag.key),
    onRecord: (record, waveform) => {
      history.push(record);
      lastWaveform = waveformToJson(record.t, waveform);
      lastRecordReceivedAt = Date.now();
      updateStatus({ dataStale: false, lastRecordTime: record.t });
      broadcast({ type: 'record', record, waveform: lastWaveform });
      anomalyLog.onRecord(record); // actual faults, for evaluation only
      detector.onRecord();
    },
  });

  // --- OPC UA ---
  const source = new OpcuaSource({ url: opcuaUrl, reconnectDelayMs });

  // --- detector (detection service) ---
  const faultModeTag = STATE_TAGS.find((tag) => tag.key === 'faultMode');
  const detector = new Detector({
    mlUrl,
    getHistory: () => history.list(),
    writeFaultMode: (key, value) => source.write(faultModeTag, value),
    ...detectorOptions,
  });
  status.detector = detector.status;
  detector.on('status', (detectorStatus) => {
    if (detectorStatus.state !== 'monitoring') anomalyLog.closeActive();
    status.detector = detectorStatus;
    broadcast({ type: 'status', status });
  });
  detector.on('switch', (algorithm) => {
    anomalyLog.setAlgorithm(algorithm);
    switches.push({ t: status.lastRecordTime ?? Date.now(), algorithm });
    broadcast({ type: 'algorithmSwitch', switches: switches.list(), anomalyLog: anomalyLog.view() });
  });
  detector.on('result', (result) => {
    const entry = {
      t: result.t,
      score: result.score,
      alarm: result.alarm,
      zAlarm: result.zscore?.alarm ?? false,
      expected: result.expected,
    };
    detectionHistory.push(entry);
    anomalyLog.onDetection(result.t, { net: result.alarm, zscore: entry.zAlarm }, result);
    broadcast({ type: 'detection', result, entry });
  });

  // --- list of anomalies and actual faults (file in data/) ---
  const anomalyLog = new AnomalyLog({
    file: anomalyLogFile,
    algorithm: detector.algorithm,
    onChange: () => broadcast({ type: 'anomalyLog', anomalyLog: anomalyLog.view() }),
  });
  source.on('measured', (key, value, time) => assembler.addMeasured(key, value, time));
  source.on('state', (key, value) => assembler.setState(key, value));
  source.on('status', (opcua) => {
    if (opcua === 'connected') connectedAt = Date.now();
    if (opcua !== 'connected') assembler.clearPending();
    updateStatus({ opcua });
  });

  // regular check: incomplete records, stale data and the connection watchdog
  let lastStats = '';
  const timer = setInterval(() => {
    assembler.flush();
    // the statistics also depend on time (a fault enters "x of n" 60 s after its end), so they are checked continuously
    const stats = JSON.stringify(anomalyLog.stats());
    if (stats !== lastStats) {
      lastStats = stats;
      broadcast({ type: 'anomalyLog', anomalyLog: anomalyLog.view() });
    }
    const now = Date.now();
    updateStatus({ dataStale: now - lastRecordReceivedAt > staleMs });
    // the connection looks alive but no data has arrived for a while -> connect again
    const silentFor = now - Math.max(lastRecordReceivedAt, connectedAt);
    if (source.status === 'connected' && silentFor > watchdogMs) source.restart();
  }, 500);

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, LISTEN_HOST, resolveListen);
  });
  source.start();
  detector.start();

  return {
    port: server.address().port,
    address: server.address().address,
    history,
    status,
    detector,
    anomalyLog,
    detectionHistory,
    stop: async () => {
      clearInterval(timer);
      detector.stop();
      anomalyLog.saveNow();
      await source.stop();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

// started with `node src/server.js`
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const opcuaUrl = process.env.OPCUA_URL ?? DEFAULT_OPCUA_URL;
  const mlUrl = process.env.ML_URL ?? DEFAULT_ML_URL;
  // the list of allowed pages can be overridden, e.g. ALLOWED_ORIGINS=http://localhost:5181
  const allowedOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;
  const backend = await startBackend({ port, opcuaUrl, allowedOrigins, mlUrl });
  console.log(`Backend is running: http://${backend.address}:${backend.port} (WebSocket /ws), simulator ${opcuaUrl}, detection service ${mlUrl}`);
  console.log(`WebSocket allowed from pages: ${allowedOrigins.join(', ')}`);
  const shutdown = async () => {
    await backend.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
