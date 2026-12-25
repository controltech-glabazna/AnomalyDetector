// Backend: OPC UA -> záznamy po sekundách -> historie 30 min -> WebSocket pro web.
// Spuštění: npm start   (proměnné prostředí PORT, OPCUA_URL, ML_URL, ALLOWED_ORIGINS)
// Poslouchá jen na 127.0.0.1 a WebSocket přijme jen ze stránky webu (kontrola hlavičky Origin).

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
export const LISTEN_HOST = '127.0.0.1'; // jen tento počítač, ne celá síť
export const DEFAULT_ML_URL = 'http://127.0.0.1:8100'; // služba neuronové sítě
// stránky, ze kterých smí prohlížeč otevřít WebSocket (web na portu 5180)
export const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:5180', 'http://127.0.0.1:5180'];

/**
 * Smí se WebSocket připojit? Prohlížeč posílá hlavičku Origin s adresou stránky,
 * ze které spojení otevírá. Cizí stránka tak nemůže ovládat stroj přes prohlížeč uživatele.
 * Programy mimo prohlížeč (testy, nástroje) Origin neposílají a jsou povolené,
 * na backend se ale dostanou jen z tohoto počítače.
 */
export function isOriginAllowed(origin, allowedOrigins) {
  if (!origin) return true;
  return allowedOrigins.includes(origin);
}

// srozumitelné texty k chybám zápisu z OPC UA
const WRITE_ERRORS = {
  BadOutOfRange: 'Hodnota je mimo povolený rozsah',
  BadInvalidState: 'Teď to nejde (typ poruchy jen v režimu Ručně)',
  BadTypeMismatch: 'Špatný typ hodnoty',
  NotConnected: 'Simulátor není připojený',
};

/** Kmitání pro web: obyčejné array zaokrouhlené na tisíciny (menší JSON). */
function waveformToJson(t, samples) {
  return { t, samples: Array.from(samples, (x) => Math.round(x * 1000) / 1000) };
}

/**
 * @param {object} [options]
 * @param {number} [options.port] 0 = libovolný volný port (testy)
 * @param {string} [options.opcuaUrl]
 * @param {number} [options.staleMs] po jaké době bez záznamu jsou data neaktuální
 * @param {number} [options.reconnectDelayMs]
 * @param {number} [options.watchdogMs] po jaké době bez dat se spojení naváže znovu
 * @param {string[]} [options.allowedOrigins] stránky, ze kterých smí prohlížeč otevřít WebSocket
 * @param {string} [options.mlUrl] adresa služby neuronové sítě
 * @param {object} [options.detectorOptions] volby detektoru pro testy (intervalMs, dataDir, trainingHours, pollMs)
 * @param {string|null} [options.anomalyLogFile] soubor se seznamem anomálií (null = neukládat, testy)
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
  const detectionHistory = new History(); // výsledky detektoru za 30 min (graf skóre a odhadů)
  let lastWaveform = null;
  let lastRecordReceivedAt = 0; // kdy (podle hodin backendu) přišel poslední záznam
  let connectedAt = 0;

  const status = {
    opcua: 'disconnected', // connecting | connected | disconnected
    dataStale: true, // true = data nejsou aktuální
    lastRecordTime: null, // čas zdroje posledního záznamu (ms)
    detector: null, // stav detektoru (doplní se níž)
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
    // spojení z cizí stránky odmítne už při navazování (HTTP 403)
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
    // nový prohlížeč dostane celou historii, poslední kmitání a stav
    send(ws, {
      type: 'snapshot',
      history: history.list(),
      waveform: lastWaveform,
      status,
      detection: detector.lastResult,
      detectionHistory: detectionHistory.list(),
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
        // „Nová ukázka“: vyčistit seznam anomálií, srovnání i grafy detektoru; model zůstává
        const archived = anomalyLog.reset();
        detectionHistory.records.length = 0;
        detector.lastResult = null;
        broadcast({ type: 'demoReset', anomalyLog: anomalyLog.view(), archived: archived ? archived.split(/[\\/]/).pop() : null });
        return;
      }
      if (message?.type === 'train') {
        const result = detector.train();
        send(ws, { type: 'trainResult', ok: result.ok, error: result.error });
        return;
      }
      if (message?.type !== 'command') return;
      const reply = (ok, error) => send(ws, { type: 'commandResult', id: message.id, tag: message.tag, ok, error });
      // během učení jsou poruchy zamčené
      if (detector.faultsLocked && String(message.tag).startsWith('fault')) {
        return reply(false, 'Poruchy jsou během učení zamčené');
      }
      const check = validateCommand(message, assembler.state);
      if (!check.ok) return reply(false, check.error);
      const result = await source.write(check.tag, check.value);
      reply(result.ok, result.ok ? undefined : (WRITE_ERRORS[result.status] ?? `Zápis selhal (${result.status})`));
    });
  });

  // --- záznamy ---
  const assembler = new RecordAssembler({
    measuredKeys: MEASURED_TAGS.map((tag) => tag.key),
    onRecord: (record, waveform) => {
      history.push(record);
      lastWaveform = waveformToJson(record.t, waveform);
      lastRecordReceivedAt = Date.now();
      updateStatus({ dataStale: false, lastRecordTime: record.t });
      broadcast({ type: 'record', record, waveform: lastWaveform });
      anomalyLog.onRecord(record); // skutečné poruchy jen k vyhodnocení
      detector.onRecord();
    },
  });

  // --- OPC UA ---
  const source = new OpcuaSource({ url: opcuaUrl, reconnectDelayMs });

  // --- detektor (služba neuronové sítě) ---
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

  // --- seznam anomálií a skutečných poruch (soubor v data/) ---
  const anomalyLog = new AnomalyLog({
    file: anomalyLogFile,
    onChange: () => broadcast({ type: 'anomalyLog', anomalyLog: anomalyLog.view() }),
  });
  source.on('measured', (key, value, time) => assembler.addMeasured(key, value, time));
  source.on('state', (key, value) => assembler.setState(key, value));
  source.on('status', (opcua) => {
    if (opcua === 'connected') connectedAt = Date.now();
    if (opcua !== 'connected') assembler.clearPending();
    updateStatus({ opcua });
  });

  // pravidelná kontrola: neúplné záznamy, neaktuální data a hlídač spojení
  let lastStats = '';
  const timer = setInterval(() => {
    assembler.flush();
    // statistika závisí i na čase (porucha se do „x z n“ započítá 60 s po konci), proto se kontroluje průběžně
    const stats = JSON.stringify(anomalyLog.stats());
    if (stats !== lastStats) {
      lastStats = stats;
      broadcast({ type: 'anomalyLog', anomalyLog: anomalyLog.view() });
    }
    const now = Date.now();
    updateStatus({ dataStale: now - lastRecordReceivedAt > staleMs });
    // spojení se tváří živé, ale chvíli nechodí data -> navázat znovu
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

// spuštění příkazem `node src/server.js`
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const opcuaUrl = process.env.OPCUA_URL ?? DEFAULT_OPCUA_URL;
  const mlUrl = process.env.ML_URL ?? DEFAULT_ML_URL;
  // seznam povolených stránek jde přepsat, např. ALLOWED_ORIGINS=http://localhost:5181
  const allowedOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;
  const backend = await startBackend({ port, opcuaUrl, allowedOrigins, mlUrl });
  console.log(`Backend běží: http://${backend.address}:${backend.port} (WebSocket /ws), simulátor ${opcuaUrl}, síť ${mlUrl}`);
  console.log(`WebSocket povolen ze stránek: ${allowedOrigins.join(', ')}`);
  const shutdown = async () => {
    await backend.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
