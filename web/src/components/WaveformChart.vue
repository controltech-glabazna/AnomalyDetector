<script setup>
// Vibration chart: the last 1 second, 2048 samples.
// The axis has a fixed range of ±6 mm/s (healthy machine up to 1800 rpm) and expands only when exceeded.
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import uPlot from 'uplot';
import { useMachine } from '../composables/useMachine.js';
import { cssVar, formatNumber, symmetricRange } from '../charts/helpers.js';

const props = defineProps({
  height: { type: Number, default: 170 },
});

const SAMPLE_RATE = 2048;
const { state } = useMachine();
const container = ref(null);
const readout = ref(''); // value under the cursor
let plot = null;
let resizeObserver = null;
let xs = [];

function data() {
  const samples = state.waveform?.samples ?? [];
  if (xs.length !== samples.length) xs = samples.map((_, i) => i / SAMPLE_RATE);
  return [xs, samples];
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
      padding: [8, 24, 0, 0],
      cursor: { points: { size: 6 }, drag: { x: false, y: false } },
      legend: { show: false },
      hooks: {
        setCursor: [
          (u) => {
            const idx = u.cursor.idx;
            readout.value = idx == null ? '' : `${formatNumber(u.data[0][idx], 3)} s  ${formatNumber(u.data[1][idx], 2)} mm/s`;
          },
        ],
      },
      scales: {
        x: { time: false, range: [0, 1] },
        y: { range: symmetricRange(6) },
      },
      axes: [
        { ...axisStyle, space: 90, incrs: [0.1, 0.2, 0.5], values: (u, ticks) => ticks.map((v) => `${formatNumber(v, 1)} s`) },
        { ...axisStyle, size: 56, values: (u, ticks) => ticks.map((v) => formatNumber(v, 0)) },
      ],
      series: [
        {},
        {
          label: 'Vibration',
          stroke: cssVar('--chart-waveform'),
          width: 1,
          points: { show: false },
        },
      ],
    },
    data(),
    container.value,
  );
  resizeObserver = new ResizeObserver(() => plot.setSize({ width: container.value.clientWidth, height: props.height }));
  resizeObserver.observe(container.value);
});

watch(() => state.waveform, () => plot?.setData(data()));

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  plot?.destroy();
});
</script>

<template>
  <div class="readout">{{ readout || '\u00a0' }}</div>
  <div ref="container" class="plot"></div>
</template>

<style scoped>
.plot {
  width: 100%;
}
.readout {
  text-align: right;
  font-size: 0.9rem;
  font-variant-numeric: tabular-nums;
  margin-top: -1.6em;
  min-height: 1.4em;
}
</style>
