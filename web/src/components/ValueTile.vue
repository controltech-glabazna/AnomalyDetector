<script setup>
// Tile with the current value of a quantity. The colour strip = colour of the quantity in the chart.
import { formatNumber } from '../charts/helpers.js';

defineProps({
  label: { type: String, required: true },
  value: { type: Number, default: null },
  unit: { type: String, default: '' },
  decimals: { type: Number, default: 1 },
  color: { type: String, required: true }, // CSS variable, e.g. '--chart-speed'
  note: { type: String, default: '' },
});
</script>

<template>
  <div class="tile panel" :style="{ '--tile-color': `var(${color})` }">
    <div class="label">{{ label }}</div>
    <div class="value">
      {{ formatNumber(value, decimals) }}<span class="unit">{{ unit }}</span>
    </div>
    <div class="note muted">{{ note || '\u00a0' }}</div>
  </div>
</template>

<style scoped>
.tile {
  position: relative;
  padding-top: 18px;
  overflow: hidden;
}
.tile::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 4px;
  background: var(--tile-color);
}
.label {
  font-size: 0.95rem;
  color: var(--color-text-muted);
}
.value {
  font-size: 2.4rem;
  font-weight: 600;
  line-height: 1.15;
  white-space: nowrap;
}
.unit {
  font-size: 1.1rem;
  font-weight: 400;
  color: var(--color-text-muted);
  margin-left: 6px;
}
.note {
  font-size: 0.9rem;
}
</style>
