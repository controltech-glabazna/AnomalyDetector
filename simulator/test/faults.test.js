// Testy poruch: každá porucha má svůj popsaný projev.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PumpModel } from '../src/model/pump.js';
import { FaultMode, FaultType } from '../src/model/faults.js';
import { runFor, steadyMachine, average } from './helpers.js';

/** Zahřátý stroj na 1500 ot/min v režimu „ručně“, síla 100 %. */
function warmMachine(speedup = 10000) {
  const model = steadyMachine(1500);
  model.write('FaultMode', FaultMode.MANUAL);
  model.write('FaultSeverity', 100);
  model.write('FaultSpeedup', speedup);
  return model;
}

test('FaultType jde zapsat jen v režimu ručně', () => {
  const model = new PumpModel();
  assert.equal(model.write('FaultType', FaultType.BEARING), 'invalid_state');
  model.write('FaultMode', FaultMode.RANDOM);
  assert.equal(model.write('FaultType', FaultType.BEARING), 'invalid_state');
  model.write('FaultMode', FaultMode.MANUAL);
  assert.equal(model.write('FaultType', FaultType.BEARING), null);
  assert.equal(model.write('FaultType', 5), 'out_of_range');
});

test('režim žádné poruchu vypne', () => {
  const model = warmMachine();
  model.write('FaultType', FaultType.CLOG);
  runFor(model, 5);
  assert.equal(model.faults.active, true);
  model.write('FaultMode', FaultMode.NONE);
  assert.equal(model.faults.active, false);
  assert.equal(model.read().Simulation.FaultLevel, 0);
});

test('špička: teplota vyskočí o ~30 °C na 2–3 s a porucha se sama vypne', () => {
  const model = warmMachine();
  const before = model.temperature;
  model.write('FaultType', FaultType.SPIKE);
  const jumps = [];
  for (let i = 0; i < 6; i++) {
    model.step();
    jumps.push(model.measured.temperature - model.temperature);
  }
  const spikeSeconds = jumps.filter((d) => d > 25).length;
  assert.ok(spikeSeconds >= 2 && spikeSeconds <= 3, `špička trvala ${spikeSeconds} s`);
  assert.ok(Math.max(...jumps) < 31);
  assert.ok(Math.abs(model.temperature - before) < 0.5, 'skutečná teplota se nezměnila');
  assert.equal(model.faults.active, false);
  assert.equal(model.faults.type, FaultType.NONE);
});

test('ložisko: rázy a vyšší RMS, později teplota (až +25 °C) a trochu proud', () => {
  const healthy = average(warmMachine());
  const model = warmMachine();
  model.write('FaultType', FaultType.BEARING);
  runFor(model, 130); // plný rozvoj za 14 dní / 10000 ≈ 121 s
  assert.equal(model.faults.level, 100);
  const early = average(model);
  assert.ok(early.rms > 1.5 * healthy.rms, `RMS ${healthy.rms.toFixed(2)} -> ${early.rms.toFixed(2)}`);
  assert.ok(early.peak / early.rms > (healthy.peak / healthy.rms) * 1.2, 'rázy zvýší poměr špička/RMS');
  assert.ok(early.temperature - healthy.temperature < 15, 'teplota zatím jen začíná růst');

  runFor(model, 30 * 60);
  const late = average(model);
  const tempRise = late.temperature - healthy.temperature;
  assert.ok(tempRise > 20 && tempRise < 27, `teplota +${tempRise.toFixed(1)} °C`);
  const currentRise = late.current - healthy.current;
  assert.ok(currentRise > 0.5 && currentRise < 2, `proud +${currentRise.toFixed(2)} A`);
});

test('ložisko se při zrychlení 1 rozvíjí 14 dní', () => {
  const model = warmMachine(1);
  model.write('FaultType', FaultType.BEARING);
  runFor(model, 86400);
  assert.ok(Math.abs(model.faults.level - 100 / 14) < 0.1, `za 1 den ${model.faults.level.toFixed(2)} %`);
});

