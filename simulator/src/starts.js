// Healthy starts of the machine: a series for training and single starts for the test.
// The operating program starts the machine only about four times in 8 hours and almost never hot or straight
// to a high speed. These functions control the machine by tag writes, the program itself stays unchanged.

import { PumpModel } from './model/pump.js';
import { createRandom, deriveSeed } from './model/random.js';
import { PROGRAM_SPEED_MIN, PROGRAM_SPEED_MAX } from './model/program.js';

const MINUTE = 60;
const SPEED_STEPS = 12; // the range 300–1800 rpm is divided into 12 parts of 125 rpm

function turnOn(model, speed) {
  model.write('SpeedSetpoint', speed);
  model.write('Running', true);
}

/**
 * Target speeds of the starts. In every 14 starts there is one from each of the 12 parts of the range and
 * one exactly at each end: decision trees do not estimate well beyond the edge of what they have learned.
 */
function createTargets(rng) {
  let bag = [];
  return () => {
    if (!bag.length) {
      bag = Array.from({ length: SPEED_STEPS + 2 }, (_, i) => [rng.next(), i])
        .sort((a, b) => a[0] - b[0])
        .map(([, i]) => i);
    }
    const i = bag.pop();
    if (i === SPEED_STEPS) return PROGRAM_SPEED_MIN;
    if (i === SPEED_STEPS + 1) return PROGRAM_SPEED_MAX;
    const width = (PROGRAM_SPEED_MAX - PROGRAM_SPEED_MIN) / SPEED_STEPS;
    return Math.round(rng.uniform(PROGRAM_SPEED_MIN + width * i, PROGRAM_SPEED_MIN + width * (i + 1)));
  };
}

/**
 * Series of starts for training. Goes on from the current state of the model (after the operating program).
 * It repeats a cold, a warm and a hot block. The shortest pause is 1 minute.
 * @param {PumpModel} model
 * @param {number} seconds length of the series
 * @param {() => void} step moves the model by 1 second and saves the row
 */
export function runTrainingStarts(model, seconds, step) {
  const rng = createRandom(deriveSeed(model.seed, 'starts'));
  const [coldTarget, warmTarget, hotTarget] = [createTargets(rng), createTargets(rng), createTargets(rng)];
  let left = seconds;
  const run = (minMinutes, maxMinutes) => {
    const duration = rng.int(minMinutes * MINUTE, maxMinutes * MINUTE);
    for (let i = 0; i < duration && left > 0; i++, left--) step();
  };
  const turnOff = () => model.write('Running', false);
  const repeat = (count, action) => {
    for (let i = 0; i < count && left > 0; i++) action();
  };

  while (left > 0) {
    // cold block: after a long stop, short runs with longer pauses, so the machine stays cool
    turnOff();
    run(15, 20);
    repeat(4, () => {
      turnOn(model, coldTarget());
      run(2, 5);
      turnOff();
      run(6, 12);
    });
    // warm block: starts from a medium temperature
    turnOn(model, rng.int(900, 1600));
    run(15, 25);
    repeat(4, () => {
      turnOff();
      run(1, 8);
      turnOn(model, warmTarget());
      run(2, 5);
      turnOn(model, rng.int(900, 1600));
      run(6, 12);
    });
    // hot block: starts shortly after a long run at the highest speed
    turnOn(model, PROGRAM_SPEED_MAX);
    run(25, 30);
    repeat(5, () => {
      turnOff();
      run(1, 3);
      turnOn(model, hotTarget());
      run(2, 5);
      turnOn(model, PROGRAM_SPEED_MAX);
      run(7, 12);
    });
  }
}

const COLD_PAUSE = 20; // min
const COLD_SPEEDS = [300, 450, 600, 900, 1200, 1350, 1500, 1600, 1700, 1800];
const WARM_BEFORE = [900, 1500, 1800]; // rpm, 30 minutes before the pause
const WARM_PAUSES = [1, 2, 8, 20]; // min
const WARM_SPEEDS = [300, 600, 900, 1200, 1500, 1800];

/**
 * List of the starts of the test: every cold start with every seed, every warm start with two of the seeds.
 * @param {number[]} seeds
 */
export function testStarts(seeds) {
  const starts = [];
  for (const seed of seeds) {
    for (const speed of COLD_SPEEDS) starts.push({ kind: 'cold', before: 0, pause: COLD_PAUSE, speed, seed });
  }
  let i = 0;
  for (const before of WARM_BEFORE) {
    for (const pause of WARM_PAUSES) {
      for (const speed of WARM_SPEEDS) {
        for (const shift of [0, 1]) starts.push({ kind: 'warm', before, pause, speed, seed: seeds[(i + shift) % seeds.length] });
        i++;
      }
    }
  }
  return starts;
}

/**
 * One start of a healthy machine: (30 min of running,) a pause, the start and 10 minutes after it.
 * @param {{before: number, pause: number, speed: number, seed: number}} start
 * @param {(model: PumpModel, t: number) => void} onStep called after each second
 */
export function runTestStart({ before, pause, speed, seed }, onStep) {
  const model = new PumpModel({ seed });
  const stopAt = before ? 30 * MINUTE : 0;
  const startAt = stopAt + pause * MINUTE;
  if (before) turnOn(model, before);
  for (let t = 0; t < startAt + 10 * MINUTE; t++) {
    if (before && t === stopAt) model.write('Running', false);
    if (t === startAt) turnOn(model, speed);
    model.step();
    onStep(model, t);
  }
}
