// The whole chain: simulator (OPC UA) -> backend -> WebSocket client.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer } from '../../simulator/src/server.js';
import { startBackend } from '../src/server.js';

const SIM_PORT = 4872; // a different port than the usual simulator
const SIM_URL = `opc.tcp://localhost:${SIM_PORT}/UA/PumpSimulator`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let sim;
let backend;
let ws;
const messages = [];

/** Waits until the condition holds (or the time runs out). */
async function waitFor(condition, timeoutMs, what) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (condition()) return;
    await sleep(50);
  }
  assert.fail(`timed out waiting for: ${what}`);
}
const records = () => messages.filter((m) => m.type === 'record').map((m) => m.record);
const lastStatus = () => messages.filter((m) => m.type === 'status' || m.type === 'snapshot').at(-1)?.status;

let commandId = 0;
async function command(tag, value) {
  const id = ++commandId;
  ws.send(JSON.stringify({ type: 'command', id, tag, value }));
  await waitFor(() => messages.some((m) => m.type === 'commandResult' && m.id === id), 5000, `reply to ${tag}`);
  return messages.find((m) => m.type === 'commandResult' && m.id === id);
}

before(async () => {
  sim = await startServer({ port: SIM_PORT, seed: 1, tickMs: 0 }); // we call the steps ourselves
  backend = await startBackend({ port: 0, anomalyLogFile: null, opcuaUrl: SIM_URL, reconnectDelayMs: 500, watchdogMs: 60000 });
  ws = new WebSocket(`ws://localhost:${backend.port}/ws`);
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
  await new Promise((r) => ws.once('open', r));
  await waitFor(() => lastStatus()?.opcua === 'connected', 10000, 'connection to the simulator');
});

after(async () => {
  ws?.close();
  await backend?.stop();
  await sim?.stop();
});

test('a new browser gets a snapshot with the state', () => {
  const snapshot = messages.find((m) => m.type === 'snapshot');
  assert.ok(snapshot);
  assert.ok(Array.isArray(snapshot.history));
  assert.ok(snapshot.status.detector.state, 'the detector state is in the snapshot');
});

test('60 simulator steps = 60 records, none missing or repeated', async () => {
  await sleep(1000); // the initial subscription values have arrived by now
  const before = records().length;
  const fromTime = Date.now();
  for (let i = 0; i < 60; i++) {
    sim.tick();
    await sleep(100); // 10× faster than the real 1 s step
  }
  await waitFor(() => records().length - before >= 60, 5000, '60 records');
  await sleep(1000); // in case something extra arrives
  const fresh = records().slice(before);
  assert.equal(fresh.length, 60);
  const times = fresh.map((r) => r.t);
  assert.equal(new Set(times).size, 60, 'each time only once');
  for (let i = 1; i < times.length; i++) assert.ok(times[i] > times[i - 1], 'ascending');
  assert.ok(times[0] >= fromTime - 50);
  // the record matches the simulator: the last values agree with the model
  const last = fresh.at(-1);
  assert.equal(last.temperature, sim.model.measured.temperature);
  assert.ok(typeof last.rms === 'number' && last.rms > 0);
  assert.ok(last.crest === null || last.crest > 1);
  assert.equal(backend.history.list().length >= 60, true);
});

test('commands: written to the simulator when in range, rejected when out of range', async () => {
  let result = await command('speedSetpoint', 2000);
  assert.equal(result.ok, false);
  assert.match(result.error, /between 0 and 1800/);

  result = await command('speedSetpoint', 1200);
  assert.equal(result.ok, true);
  assert.equal(sim.model.speedSetpoint, 1200);

  result = await command('running', true);
  assert.equal(result.ok, true);
  assert.equal(sim.model.running, true);

  result = await command('faultType', 2);
  assert.equal(result.ok, false, 'fault type outside manual mode');

  assert.equal((await command('faultMode', 1)).ok, true);
  // the backend learns about the mode change from the subscription; it shows in the next records
  for (let i = 0; i < 30 && records().at(-1)?.faultMode !== 1; i++) {
    sim.tick();
    await sleep(100);
  }
  assert.equal(records().at(-1).faultMode, 1);
  assert.equal((await command('faultType', 3)).ok, true);
  assert.equal(sim.model.faults.type, 3);
});

test('after a simulator restart data recovers by itself, without a new browser connection', async () => {
  await sim.stop();
  await waitFor(() => lastStatus()?.opcua !== 'connected', 10000, 'outage reported');
  await waitFor(() => lastStatus()?.dataStale === true, 10000, 'data out of date');

  sim = await startServer({ port: SIM_PORT, seed: 2, tickMs: 200 });
  const before = records().length;
  await waitFor(() => lastStatus()?.opcua === 'connected', 15000, 'reconnection');
  await waitFor(() => records().length > before + 5, 10000, 'new records');
  assert.equal(lastStatus().dataStale, false);
  assert.equal(ws.readyState, WebSocket.OPEN, 'the browser stayed connected');
});
