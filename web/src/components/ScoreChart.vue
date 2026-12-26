<script setup>
// Anomaly score chart for 30 minutes.
// - logarithmic axis: normal operation (~0.3) and a fault (5 to 30) are visible at once, the limit 1 is in the middle
// - default range 0.1 to 10, expands upwards only when the score exceeds it
// - limit 1 = dashed line, periods with a detector alarm = shaded background over the full height
// - vertical line with a name = the moment when the algorithm was switched
// - while the detector is collecting data (outage), there is a gap in the chart
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import uPlot from 'uplot';
import { useMachine } from '../composables/useMachine.js';
import { buildTimeData, cssVar, formatNumber, formatTime } from '../charts/helpers.js';
import { drawSwitchMarks } from '../charts/switchMarks.js';

const props = defineProps({
  height: { type: Number, default: 155 },
  axisSize: { type: Number, default: 80 }, // width of the Y axis (the same as the labels of the timeline below the chart)
});

const WINDOW_S = 30 * 60;
const MIN_SCORE = 0.1; // lowest displayed score (a log axis cannot show zero)
const { state, detectionHistory, detectionRevision, switches } = useMachine();
const container = ref(null);
const readout = ref('');
let plot = null;
let resizeObserver = null;

const nowSeconds = () => state.now / 1000;

/** Periods with a detector alarm: [[from, to], ...] in seconds. */
function alarmIntervals() {
  const out = [];
  let start = null;
  let previous = null;
  for (const e of detectionHistory) {
    const t = e.t / 1000;
    const gap = previous !== null && t - previous > 2.5;
    if (start !== null && (!e.alarm || gap)) {
      out.push([start, previous]);
      start = null;
    }
    if (e.alarm && start === null) start = t;
    previous = t;
  }
  if (start !== null) out.push([start, previous]);
  return out;
}

function data() {
  const clamped = detectionHistory.map((e) => ({ t: e.t, score: e.score == null ? null : Math.max(e.score, MIN_SCORE) }));
  return buildTimeData(clamped, ['score']);
}

/** Draws the limit and the shading directly onto the chart canvas (uPlot hook). */
function drawOverlay(u) {
  const ctx = u.ctx;
  const { left, top, width, height } = u.bbox;
  ctx.save();
  // shading of periods with an alarm
  ctx.fillStyle = cssVar('--chart-alarm-band');
  for (const [from, to] of alarmIntervals()) {
    const x0 = Math.max(left, u.valToPos(from, 'x', true));
    const x1 = Math.min(left + width, u.valToPos(to + 1, 'x', true));
    if (x1 > x0) ctx.fillRect(x0, top, x1 - x0, height);
  }
  // limit 1
  const y = u.valToPos(1, 'y', true);
  ctx.strokeStyle = cssVar('--chart-threshold');
  ctx.lineWidth = 2 * devicePixelRatio;
  ctx.setLineDash([8 * devicePixelRatio, 6 * devicePixelRatio]);
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(left + width, y);
  ctx.stroke();
  ctx.restore();
}

onMounted(() => {
  const axisStyle = {
    stroke: cssVar('--chart-text'),
    grid: { stroke: cssVar('--chart-grid'), width: 1 },
    ticks: { stroke: cssVar('--chart-axis'), width: 1 },
    font: '13px system-ui, sans-serif',
  };
  plot = new uPlot(
    {
      width: container.value.clientWidth,
      height: props.height,
      padding: [8, 12, 0, 0],
      legend: { show: false },
      cursor: { points: { size: 8 }, drag: { x: false, y: false } },
      scales: {
        x: { time: true, range: () => [nowSeconds() - WINDOW_S, nowSeconds()] },
        y: {
          distr: 3, // logarithmic axis
          log: 10,
          range: (u, min, max) => [MIN_SCORE, Math.max(10, 10 ** Math.ceil(Math.log10(Math.max(max ?? 1, 1))))],
        },
      },
      axes: [
        {
          ...axisStyle,
          space: 70,
          size: 28,
          values: (u, ticks) => ticks.map((t) => new Date(t * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })),
        },
        {
          ...axisStyle,
          size: props.axisSize,
          // only clear values 0.1 0.2 0.5 1 2 5 10 20 50 ...
          splits: (u, axisIdx, min, max) => {
            const out = [];
            for (let p = Math.floor(Math.log10(min)); p <= Math.ceil(Math.log10(max)); p++) {
              for (const m of [1, 2, 5]) {
                const v = m * 10 ** p;
                if (v >= min * 0.999 && v <= max * 1.001) out.push(v);
              }
            }
            return out;
          },
          values: (u, ticks) => ticks.map((v) => formatNumber(v, v < 1 ? 1 : 0)),
        },
      ],
      series: [{}, { label: 'Score', stroke: cssVar('--chart-score'), width: 2, spanGaps: false, points: { show: false } }],
      hooks: {
        draw: [drawOverlay, (u) => drawSwitchMarks(u, switches, true)],
        setCursor: [
          (u) => {
            const idx = u.cursor.idx;
            const t = idx == null ? null : u.data[0][idx];
            const v = idx == null ? null : u.data[1][idx];
            readout.value = t == null || v == null ? '' : `${formatTime(t * 1000)}  score ${formatNumber(v, 2)}`;
          },
        ],
      },
    },
    data(),
    container.value,
  );
  resizeObserver = new ResizeObserver(() => plot.setSize({ width: container.value.clientWidth, height: props.height }));
  resizeObserver.observe(container.value);
});

watch([detectionRevision, () => state.now], () => plot?.setData(data()));

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  plot?.destroy();
});
</script>

<template>
  <div class="head">
    <span class="keys">
      <span class="key"><span class="swatch line"></span>score</span>
      <span class="key"><span class="swatch dash"></span>limit 1</span>
      <span class="key"><span class="swatch band"></span>anomaly alarm</span>
      <span class="key"><span class="swatch switch"></span>algorithm switched</span>
    </span>
    <span class="readout">{{ readout }}</span>
  </div>
  <div ref="container" class="plot"></div>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: 1.5em;
  font-size: 0.9rem;
}
.keys {
  display: flex;
  gap: 16px;
  color: var(--color-text-muted);
}
.key {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.swatch {
  width: 18px;
  height: 0;
}
.swatch.line {
  border-top: 2px solid var(--chart-score);
}
.swatch.dash {
  border-top: 2px dashed var(--chart-threshold);
}
.swatch.band {
  height: 12px;
  background: var(--chart-alarm-band);
  border: 1px solid var(--lane-net);
}
.swatch.switch {
  width: 0;
  height: 12px;
  border-left: 2px solid var(--chart-switch);
}
.readout {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.plot {
  width: 100%;
}
</style>
