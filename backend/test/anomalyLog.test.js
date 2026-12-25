// Seznam anomálií: zařazení hlášení (porucha, po opravě, doznívání, planý poplach),
// překrytá porucha, počítání „x z n“ a „Nová ukázka“.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnomalyLog } from '../src/anomalyLog.js';

const S = 1000; // sekunda v ms

/** Pomocník: simuluje záznamy a výsledky detektoru po sekundách. */
function makeLog() {
  let clock = 0; // simulované hodiny (ms)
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

test('hlášení během poruchy = opravdová porucha se zpožděním', () => {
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

test('hlášení po opravě, doznívání a planý poplach', () => {
  const m = makeLog();
  m.setFault(3);
  m.run(0, 99);
  m.setFault(0);
  m.run(100, 129);
  m.setNet(true); // 30 s po konci poruchy -> až po opravě
  m.run(130, 140);
  m.setNet(false);
  m.run(141, 400);
  m.setNet(true); // 5 min po konci -> doznívání
  m.run(401, 410);
  m.setNet(false);
  m.run(411, 2000);
  m.setNet(true); // daleko po poruše -> planý poplach
  m.run(2001, 2010);
  const kinds = m.log.log.anomalies.map((a) => a.outcome.kind);
  assert.deepEqual(kinds, ['afterRepair', 'lingering', 'false']);
  const stats = m.log.stats().net;
  assert.equal(stats.false, 1);
  assert.equal(stats.lingering, 1);
  assert.equal(stats.detected, 0);
  assert.equal(stats.faultsCounted, 1, 'nezachycená porucha se po lhůtě počítá');
});

test('běžící nezachycená porucha se do x z n nepočítá, dokud neuplyne lhůta 60 s po konci', () => {
  const m = makeLog();
  m.setFault(4);
  m.run(0, 100);
  assert.equal(m.log.stats().net.faultsCounted, 0, 'porucha běží');
  m.setFault(0);
  m.run(101, 150);
  assert.equal(m.log.stats().net.faultsCounted, 0, 'ještě běží lhůta 60 s');
  m.run(151, 170);
  assert.equal(m.log.stats().net.faultsCounted, 1, 'po lhůtě je přehlédnutá');
  assert.equal(m.log.stats().net.detected, 0);
});

test('zachycená porucha se počítá hned, i když ještě běží', () => {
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

test('porucha, která začne během běžícího hlášení, je překrytá a do úspěšnosti se nepočítá', () => {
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
  assert.equal(stats.zscore.faultsCounted, 1, 'z-score v té chvíli nehlásil, porucha se mu počítá');
});

test('špička: hlášení do 60 s po jejím konci je zachycení', () => {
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

test('síť a z-score se zapisují zvlášť', () => {
  const m = makeLog();
  m.setZ(true);
  m.run(0, 10);
  m.setZ(false);
  m.run(11, 30);
  const stats = m.log.stats();
  assert.equal(stats.zscore.alarms, 1);
  assert.equal(stats.net.alarms, 0);
});

test('Nová ukázka: starý soubor se přejmenuje s datem a časem, seznam začne prázdný', () => {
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
  assert.equal(old.anomalies.length, 1, 'starý seznam zůstal v přejmenovaném souboru');
  assert.equal(log.view().anomalies.length, 0);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).anomalies.length, 0);
  assert.equal(readdirSync(dir).length, 2);
  // po restartu backendu se seznam načte
  const reloaded = new AnomalyLog({ file });
  assert.equal(reloaded.view().anomalies.length, 0);
  rmSync(dir, { recursive: true, force: true });
});
