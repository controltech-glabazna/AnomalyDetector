// Backend: OPC UA -> záznamy po sekundách -> historie 30 min -> WebSocket pro web.
// Spuštění: npm start   (proměnné prostředí PORT, OPCUA_URL, ALLOWED_ORIGINS)
// Poslouchá jen na 127.0.0.1 a WebSocket přijme jen ze stránky webu (kontrola hlavičky Origin).

import http from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { OpcuaSource } from './opcuaSource.js';
import { RecordAssembler } from './assembler.js';
import { History } from './history.js';
import { validateCommand } from './commands.js';
import { MEASURED_TAGS } from './tags.js';

export const DEFAULT_PORT = 3100;
export const DEFAULT_OPCUA_URL = 'opc.tcp://localhost:4860/UA/PumpSimulator';
export const LISTEN_HOST = '127.0.0.1'; // jen tento počítač, ne celá síť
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
 */
export async function startBackend({
  port = DEFAULT_PORT,
  opcuaUrl = DEFAULT_OPCUA_URL,
  allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
  staleMs = 3000,
  reconnectDelayMs = 2000,
  watchdogMs = 5000,
} = {}) {
  const history = new History();
  let lastWaveform = null;
  let lastRecordReceivedAt = 0; // kdy (podle hodin backendu) přišel poslední záznam
  let connectedAt = 0;

  const status = {
    opcua: 'disconnected', // connecting | connected | disconnected
    dataStale: true, // true = data nejsou aktuální
    lastRecordTime: null, // čas zdroje posledního záznamu (ms)
    detector: { state: 'untrained' }, // do bloku 3 vždy „Nenaučeno“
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
    send(ws, { type: 'snapshot', history: history.list(), waveform: lastWaveform, status });
    ws.on('message', async (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (message?.type !== 'command') return;
      const reply = (ok, error) => send(ws, { type: 'commandResult', id: message.id, tag: message.tag, ok, error });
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
    },
  });

  // --- OPC UA ---
  const source = new OpcuaSource({ url: opcuaUrl, reconnectDelayMs });
  source.on('measured', (key, value, time) => assembler.addMeasured(key, value, time));
  source.on('state', (key, value) => assembler.setState(key, value));
  source.on('status', (opcua) => {
    if (opcua === 'connected') connectedAt = Date.now();
    if (opcua !== 'connected') assembler.clearPending();
    updateStatus({ opcua });
  });

  // pravidelná kontrola: neúplné záznamy, neaktuální data a hlídač spojení
  const timer = setInterval(() => {
    assembler.flush();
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

  return {
    port: server.address().port,
    address: server.address().address,
    history,
    status,
    stop: async () => {
      clearInterval(timer);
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
  // seznam povolených stránek jde přepsat, např. ALLOWED_ORIGINS=http://localhost:5181
  const allowedOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;
  const backend = await startBackend({ port, opcuaUrl, allowedOrigins });
  console.log(`Backend běží: http://${backend.address}:${backend.port} (WebSocket /ws), simulátor ${opcuaUrl}`);
  console.log(`WebSocket povolen ze stránek: ${allowedOrigins.join(', ')}`);
  const shutdown = async () => {
    await backend.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
