<script setup>
// Srovnání sítě a z-score od začátku ukázky (počítá backend ze seznamu v data/).
// Porucha, která ještě běží a detektor ji nehlásí, se do „x z n“ započítá až 60 s po jejím konci.
// Porucha, která začala během už běžícího hlášení, je překrytá a do úspěšnosti se nepočítá.
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatTime } from '../charts/helpers.js';

const { state } = useMachine();
const stats = computed(() => state.anomalyLog?.stats ?? null);
const startedAt = computed(() => state.anomalyLog?.startedAt ?? null);

const rows = [
  { label: 'hlášení celkem', value: (s) => s.alarms },
  { label: 'opravdová porucha', value: (s) => s.fault, cls: 'ok' },
  { label: 'až po opravě', value: (s) => s.afterRepair },
  { label: 'doznívání po opravě', value: (s) => s.lingering },
  { label: 'planý poplach', value: (s) => s.false, cls: 'bad' },
  { label: 'zachycené poruchy', value: (s) => `${s.detected} z ${s.faultsCounted}`, strong: true },
  { label: 'medián zpoždění', value: (s) => (s.medianDelayMs == null ? '–' : `${Math.round(s.medianDelayMs / 1000)} s`) },
  { label: 'překryté poruchy (nepočítají se)', value: (s) => s.covered },
];
</script>

<template>
  <section class="panel">
    <h2>Srovnání se z-score</h2>
    <table v-if="stats">
      <thead>
        <tr>
          <th></th>
          <th>Síť</th>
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
    <p class="muted note">Od {{ formatTime(startedAt) }}. Běžící porucha se počítá po zachycení nebo 60 s po konci.</p>
  </section>
</template>

<style scoped>
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
}
th {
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
