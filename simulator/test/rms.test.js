// Test sdíleného výpočtu RMS (shared/signal.js), který používá generátor i backend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rms } from '../../shared/signal.js';

test('RMS prázdného vstupu je 0', () => {
  assert.equal(rms([]), 0);
  assert.equal(rms(new Float32Array(0)), 0);
});

test('RMS konstanty je její absolutní hodnota', () => {
  assert.equal(rms([3, 3, 3]), 3);
  assert.equal(rms([-2, -2]), 2);
});

test('RMS ručně spočítaného příkladu', () => {
  // sqrt((9 + 16) / 2)
  assert.equal(rms([3, 4]), Math.sqrt(12.5));
});

test('RMS sinusu s amplitudou A je A / √2', () => {
  const samples = new Float32Array(2048);
  for (let i = 0; i < samples.length; i++) samples[i] = 2 * Math.sin((2 * Math.PI * 25 * i) / 2048);
  assert.ok(Math.abs(rms(samples) - 2 / Math.SQRT2) < 1e-6);
});

test('array a Float32Array se stejnými hodnotami dají stejné RMS', () => {
  const values = [0.5, -1.25, 2, 0.75];
  assert.equal(rms(values), rms(Float32Array.from(values)));
});
