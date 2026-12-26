// List of anomalies: classification of alarms (fault, after repair, lingering, false alarm),
// covered fault, counting of "x of n" and "New demo".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnomalyLog } from '../src/anomalyLog.js';

const S = 1000; // one second in ms

/** Helper: simulates records and detector results second by second. */
function makeLog() {
  let clock = 0; // simulated clock (ms)
  const log = new AnomalyLog({ file: null, now: () => clock });
  let net = false;
  let z = false;
  let fault = { active: false, type: 0 };
  const run = (from, to) => {
    for (let t = from; t <= to; t++) {
      clock = t * S;
      log.onRecord({ t: t * S, faultActive: fault.active, faultType: fault.type });
      log.onDetection(t * S, { net, zscore: z }, { score: net ? 5 : 0.3, contributions: { rms: 1 }, details: {} });
    }
  };
  return {
    log,
    run,
    setNet: (v) => (net = v),
    setZ: (v) => (z = v),
    setFault: (type) => (fault = { active: type > 0, type }),
  };
}

test('an alarm during a fault = a real fault with a delay', () => {
  const m = makeLog();
  m.run(0, 99);
  m.setFault(2);
  m.run(100, 129);
  m.setNet(true);
  m.run(130, 200);
  const a = m.log.log.anomalies[0];
  assert.equal(a.outcome.kind, 'fault');
  assert.equal(a.outcome.faultType, 2);
  assert.equal(a.outcome.delay, 30 * S);
  assert.equal(m.log.stats().net.detected, 1);
});

test('an alarm keeps the order of quantities from the moment with the highest score', () => {
  const log = new AnomalyLog({ file: null, now: () => 0 });
  const on = { net: true, zscore: false };
  log.onDetection(1 * S, on, { score: 2, contributions: {}, order: ['speed', 'rms'], details: {} });
  log.onDetection(2 * S, on, { score: 5, contributions: {}, order: ['rms', 'speed'], details: {} });
  log.onDetection(3 * S, on, { score: 3, contributions: {}, order: ['speed', 'rms'], details: {} });
  assert.deepEqual(log.log.anomalies[0].peak.order, ['rms', 'speed']);
});

test('alarm after repair, lingering and false alarm', () => {
  const m = makeLog();
  m.setFault(3);
  m.run(0, 99);
  m.setFault(0);
  m.run(100, 129);
  m.setNet(true); // 30 s after the end of the fault -> after repair
  m.run(130, 140);
  m.setNet(false);
  m.run(141, 400);
  m.setNet(true); // 5 min after the end -> lingering
  m.run(401, 410);
  m.setNet(false);
  m.run(411, 2000);
  m.setNet(true); // long after the fault -> false alarm
  m.run(2001, 2010);
  const kinds = m.log.log.anomalies.map((a) => a.outcome.kind);
  assert.deepEqual(kinds, ['afterRepair', 'lingering', 'false']);
  const stats = m.log.stats().net;
  assert.equal(stats.false, 1);
  assert.equal(stats.lingering, 1);
  assert.equal(stats.detected, 0);
  assert.equal(stats.faultsCounted, 1, 'an uncaught fault counts after the limit');
});

test('a running uncaught fault is not counted in x of n until 60 s after its end', () => {
  const m = makeLog();
  m.setFault(4);
  m.run(0, 100);
  assert.equal(m.log.stats().net.faultsCounted, 0, 'the fault is running');
  m.setFault(0);
  m.run(101, 150);
  assert.equal(m.log.stats().net.faultsCounted, 0, 'the 60 s limit is still running');
  m.run(151, 170);
  assert.equal(m.log.stats().net.faultsCounted, 1, 'after the limit it is missed');
  assert.equal(m.log.stats().net.detected, 0);
});

test('a caught fault counts at once, even while it is still running', () => {
  const m = makeLog();
  m.setFault(2);
  m.run(0, 20);
  m.setNet(true);
  m.run(21, 40);
  const stats = m.log.stats().net;
  assert.equal(stats.faultsCounted, 1);
  assert.equal(stats.detected, 1);
  assert.equal(stats.medianDelayMs, 21 * S);
});

test('a fault that starts during a running alarm is covered and not counted in the success rate', () => {
  const m = makeLog();
  m.setNet(true);
  m.run(0, 10);
  m.setFault(3);
  m.run(11, 100);
  m.setFault(0);
  m.setNet(false);
  m.run(101, 300);
  const fault = m.log.log.faults[0];
  assert.equal(fault.covered.net, true);
  assert.equal(fault.covered.zscore, false);
  const stats = m.log.stats();
  assert.equal(stats.net.faultsCounted, 0);
  assert.equal(stats.net.covered, 1);
  assert.equal(stats.zscore.faultsCounted, 1, 'z-score had no alarm at that moment, so the fault counts for it');
});

test('spike: an alarm within 60 s after its end is a catch', () => {
  const m = makeLog();
  m.setFault(1);
  m.run(0, 2);
  m.setFault(0);
  m.run(3, 5);
  m.setNet(true);
  m.run(6, 30);
  assert.equal(m.log.log.anomalies[0].outcome.kind, 'fault');
  assert.equal(m.log.stats().net.detected, 1);
});

