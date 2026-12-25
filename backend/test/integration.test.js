// Celý řetězec: simulátor (OPC UA) -> backend -> WebSocket klient.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer } from '../../simulator/src/server.js';
import { startBackend } from '../src/server.js';

const SIM_PORT = 4872; // jiný port než běžný simulátor
const SIM_URL = `opc.tcp://localhost:${SIM_PORT}/UA/PumpSimulator`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let sim;
let backend;
let ws;
const messages = [];

/** Počká, až platí podmínka (nebo vyprší čas). */
async function waitFor(condition, timeoutMs, what) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (condition()) return;
    await sleep(50);
  }
  assert.fail(`nedočkal jsem se: ${what}`);
}
const records = () => messages.filter((m) => m.type === 'record').map((m) => m.record);
const lastStatus = () => messages.filter((m) => m.type === 'status' || m.type === 'snapshot').at(-1)?.status;

let commandId = 0;
async function command(tag, value) {
  const id = ++commandId;
  ws.send(JSON.stringify({ type: 'command', id, tag, value }));
  await waitFor(() => messages.some((m) => m.type === 'commandResult' && m.id === id), 5000, `odpověď na ${tag}`);
  return messages.find((m) => m.type === 'commandResult' && m.id === id);
}

before(async () => {
  sim = await startServer({ port: SIM_PORT, seed: 1, tickMs: 0 }); // kroky voláme sami
  backend = await startBackend({ port: 0, anomalyLogFile: null, opcuaUrl: SIM_URL, reconnectDelayMs: 500, watchdogMs: 60000 });
  ws = new WebSocket(`ws://localhost:${backend.port}/ws`);
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
  await new Promise((r) => ws.once('open', r));
  await waitFor(() => lastStatus()?.opcua === 'connected', 10000, 'připojení k simulátoru');
});

after(async () => {
  ws?.close();
  await backend?.stop();
  await sim?.stop();
});

test('nový prohlížeč dostane snapshot se stavem', () => {
  const snapshot = messages.find((m) => m.type === 'snapshot');
  assert.ok(snapshot);
  assert.ok(Array.isArray(snapshot.history));
  assert.ok(snapshot.status.detector.state, 'stav detektoru je v snapshotu');
});

test('60 kroků simulátoru = 60 záznamů, žádný chybí ani se neopakuje', async () => {
  await sleep(1000); // počáteční hodnoty odběru už dorazily
  const before = records().length;
  const fromTime = Date.now();
  for (let i = 0; i < 60; i++) {
    sim.tick();
    await sleep(100); // 10× rychleji než skutečný krok 1 s
  }
  await waitFor(() => records().length - before >= 60, 5000, '60 záznamů');
  await sleep(1000); // kdyby přišlo něco navíc
  const fresh = records().slice(before);
  assert.equal(fresh.length, 60);
  const times = fresh.map((r) => r.t);
  assert.equal(new Set(times).size, 60, 'každý čas jen jednou');
  for (let i = 1; i < times.length; i++) assert.ok(times[i] > times[i - 1], 'vzestupně');
  assert.ok(times[0] >= fromTime - 50);
  // záznam odpovídá simulátoru: poslední hodnoty sedí s modelem
  const last = fresh.at(-1);
  assert.equal(last.temperature, sim.model.measured.temperature);
  assert.ok(typeof last.rms === 'number' && last.rms > 0);
  assert.ok(last.crest === null || last.crest > 1);
  assert.equal(backend.history.list().length >= 60, true);
});

test('povely: v rozsahu se zapíšou do simulátoru, mimo rozsah jsou odmítnuty', async () => {
  let result = await command('speedSetpoint', 2000);
  assert.equal(result.ok, false);
  assert.match(result.error, /od 0 do 1800/);

  result = await command('speedSetpoint', 1200);
  assert.equal(result.ok, true);
  assert.equal(sim.model.speedSetpoint, 1200);

  result = await command('running', true);
  assert.equal(result.ok, true);
  assert.equal(sim.model.running, true);

  result = await command('faultType', 2);
  assert.equal(result.ok, false, 'typ poruchy mimo režim ručně');

  assert.equal((await command('faultMode', 1)).ok, true);
  // backend se o změně režimu dozví z odběru; projeví se v dalších záznamech
  for (let i = 0; i < 30 && records().at(-1)?.faultMode !== 1; i++) {
    sim.tick();
    await sleep(100);
  }
  assert.equal(records().at(-1).faultMode, 1);
  assert.equal((await command('faultType', 3)).ok, true);
  assert.equal(sim.model.faults.type, 3);
});

test('po restartu simulátoru se data obnoví sama, bez nového připojení prohlížeče', async () => {
  await sim.stop();
  await waitFor(() => lastStatus()?.opcua !== 'connected', 10000, 'hlášení výpadku');
  await waitFor(() => lastStatus()?.dataStale === true, 10000, 'data neaktuální');

  sim = await startServer({ port: SIM_PORT, seed: 2, tickMs: 200 });
  const before = records().length;
  await waitFor(() => lastStatus()?.opcua === 'connected', 15000, 'znovupřipojení');
  await waitFor(() => records().length > before + 5, 10000, 'nové záznamy');
  assert.equal(lastStatus().dataStale, false);
  assert.equal(ws.readyState, WebSocket.OPEN, 'prohlížeč zůstal připojený');
});
