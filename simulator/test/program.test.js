// Test programu provozu: za 8 hodin obsahuje všechno, co je normální.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PumpModel } from '../src/model/pump.js';

function record(seed, hours = 8) {
  const model = new PumpModel({ seed });
  model.write('ProgramActive', true);
  const rows = [];
  for (let t = 0; t < hours * 3600; t++) {
    model.step();
    rows.push({ running: model.running, setpoint: model.speedSetpoint, speed: model.speed, temperature: model.temperature });
  }
  return rows;
}

for (const seed of [1, 2, 3]) {
  test(`program (seed ${seed}) obsahuje všechny režimy provozu`, () => {
    const rows = record(seed);
    const runningRows = rows.filter((r) => r.running);
    const speeds = runningRows.map((r) => r.setpoint);

    // rozsah otáček od nízkých po 1800
    assert.ok(Math.min(...speeds) < 500, `nejnižší ${Math.min(...speeds)}`);
    assert.ok(Math.max(...speeds) > 1650, `nejvyšší ${Math.max(...speeds)}`);

    // zastavení: dlouhá (vychladnutí) a rozjezdy
    const stops = [];
    let stopStart = null;
    const starts = [];
    for (let t = 1; t < rows.length; t++) {
      if (rows[t - 1].running && !rows[t].running) stopStart = t;
      if (!rows[t - 1].running && rows[t].running) {
        starts.push(rows[t].temperature);
        if (stopStart !== null) stops.push(t - stopStart);
      }
    }
    assert.ok(stops.some((s) => s >= 20 * 60), 'aspoň jedno zastavení s vychladnutím');
    assert.ok(starts.some((temp) => temp < 27), 'aspoň jeden studený start');

    // rychlé změny (skok > 200 ot/min za sekundu) a pomalé rampy (malé plynulé změny)
    let steps = 0;
    let rampSeconds = 0;
    for (let t = 1; t < rows.length; t++) {
      if (!rows[t].running || !rows[t - 1].running) continue;
      const delta = Math.abs(rows[t].setpoint - rows[t - 1].setpoint);
      if (delta > 200) steps++;
      if (delta > 0 && delta < 5) rampSeconds++;
    }
    assert.ok(steps >= 5, `skokových změn ${steps}`);
    assert.ok(rampSeconds >= 30 * 60, `sekund v pomalé rampě ${rampSeconds}`);

    // dlouhý běh na 1800 ot/min (aspoň 25 min), teplota se ustálí kolem 88 °C
    let longest = 0;
    let streak = 0;
    let hottest = 0;
    for (const r of rows) {
      streak = r.running && r.setpoint === 1800 ? streak + 1 : 0;
      longest = Math.max(longest, streak);
      if (streak >= 25 * 60) hottest = Math.max(hottest, r.temperature);
    }
    assert.ok(longest >= 25 * 60, `nejdelší běh na 1800 ot/min ${(longest / 60).toFixed(1)} min`);
    assert.ok(hottest > 86, `ustálená teplota ${hottest.toFixed(1)} °C`);
  });
}

test('zapnutí programu za běhu stroje plynule naváže, nezastaví ho', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const model = new PumpModel({ seed });
    model.write('SpeedSetpoint', 1000);
    model.write('Running', true);
    for (let t = 0; t < 10 * 60; t++) model.step();
    model.write('ProgramActive', true);

    // první minutu drží současné otáčky
    for (let t = 0; t < 60; t++) {
      model.step();
      assert.equal(model.running, true, `seed ${seed}: stroj běží`);
      assert.equal(model.speedSetpoint, 1000, `seed ${seed}: otáčky beze skoku`);
    }
    // nejkratší plánovaný běh je 45 min, do té doby se stroj nezastaví, ale program už mění otáčky
    let changed = false;
    for (let t = 60; t < 44 * 60; t++) {
      model.step();
      assert.equal(model.running, true, `seed ${seed}: stroj se nezastavil v ${t} s`);
      if (model.speedSetpoint !== 1000) changed = true;
    }
    assert.ok(changed, `seed ${seed}: program po navázání mění otáčky`);
    assert.equal(model.programActive, true);
  }
});

test('stejný seed dá stejný program, jiný seed jiný', () => {
  const a = record(7, 1).map((r) => r.setpoint);
  const b = record(7, 1).map((r) => r.setpoint);
  const c = record(8, 1).map((r) => r.setpoint);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});
