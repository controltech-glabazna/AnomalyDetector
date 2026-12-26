<script setup>
// Chart of a quantity for the last 30 minutes (uPlot).
// The Y axis has a fixed default range and expands only when exceeded. Data outages are gaps.
// The value under the cursor is shown in the chart heading.
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import uPlot from 'uplot';
import { useMachine } from '../composables/useMachine.js';
import { buildTimeData, cssVar, expandingRange, formatNumber, formatTime } from '../charts/helpers.js';
import { drawSwitchMarks } from '../charts/switchMarks.js';

const props = defineProps({
  title: { type: String, required: true },
  unit: { type: String, default: '' },
  /** [{ key, label, color: '--chart-…', dash?: true }] */
  series: { type: Array, required: true },
  defaultRange: { type: Array, required: true },
  decimals: { type: Number, default: 1 },
  height: { type: Number, default: 140 },
  /** a record source other than the machine history (a function returning an array of records with t in ms) */
  source: { type: Function, default: null },
  /** a short message in the heading, e.g. why the estimate is missing */
  note: { type: String, default: null },
  /** mark the moments when the algorithm was switched (charts with the detector estimate) */
  showSwitches: { type: Boolean, default: false },
});

const WINDOW_S = 30 * 60;
const { state, history, revision, detectionRevision, switches } = useMachine();
const container = ref(null);
const readout = ref(''); // value under the cursor
let plot = null;
let resizeObserver = null;

const nowSeconds = () => state.now / 1000;
const formatValue = (v) => (v == null ? '–' : `${formatNumber(v, props.decimals)} ${props.unit}`.trim());

function makeOptions(width) {
  const axisStyle = {
    stroke: cssVar('--chart-text'),
    grid: { stroke: cssVar('--chart-grid'), width: 1 },
    ticks: { stroke: cssVar('--chart-axis'), width: 1 },
    font: '13px system-ui, sans-serif',
  };
  return {
    width,
    height: props.height,
    padding: [8, 12, 0, 0],
    legend: { show: false },
    cursor: { points: { size: 8 }, drag: { x: false, y: false } },
    scales: {
      // the time window always ends "now", so during an outage a gap shows on the right
      x: { time: true, range: () => [nowSeconds() - WINDOW_S, nowSeconds()] },
      y: { range: expandingRange(props.defaultRange) },
    },
    axes: [
      {
        ...axisStyle,
        space: 70,
        size: 28,
        values: (u, ticks) => ticks.map((t) => new Date(t * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })),
      },
      { ...axisStyle, size: 56, values: (u, ticks) => ticks.map((v) => formatNumber(v, Number.isInteger(v) ? 0 : 1)) },
    ],
    series: [
      {},
      ...props.series.map((s) => ({
        label: s.label,
        stroke: cssVar(s.color),
        width: 2,
        dash: s.dash ? [6, 4] : undefined,
        spanGaps: false, // do not connect across an outage
        points: { show: false },
      })),
    ],
    hooks: {
      draw: props.showSwitches ? [(u) => drawSwitchMarks(u, switches)] : [],
      setCursor: [
        (u) => {
          const idx = u.cursor.idx;
          const t = idx == null ? null : u.data[0][idx];
          if (t == null) {
            readout.value = '';
            return;
          }
          const values = props.series.map((s, i) => (props.series.length > 1 ? `${s.label} ` : '') + formatValue(u.data[i + 1][idx]));
          readout.value = `${formatTime(t * 1000)}  ${values.join(' · ')}`;
        },
      ],
    },
  };
}

function data() {
  return buildTimeData(props.source ? props.source() : history, props.series.map((s) => s.key));
}

onMounted(() => {
  plot = new uPlot(makeOptions(container.value.clientWidth), data(), container.value);
  resizeObserver = new ResizeObserver(() => plot.setSize({ width: container.value.clientWidth, height: props.height }));
  resizeObserver.observe(container.value);
});

// new data or time shift -> redraw
watch([revision, detectionRevision, () => state.now], () => plot?.setData(data()));

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  plot?.destroy();
});
</script>

<template>
  <section class="chart">
    <div class="head">
      <h3>{{ title }} <span v-if="unit" class="unit">{{ unit }}</span></h3>
      <!-- in a chart with several lines, show which is which -->
      <span v-if="series.length > 1" class="keys">
        <span v-for="s in series" :key="s.key" class="key">
          <span class="swatch" :class="{ dash: s.dash }" :style="{ '--swatch': `var(${s.color})` }"></span>{{ s.label }}
        </span>
      </span>
      <span class="readout" :class="{ note: !readout && note }">{{ readout || note }}</span>
    </div>
    <div ref="container" class="plot"></div>
  </section>
</template>

<style scoped>
.chart {
  min-width: 0;
}
.head {
  display: flex;
  align-items: baseline;
  gap: 14px;
  min-height: 1.5em;
}
h3 {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  white-space: nowrap;
}
.unit {
  color: var(--color-text-muted);
  font-weight: 400;
}
.keys {
  display: flex;
  gap: 12px;
  font-size: 0.85rem;
  color: var(--color-text-muted);
}
.key {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.swatch {
  width: 18px;
  border-top: 2px solid var(--swatch);
}
.swatch.dash {
  border-top-style: dashed;
}
.readout {
  margin-left: auto;
  font-size: 0.9rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--color-text);
}
.readout.note {
  color: var(--color-warning);
  font-size: 0.8rem;
}
.plot {
  width: 100%;
}
</style>
