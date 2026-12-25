// Detektor v backendu: do služby jde jen pět veličin, okno s mezerou nebo doplněnými
// hodnotami vede na „Sbírám data“, učení zamkne poruchy.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { buildScorePayload, isWindowValid, QUANTITIES } from '../src/detector.js';
import { startServer } from '../../simulator/src/server.js';
import { startBackend } from '../src/server.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- části bez sítě ---

function records(n, { step = 1000, filledAt = -1, gapAt = -1 } = {}) {
  const out = [];
  let t = 1_000_000;
  for (let i = 0; i < n; i++) {
    if (i === gapAt) t += 5000;
    out.push({
      t,
      speed: 1500, pressure: 4, current: 14, temperature: 60, rms: 1.5, crest: 2.9,
      // tagy ze složky Simulation a další pole, která do sítě nesmí
      faultActive: true, faultLevel: 80, faultType: 2, faultMode: 1, faultSeverity: 100, faultSpeedup: 10,
      programActive: true, running: true, speedSetpoint: 1500, filled: i === filledAt,
    });
    t += step;
  }
  return out;
}

test('do služby jde jen pět veličin, nic ze složky Simulation', () => {
  const payload = buildScorePayload(records(60));
  assert.deepEqual(Object.keys(payload).sort(), [...QUANTITIES].sort());
  for (const name of QUANTITIES) assert.equal(payload[name].length, 60);
  assert.ok(!JSON.stringify(payload).includes('fault'));
});

test('okno: jen 60 záznamů po sobě, bez mezer a bez doplněných hodnot', () => {
  assert.equal(isWindowValid(records(60)), true);
  assert.equal(isWindowValid(records(59)), false, 'okno se ještě neplnilo');
  assert.equal(isWindowValid(records(60, { gapAt: 30 })), false, 'chybí sekundy');
  assert.equal(isWindowValid(records(60, { filledAt: 10 })), false, 'záznam doplněný poslední známou hodnotou');
  assert.equal(isWindowValid(records(60, { step: 100 }), 100), true, 'zrychlený test s rozestupem 100 ms');
});

// --- celý řetězec s falešnou službou sítě ---

const SIM_PORT = 4873;
const received = []; // co služba dostala na /score
let mlState = 'ready';
let fakeMl;
let fakeMlUrl;
let sim;
let backend;
let ws;
const messages = [];
const dataDir = mkdtempSync(join(tmpdir(), 'detector-test-'));

function startFakeMl() {
  return new Promise((resolve) => {
    fakeMl = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const json = (status, data) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(data));
        };
        if (req.url === '/status') {
          return json(200, { state: mlState, progress: { phase: 'training', fraction: 0.5, message: 'Učení' }, error: null, model: { threshold: 0.2 } });
        }
        if (req.url === '/score') {
          received.push(JSON.parse(body));
          return json(200, { score: 0.01, threshold: 0.2, above: false, alarm: false, expected: {}, contributions: {}, zscore: {} });
        }
        if (req.url === '/reset') return json(200, { ok: true });
        if (req.url === '/train') {
          const { csv } = JSON.parse(body);
          if (!existsSync(join(dataDir, csv))) return json(400, { detail: 'CSV neexistuje' });
          mlState = 'training';
          setTimeout(() => (mlState = 'ready'), 1500);
          return json(200, {});
        }
        json(404, {});
      });
    });
    fakeMl.listen(0, '127.0.0.1', () => {
      fakeMlUrl = `http://127.0.0.1:${fakeMl.address().port}`;
      resolve();
    });
  });
}

const lastStatus = () => messages.filter((m) => m.type === 'status' || m.type === 'snapshot').at(-1)?.status;
async function waitFor(condition, timeoutMs, what) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (condition()) return;
    await sleep(50);
  }
  assert.fail(`nedočkal jsem se: ${what}`);
}

before(async () => {
  await startFakeMl();
  sim = await startServer({ port: SIM_PORT, seed: 1, tickMs: 0 });
  backend = await startBackend({
    port: 0,
    opcuaUrl: `opc.tcp://localhost:${SIM_PORT}/UA/PumpSimulator`,
    mlUrl: fakeMlUrl,
    reconnectDelayMs: 500,
    watchdogMs: 60000,
    detectorOptions: { intervalMs: 100, dataDir, trainingHours: 0.05, pollMs: 200 },
  });
  ws = new WebSocket(`ws://127.0.0.1:${backend.port}/ws`);
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
  await new Promise((r) => ws.once('open', r));
  await waitFor(() => lastStatus()?.opcua === 'connected', 10000, 'připojení k simulátoru');
});

after(async () => {
  ws?.close();
  await backend?.stop();
  await sim?.stop();
  fakeMl?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('než se okno naplní, stav je Sbírám data; pak Hlídání a do služby jde jen pět veličin', async () => {
  await waitFor(() => lastStatus()?.detector?.state === 'collecting', 5000, 'stav Sbírám data');
  for (let i = 0; i < 75; i++) {
    sim.tick();
    await sleep(100);
  }
  await waitFor(() => received.length >= 5, 5000, 'okna ve službě');
  assert.equal(lastStatus().detector.state, 'monitoring');
  for (const body of received) {
    assert.deepEqual(Object.keys(body).sort(), [...QUANTITIES].sort(), 'jen pět veličin');
    for (const name of QUANTITIES) assert.equal(body[name].length, 60);
  }
  assert.ok(messages.some((m) => m.type === 'detection'), 'výsledek jde na web');
});

test('po výpadku dat je stav znovu Sbírám data', async () => {
  await sleep(1500); // žádné kroky -> mezera v datech
  sim.tick();
  await waitFor(() => lastStatus()?.detector?.state === 'collecting', 3000, 'Sbírám data po mezeře');
});

test('Naučit: poruchy se vypnou a zamknou, vygenerují se data, pak se odemknou', async () => {
  // nejdřív zapnout ruční poruchu, učení ji musí vypnout
  ws.send(JSON.stringify({ type: 'command', id: 1, tag: 'faultMode', value: 1 }));
  await waitFor(() => sim.model.faults.mode === 1, 3000, 'režim ručně');

  ws.send(JSON.stringify({ type: 'train' }));
  await waitFor(() => lastStatus()?.detector?.faultsLocked === true, 3000, 'zamčené poruchy');
  assert.equal(sim.model.faults.mode, 0, 'poruchy vypnuté');

  ws.send(JSON.stringify({ type: 'command', id: 2, tag: 'faultMode', value: 2 }));
  await waitFor(() => messages.some((m) => m.type === 'commandResult' && m.id === 2), 3000, 'odpověď');
  const locked = messages.find((m) => m.type === 'commandResult' && m.id === 2);
  assert.equal(locked.ok, false);
  assert.match(locked.error, /zamčené/);

  await waitFor(() => lastStatus()?.detector?.state === 'training', 10000, 'stav Učení');
  await waitFor(() => lastStatus()?.detector?.faultsLocked === false, 20000, 'odemčení po učení');
  assert.equal(lastStatus().detector.error, null);
  assert.ok(existsSync(join(dataDir, 'training', 'train_seed101_0.05h.csv')), 'data pro učení vygenerovaná');
});
