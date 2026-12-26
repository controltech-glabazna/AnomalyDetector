<script setup>
// Comparison of the active algorithm with z-score since the start of the demo (computed by the backend from the list in data/).
// Both columns use only the time when this algorithm was active; a fault during which it was switched is not counted.
// A fault that is still running and not reported enters "x of n" only 60 s after its end.
// A fault that started during a running alarm is covered and not counted in the success rate.
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatTime } from '../charts/helpers.js';
import { ALGORITHM_LABELS } from '../charts/quantities.js';

const { state } = useMachine();
const algorithm = computed(() => ALGORITHM_LABELS[state.status?.detector?.algorithm] ?? 'Detector');
const stats = computed(() => state.anomalyLog?.stats ?? null);
const startedAt = computed(() => state.anomalyLog?.startedAt ?? null);

const rows = [
  { label: 'alarms in total', value: (s) => s.alarms },
  { label: 'real fault', value: (s) => s.fault, cls: 'ok' },
  { label: 'after repair', value: (s) => s.afterRepair },
  { label: 'lingering after repair', value: (s) => s.lingering },
  { label: 'false alarm', value: (s) => s.false, cls: 'bad' },
  { label: 'faults caught', value: (s) => `${s.detected} of ${s.faultsCounted}`, strong: true },
  { label: 'median delay', value: (s) => (s.medianDelayMs == null ? '–' : `${Math.round(s.medianDelayMs / 1000)} s`) },
  { label: 'covered faults (not counted)', value: (s) => s.covered },
];
</script>

<template>
  <section class="panel">
    <h2>Comparison with z-score</h2>
    <table v-if="stats">
      <thead>
        <tr>
          <th></th>
          <th>{{ algorithm }}</th>
          <th>Z-score</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.label" :class="{ strong: row.strong }">
          <td>{{ row.label }}</td>
          <td :class="row.cls">{{ row.value(stats.net) }}</td>
          <td :class="row.cls">{{ row.value(stats.zscore) }}</td>
        </tr>
      </tbody>
    </table>
    <p class="muted note">Since {{ formatTime(startedAt) }}, only while {{ algorithm }} was active. A running fault counts once caught, or 60 s after its end.</p>
  </section>
</template>

<style scoped>
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
}
th {
  white-space: nowrap;
  text-align: right;
  color: var(--color-text-muted);
  font-weight: 600;
  padding: 2px 6px;
}
td {
  padding: 1px 6px;
  border-bottom: 1px solid var(--color-border);
}
td + td {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
tr.strong td {
  font-weight: 700;
  font-size: 1.05rem;
}
.ok {
  color: var(--color-ok);
}
.bad {
  color: var(--color-danger);
}
.note {
  margin: 8px 0 0;
  font-size: 0.8rem;
}
</style>