test('ucpané sání: tlak −50 %, menší proud, šum v kmitání, otáčky beze změny', () => {
  const healthy = average(warmMachine());
  const model = warmMachine();
  model.write('FaultType', FaultType.CLOG);
  runFor(model, 30); // 2 h / 10000 = 0,72 s
  const clogged = average(model);
  const pressureRatio = clogged.pressure / healthy.pressure;
  assert.ok(pressureRatio > 0.45 && pressureRatio < 0.55, `tlak ${(pressureRatio * 100).toFixed(0)} %`);
  assert.ok(clogged.current < healthy.current - 1, 'proud klesl');
  assert.ok(clogged.rms > 1.15 * healthy.rms, 'víc šumu v kmitání');
  assert.ok(Math.abs(clogged.speed - healthy.speed) < 3, 'otáčky beze změny');
});

test('ucpané sání se při zrychlení 1 rozvíjí 2 hodiny', () => {
  const model = warmMachine(1);
  model.write('FaultType', FaultType.CLOG);
  runFor(model, 3600);
  assert.ok(Math.abs(model.faults.level - 50) < 0.1);
  runFor(model, 3600);
  assert.equal(model.faults.level, 100);
});

test('zamrzlý senzor: teplota drží přesně poslední hodnotu, po opravě znovu měří', () => {
  const model = warmMachine();
  model.step();
  const last = model.measured.temperature;
  model.write('FaultType', FaultType.FROZEN);
  model.write('Running', false); // stroj chladne, senzor to neukáže
  for (let i = 0; i < 300; i++) {
    model.step();
    assert.equal(model.measured.temperature, last);
  }
  assert.ok(model.temperature < last - 10, 'skutečná teplota mezitím klesla');
  model.write('FaultType', FaultType.NONE);
  model.step();
  assert.ok(Math.abs(model.measured.temperature - model.temperature) < 0.3);
});

test('po opravě ložiska se teplota vrací postupně', () => {
  const model = warmMachine();
  model.write('FaultType', FaultType.BEARING);
  runFor(model, 30 * 60);
  const hot = model.temperature;
  model.write('FaultType', FaultType.NONE);
  model.step();
  assert.ok(hot - model.temperature < 0.2, 'žádný skok dolů');
  runFor(model, 20 * 60);
  assert.ok(model.temperature < hot - 15, 'po 20 min výrazně chladnější');
});

test('režim náhodně: přestávky 3–10 min, porucha 2–10 min, síla 50–100 %, rozvoj do minuty', () => {
  const model = steadyMachine(1500, { seed: 11, seconds: 60 });
  model.write('FaultMode', FaultMode.RANDOM);
  const events = []; // {start, end, type, severity, reachedFullAt}
  let current = null;
  let lastEnd = 0;
  const pauses = [];
  for (let t = 1; t <= 12 * 3600; t++) {
    model.step();
    const f = model.faults;
    if (f.active && !current) {
      pauses.push(t - lastEnd);
      current = { start: t, type: f.type, severity: f.severity, reachedFullAt: null };
    }
    if (current && f.active && current.reachedFullAt === null && Math.abs(f.level - f.severity) < 1e-9) {
      current.reachedFullAt = t;
    }
    if (!f.active && current) {
      current.end = t;
      events.push(current);
      current = null;
      lastEnd = t;
    }
  }
  assert.ok(events.length >= 20, `počet poruch ${events.length}`);
  for (const type of [1, 2, 3, 4]) assert.ok(events.some((e) => e.type === type), `typ ${type} se objevil`);
  for (const p of pauses) assert.ok(p >= 3 * 60 && p <= 10 * 60 + 1, `přestávka ${p} s`);
  for (const e of events) {
    const duration = e.end - e.start;
    assert.ok(e.severity >= 50 && e.severity <= 100);
    if (e.type === FaultType.SPIKE) {
      assert.ok(duration >= 2 && duration <= 3, `špička ${duration} s`);
    } else {
      assert.ok(duration >= 2 * 60 && duration <= 10 * 60 + 1, `porucha ${duration} s`);
    }
    if (e.type === FaultType.BEARING || e.type === FaultType.CLOG) {
      assert.ok(e.reachedFullAt - e.start <= 60, `rozvoj ${e.reachedFullAt - e.start} s`);
    }
  }
});
