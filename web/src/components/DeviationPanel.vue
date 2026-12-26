<script setup>
// What differs most: share of each quantity in the deviation (from the ratios to the limits), plus the ratio for quantities over the limit.
// The sentence describing the deviation is in the State panel and in the anomaly list.
// It is a hint where to look, not an identification of the fault.
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatNumber } from '../charts/helpers.js';
import { QUANTITIES } from '../charts/quantities.js';

const { state } = useMachine();
const result = computed(() => (state.status?.detector?.state === 'monitoring' ? state.detection : null));

const rows = computed(() => {
  const r = result.value;
  if (!r) return [];
  return QUANTITIES.map((q) => ({
    ...q,
    share: r.contributions?.[q.key] ?? 0,
    ratio: r.ratios?.[q.key] ?? 0,
    // no estimate yet (temperature of gradient boosting): only the fluctuation is checked
    fluctuationOnly: r.details?.[q.key]?.valueRatio === null,
  })).sort((a, b) => b.share - a.share);
});
</script>

<template>
  <section class="panel">
    <h2>What differs most</h2>
    <template v-if="rows.length">
      <div v-for="row in rows" :key="row.key" class="row-item">
        <div class="line">
          <span class="name">{{ row.label }} <span v-if="row.fluctuationOnly" class="muted small">(fluctuation only)</span></span>
          <span class="value">
            <span v-if="row.ratio > 1" class="over">{{ formatNumber(row.ratio, 1) }}× limit · </span>{{ formatNumber(row.share * 100, 0) }} %
          </span>
        </div>
        <div class="bar"><div class="fill" :style="{ width: `${row.share * 100}%`, background: `var(${row.color})` }"></div></div>
      </div>
      <p class="note muted">The share shows where the data differs most from the learned normal. It does not identify the cause.</p>
    </template>
    <p v-else class="muted">The detector is not monitoring now.</p>
  </section>
</template>

<style scoped>
.row-item {
  margin-bottom: 5px;
}
.line {
  display: flex;
  justify-content: space-between;
  font-size: 0.95rem;
}
.value {
  font-variant-numeric: tabular-nums;
}
.bar {
  height: 8px;
  border-radius: 4px;
  background: var(--color-control);
  overflow: hidden;
  margin-top: 3px;
}
.fill {
  height: 100%;
  border-radius: 4px;
}
.small {
  font-size: 0.8rem;
}
.over {
  color: var(--color-warning);
}
.note {
  margin: 8px 0 0;
  font-size: 0.8rem;
}
</style>
