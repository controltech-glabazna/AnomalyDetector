// Detector in the backend: only five quantities go to the service, a window with a gap or filled-in
// values leads to "Collecting data", training locks the faults.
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

// --- parts without the network ---

function records(n, { step = 1000, filledAt = -1, gapAt = -1 } = {}) {
  const out = [];
  let t = 1_000_000;
  for (let i = 0; i < n; i++) {
    if (i === gapAt) t += 5000;
    out.push({
      t,
      speed: 1500, pressure: 4, current: 14, temperature: 60, rms: 1.5, crest: 2.9,
      // tags from the Simulation folder and other fields that must not reach the detector
      faultActive: true, faultLevel: 80, faultType: 2, faultMode: 1, faultSeverity: 100, faultSpeedup: 10,
      programActive: true, running: true, speedSetpoint: 1500, filled: i === filledAt,
    });
    t += step;
  }
  return out;
}

test('only five quantities go to the service, nothing from the Simulation folder', () => {
  const payload = buildScorePayload(records(60));
  assert.deepEqual(Object.keys(payload).sort(), [...QUANTITIES].sort());
  for (const name of QUANTITIES) assert.equal(payload[name].length, 60);
  assert.ok(!JSON.stringify(payload).includes('fault'));
});

test('window: only 60 consecutive records, without gaps and without filled-in values', () => {
  assert.equal(isWindowValid(records(60)), true);
  assert.equal(isWindowValid(records(59)), false, 'the window is not full yet');
  assert.equal(isWindowValid(records(60, { gapAt: 30 })), false, 'seconds are missing');
  assert.equal(isWindowValid(records(60, { filledAt: 10 })), false, 'a record filled in with the last known value');
  assert.equal(isWindowValid(records(60, { step: 100 }), 100), true, 'accelerated test with 100 ms spacing');
});

// --- the whole chain with a fake detection service ---

const SIM_PORT = 4873;
const received = []; // what the service received at /score
let mlState = 'ready';
let trainStatus = 200; // a different status makes training fail
let fakeMl;
let fakeMlUrl;
let sim;
let backend;
let ws;
const messages = [];
const dataDir = mkdtempSync(join(tmpdir(), 'detector-test-'));

function startFakeMl(port = 0) {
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
          return json(200, { state: mlState, progress: { phase: 'training', fraction: 0.5, message: 'Training' }, error: null, model: { threshold: 0.2 } });
        }
        if (req.url === '/score') {
          received.push(JSON.parse(body));
          return json(200, { score: 0.01, threshold: 0.2, above: false, alarm: false, expected: {}, contributions: {}, zscore: {} });
        }
        if (req.url === '/reset') return json(200, { ok: true });
        if (req.url === '/train') {
          if (trainStatus !== 200) return json(trainStatus, { detail: 'test failure' });
          const { csv } = JSON.parse(body);
          if (!existsSync(join(dataDir, csv))) return json(400, { detail: 'CSV does not exist' });
          mlState = 'training';
          setTimeout(() => (mlState = 'ready'), 1500);
          return json(200, {});
        }
        json(404, {});
      });
    });
    fakeMl.listen(port, '127.0.0.1', () => {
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
  assert.fail(`timed out waiting for: ${what}`);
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
  await waitFor(() => lastStatus()?.opcua === 'connected', 10000, 'connection to the simulator');
});

after(async () => {
  ws?.close();
  await backend?.stop();
  await sim?.stop();
  fakeMl?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('until the window is full the state is Collecting data; then Monitoring, and only five quantities go to the service', async () => {
  await waitFor(() => lastStatus()?.detector?.state === 'collecting', 5000, 'state Collecting data');
  for (let i = 0; i < 75; i++) {
    sim.tick();
    await sleep(100);
  }
  await waitFor(() => received.length >= 5, 5000, 'windows in the service');
  assert.equal(lastStatus().detector.state, 'monitoring');
  for (const body of received) {
    assert.deepEqual(Object.keys(body).sort(), [...QUANTITIES].sort(), 'only five quantities');
    for (const name of QUANTITIES) assert.equal(body[name].length, 60);
  }
  assert.ok(messages.some((m) => m.type === 'detection'), 'the result goes to the web');
});

test('after a data outage the state is Collecting data again', async () => {
  await sleep(1500); // no steps -> a gap in the data
  sim.tick();
  await waitFor(() => lastStatus()?.detector?.state === 'collecting', 3000, 'Collecting data after a gap');
});

test('Learn: faults are turned off and locked, data is generated, then they are unlocked', async () => {
  // turn a manual fault on first, training must turn it off
  ws.send(JSON.stringify({ type: 'command', id: 1, tag: 'faultMode', value: 1 }));
  await waitFor(() => sim.model.faults.mode === 1, 3000, 'manual mode');

  ws.send(JSON.stringify({ type: 'train' }));
  await waitFor(() => lastStatus()?.detector?.faultsLocked === true, 3000, 'locked faults');
  assert.equal(sim.model.faults.mode, 0, 'faults off');

  ws.send(JSON.stringify({ type: 'command', id: 2, tag: 'faultMode', value: 2 }));
  await waitFor(() => messages.some((m) => m.type === 'commandResult' && m.id === 2), 3000, 'reply');
  const locked = messages.find((m) => m.type === 'commandResult' && m.id === 2);
  assert.equal(locked.ok, false);
  assert.match(locked.error, /locked/);

  await waitFor(() => lastStatus()?.detector?.state === 'training', 10000, 'state Training');
  await waitFor(() => lastStatus()?.detector?.faultsLocked === false, 20000, 'unlocked after training');
  assert.equal(lastStatus().detector.error, null);
  assert.ok(existsSync(join(dataDir, 'training', 'train_seed101_0.05h.csv')), 'training data generated');
});

test('an error is recognised by its code: an unreachable service clears by itself, failed training stays', async () => {
  const port = fakeMl.address().port;
  const stopFakeMl = () =>
    new Promise((r) => {
      fakeMl.close(r);
      fakeMl.closeAllConnections();
    });
  await stopFakeMl();
  await waitFor(() => lastStatus()?.detector?.errorCode === 'SERVICE_UNREACHABLE', 5000, 'service unreachable');
  assert.equal(lastStatus().detector.state, 'error');

  await startFakeMl(port);
  await waitFor(() => lastStatus()?.detector?.errorCode === null, 5000, 'error cleared');
  assert.equal(lastStatus().detector.error, null);

  trainStatus = 500;
  ws.send(JSON.stringify({ type: 'train' }));
  await waitFor(() => lastStatus()?.detector?.errorCode === 'TRAINING_FAILED', 20000, 'failed training');
  await sleep(600); // several /status checks (every 200 ms)
  assert.equal(lastStatus().detector.errorCode, 'TRAINING_FAILED');
});
