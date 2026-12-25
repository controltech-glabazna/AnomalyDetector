// Operating program test: 8 hours contain everything that is normal.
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
  test(`program (seed ${seed}) contains all operating regimes`, () => {
    const rows = record(seed);
    const runningRows = rows.filter((r) => r.running);
    const speeds = runningRows.map((r) => r.setpoint);

    // speed range from low up to 1800
    assert.ok(Math.min(...speeds) < 500, `lowest ${Math.min(...speeds)}`);
    assert.ok(Math.max(...speeds) > 1650, `highest ${Math.max(...speeds)}`);

    // stops: long ones (cool-down) and run-ups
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
    assert.ok(stops.some((s) => s >= 20 * 60), 'at least one stop with a cool-down');
    assert.ok(starts.some((temp) => temp < 27), 'at least one cold start');

    // fast changes (jump > 200 rpm per second) and slow ramps (small smooth changes)
    let steps = 0;
    let rampSeconds = 0;
    for (let t = 1; t < rows.length; t++) {
      if (!rows[t].running || !rows[t - 1].running) continue;
      const delta = Math.abs(rows[t].setpoint - rows[t - 1].setpoint);
      if (delta > 200) steps++;
      if (delta > 0 && delta < 5) rampSeconds++;
    }
    assert.ok(steps >= 5, `step changes ${steps}`);
    assert.ok(rampSeconds >= 30 * 60, `seconds in a slow ramp ${rampSeconds}`);

    // long run at 1800 rpm (at least 25 min), the temperature settles around 88 °C
    let longest = 0;
    let streak = 0;
    let hottest = 0;
    for (const r of rows) {
      streak = r.running && r.setpoint === 1800 ? streak + 1 : 0;
      longest = Math.max(longest, streak);
      if (streak >= 25 * 60) hottest = Math.max(hottest, r.temperature);
    }
    assert.ok(longest >= 25 * 60, `longest run at 1800 rpm ${(longest / 60).toFixed(1)} min`);
    assert.ok(hottest > 86, `settled temperature ${hottest.toFixed(1)} °C`);
  });
}

test('turning the program on while the machine runs takes over smoothly and does not stop it', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const model = new PumpModel({ seed });
    model.write('SpeedSetpoint', 1000);
    model.write('Running', true);
    for (let t = 0; t < 10 * 60; t++) model.step();
    model.write('ProgramActive', true);

    // holds the current speed for the first minute
    for (let t = 0; t < 60; t++) {
      model.step();
      assert.equal(model.running, true, `seed ${seed}: the machine is running`);
      assert.equal(model.speedSetpoint, 1000, `seed ${seed}: speed without a jump`);
    }
    // the shortest planned run is 45 min; until then the machine does not stop, but the program already changes the speed
    let changed = false;
    for (let t = 60; t < 44 * 60; t++) {
      model.step();
      assert.equal(model.running, true, `seed ${seed}: the machine did not stop at ${t} s`);
      if (model.speedSetpoint !== 1000) changed = true;
    }
    assert.ok(changed, `seed ${seed}: the program changes the speed after taking over`);
    assert.equal(model.programActive, true);
  }
});

test('the same seed gives the same program, a different seed a different one', () => {
  const a = record(7, 1).map((r) => r.setpoint);
  const b = record(7, 1).map((r) => r.setpoint);
  const c = record(8, 1).map((r) => r.setpoint);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});