test('the detector and z-score are recorded separately', () => {
  const m = makeLog();
  m.setZ(true);
  m.run(0, 10);
  m.setZ(false);
  m.run(11, 30);
  const stats = m.log.stats();
  assert.equal(stats.zscore.alarms, 1);
  assert.equal(stats.net.alarms, 0);
});

test('the comparison uses only alarms and faults of the active algorithm; a fault with a switch is not counted', () => {
  const m = makeLog();
  // fault 1: caught by the autoencoder
  m.setFault(2);
  m.run(0, 20);
  m.setNet(true);
  m.run(21, 50);
  m.setFault(0);
  m.setNet(false);
  m.run(51, 200);
  // fault 2: the algorithm is switched while it lasts, gradient boosting reports it afterwards
  m.setFault(3);
  m.run(201, 220);
  m.log.setAlgorithm('gradient-boosting');
  m.setNet(true);
  m.run(221, 250);
  m.setFault(0);
  m.setNet(false);
  m.run(251, 400);
  let stats = m.log.stats();
  assert.equal(stats.net.alarms, 1, 'only the alarm of gradient boosting');
  assert.equal(stats.net.faultsCounted, 0);
  assert.equal(stats.zscore.faultsCounted, 0, 'z-score is measured on the same faults');
  assert.deepEqual(m.log.log.anomalies.map((a) => a.algorithm), ['autoencoder', 'gradient-boosting']);
  // fault 3: only gradient boosting, nobody reports it
  m.setFault(4);
  m.run(401, 450);
  m.setFault(0);
  m.run(451, 600);
  stats = m.log.stats();
  assert.equal(stats.net.faultsCounted, 1);
  assert.equal(stats.net.detected, 0);
  // back to the autoencoder: its own fault and alarm again
  m.log.setAlgorithm('autoencoder');
  stats = m.log.stats();
  assert.equal(stats.net.alarms, 1);
  assert.equal(stats.net.faultsCounted, 1);
  assert.equal(stats.net.detected, 1);
});

test('a switch ends a running alarm; a switch within 60 s after an unreported spike takes it out of the statistics, other faults stay', () => {
  const m = makeLog();
  m.setNet(true);
  m.run(0, 10);
  m.log.setAlgorithm('gradient-boosting');
  assert.equal(m.log.log.anomalies[0].end, 10 * S);
  m.setNet(false);
  m.setFault(1);
  m.run(11, 13);
  m.setFault(0);
  m.run(14, 30);
  m.log.setAlgorithm('autoencoder');
  m.log.setAlgorithm('gradient-boosting');
  m.run(31, 300);
  assert.equal(m.log.stats().net.faultsCounted, 0);
  // a bearing caught during the fault; switching right after the repair changes nothing
  m.setFault(2);
  m.run(301, 310);
  m.setNet(true);
  m.run(311, 340);
  m.setFault(0);
  m.setNet(false);
  m.run(341, 345);
  m.log.setAlgorithm('autoencoder');
  m.log.setAlgorithm('gradient-boosting');
  m.run(346, 500);
  assert.equal(m.log.stats().net.detected, 1);
  assert.equal(m.log.stats().zscore.faultsCounted, 1);
});

test('records saved without an algorithm count as autoencoder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anomaly-log-'));
  const file = join(dir, 'anomaly-log.json');
  const alarm = { detector: 'net', start: 1000, end: 2000, lastT: 2000, outcome: { kind: 'false' }, peak: null };
  const fault = { type: 2, start: 5000, end: 6000, lastT: 6000, covered: { net: false, zscore: false }, detected: { net: 500, zscore: null } };
  writeFileSync(file, JSON.stringify({ startedAt: 0, anomalies: [alarm], faults: [fault] }));
  const old = new AnomalyLog({ file });
  assert.equal(old.view().anomalies[0].algorithm, 'autoencoder');
  assert.equal(old.stats().net.alarms, 1);
  assert.equal(old.stats().net.detected, 1);
  assert.equal(new AnomalyLog({ file, algorithm: 'gradient-boosting' }).stats().net.alarms, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('New demo: the old file is renamed with the date and time, the list starts empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anomaly-log-'));
  const file = join(dir, 'anomaly-log.json');
  const log = new AnomalyLog({ file });
  log.onRecord({ t: 1000, faultActive: true, faultType: 2 });
  log.onDetection(1000, { net: true, zscore: false }, { score: 3 });
  log.saveNow();
  const archived = log.reset();
  assert.match(archived, /anomaly-log-\d{8}-\d{6}\.json$/);
  assert.ok(existsSync(archived));
  const old = JSON.parse(readFileSync(archived, 'utf8'));
  assert.equal(old.anomalies.length, 1, 'the old list stayed in the renamed file');
  assert.equal(log.view().anomalies.length, 0);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).anomalies.length, 0);
  assert.equal(readdirSync(dir).length, 2);
  // after a backend restart the list is loaded
  const reloaded = new AnomalyLog({ file });
  assert.equal(reloaded.view().anomalies.length, 0);
  rmSync(dir, { recursive: true, force: true });
});
