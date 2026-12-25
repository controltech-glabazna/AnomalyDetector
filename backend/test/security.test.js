// Backend security: it listens only on 127.0.0.1 and the WebSocket refuses foreign web pages.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import WebSocket from 'ws';
import { startBackend, isOriginAllowed, DEFAULT_ALLOWED_ORIGINS } from '../src/server.js';

let backend;

before(async () => {
  // the simulator is not running, the connection to it does not matter here
  backend = await startBackend({ port: 0, anomalyLogFile: null, opcuaUrl: 'opc.tcp://127.0.0.1:4879/UA/PumpSimulator', reconnectDelayMs: 60000 });
});

after(async () => {
  await backend?.stop();
});

/** Tries to open a WebSocket with the given Origin header. Returns 'open' or the HTTP refusal code. */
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

/** Network addresses of this computer (not 127.0.0.1). */
function networkAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
}

test('the backend listens only on 127.0.0.1', () => {
  assert.equal(backend.address, '127.0.0.1');
});

test('the backend cannot be reached through the network address of the computer', async (t) => {
  const addresses = networkAddresses();
  if (addresses.length === 0) return t.skip('the computer has no network address');
  for (const address of addresses) {
    const result = await new Promise((resolve) => {
      const socket = net.connect({ host: address, port: backend.port, timeout: 2000 });
      socket.once('connect', () => {
        socket.destroy();
        resolve('connected');
      });
      socket.once('error', (error) => resolve(error.code));
      socket.once('timeout', () => {
        socket.destroy();
        resolve('timeout');
      });
    });
    assert.notEqual(result, 'connected', `${address}:${backend.port} must not accept a connection`);
  }
});

test('a WebSocket from the web page passes', async () => {
  assert.equal(await tryConnect('http://localhost:5180'), 'open');
  assert.equal(await tryConnect('http://127.0.0.1:5180'), 'open');
});

test('a WebSocket from a foreign web page is refused', async () => {
  assert.equal(await tryConnect('http://evil.example'), 403);
  assert.equal(await tryConnect('https://localhost.evil.example:5180'), 403);
  assert.equal(await tryConnect('http://localhost:8080'), 403, 'another page on this computer');
  assert.equal(await tryConnect('null'), 403, 'a page opened from a file');
});

test('a program outside a browser (without an Origin header) connects', async () => {
  assert.equal(await tryConnect(null), 'open');
});

test('Origin check: only an exact match with an allowed page', () => {
  assert.equal(isOriginAllowed('http://localhost:5180', DEFAULT_ALLOWED_ORIGINS), true);
  assert.equal(isOriginAllowed('http://localhost:5180/', DEFAULT_ALLOWED_ORIGINS), false);
  assert.equal(isOriginAllowed('http://LOCALHOST:5180.evil', DEFAULT_ALLOWED_ORIGINS), false);
  assert.equal(isOriginAllowed(undefined, DEFAULT_ALLOWED_ORIGINS), true);
});
