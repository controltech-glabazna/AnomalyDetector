// Bezpečnost backendu: poslouchá jen na 127.0.0.1 a WebSocket odmítne cizí webové stránky.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import WebSocket from 'ws';
import { startBackend, isOriginAllowed, DEFAULT_ALLOWED_ORIGINS } from '../src/server.js';

let backend;

before(async () => {
  // simulátor neběží, na spojení s ním tady nezáleží
  backend = await startBackend({ port: 0, anomalyLogFile: null, opcuaUrl: 'opc.tcp://127.0.0.1:4879/UA/PumpSimulator', reconnectDelayMs: 60000 });
});

after(async () => {
  await backend?.stop();
});

/** Zkusí otevřít WebSocket s danou hlavičkou Origin. Vrátí 'open' nebo HTTP kód odmítnutí. */
function tryConnect(origin) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${backend.port}/ws`, origin ? { origin } : {});
    ws.once('open', () => {
      ws.close();
      resolve('open');
    });
    ws.once('unexpected-response', (req, res) => resolve(res.statusCode));
    ws.once('error', () => {});
  });
}

/** Adresy tohoto počítače v síti (ne 127.0.0.1). */
function networkAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
}

test('backend poslouchá jen na 127.0.0.1', () => {
  assert.equal(backend.address, '127.0.0.1');
});

test('z adresy počítače v síti se na backend připojit nejde', async (t) => {
  const addresses = networkAddresses();
  if (addresses.length === 0) return t.skip('počítač nemá síťovou adresu');
  for (const address of addresses) {
    const result = await new Promise((resolve) => {
      const socket = net.connect({ host: address, port: backend.port, timeout: 2000 });
      socket.once('connect', () => {
        socket.destroy();
        resolve('připojeno');
      });
      socket.once('error', (error) => resolve(error.code));
      socket.once('timeout', () => {
        socket.destroy();
        resolve('timeout');
      });
    });
    assert.notEqual(result, 'připojeno', `${address}:${backend.port} nesmí přijmout spojení`);
  }
});

test('WebSocket ze stránky webu projde', async () => {
  assert.equal(await tryConnect('http://localhost:5180'), 'open');
  assert.equal(await tryConnect('http://127.0.0.1:5180'), 'open');
});

test('WebSocket z cizí webové stránky je odmítnut', async () => {
  assert.equal(await tryConnect('http://evil.example'), 403);
  assert.equal(await tryConnect('https://localhost.evil.example:5180'), 403);
  assert.equal(await tryConnect('http://localhost:8080'), 403, 'jiná stránka na tomto počítači');
  assert.equal(await tryConnect('null'), 403, 'stránka otevřená ze souboru');
});

test('program mimo prohlížeč (bez hlavičky Origin) se připojí', async () => {
  assert.equal(await tryConnect(null), 'open');
});

test('kontrola Origin: jen přesná shoda s povolenou stránkou', () => {
  assert.equal(isOriginAllowed('http://localhost:5180', DEFAULT_ALLOWED_ORIGINS), true);
  assert.equal(isOriginAllowed('http://localhost:5180/', DEFAULT_ALLOWED_ORIGINS), false);
  assert.equal(isOriginAllowed('http://LOCALHOST:5180.evil', DEFAULT_ALLOWED_ORIGINS), false);
  assert.equal(isOriginAllowed(undefined, DEFAULT_ALLOWED_ORIGINS), true);
});
