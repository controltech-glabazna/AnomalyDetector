<script setup>
// List of anomalies reported by the detector (newest first) and their outcome according to the simulator.
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatTime } from '../charts/helpers.js';
import { ALGORITHM_LABELS, FAULT_NAMES, QUANTITY_LABELS, describeDeviation } from '../charts/quantities.js';

defineProps({ showTruth: { type: Boolean, default: true } });
const { state } = useMachine();

function duration(a) {
  const end = a.end ?? state.now;
  const s = Math.max(0, Math.round((end - a.start) / 1000));
  return s < 120 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

function main(a) {
  if (a.peak?.order) return a.peak.order[0];
  const c = a.peak?.contributions; // records saved before the service started sending the order
  if (!c) return null;
  return Object.entries(c).sort((x, y) => y[1] - x[1])[0][0];
}

function outcome(a) {
  const o = a.outcome;
  const fault = FAULT_NAMES[o.faultType];
  switch (o.kind) {
    case 'fault':
      return { text: `real fault: ${fault}`, note: `delay ${Math.round(o.delay / 1000)} s`, cls: 'ok' };
    case 'afterRepair':
      return { text: `after repair: ${fault}`, note: 'the alarm started after the fault ended', cls: 'warn' };
    case 'lingering':
      return { text: 'lingering after repair', note: fault, cls: 'muted' };
    default:
      return { text: 'false alarm', note: '', cls: 'bad' };
  }
}

const rows = computed(() =>
  (state.anomalyLog?.anomalies ?? [])
    .filter((a) => a.detector === 'net')
    .slice()
    .reverse()
    .map((a) => {
      const key = main(a);
      return {
        a,
        main: key ? QUANTITY_LABELS[key] : '–',
        text: key ? describeDeviation(key, a.peak?.details?.[key]) ?? '' : '',
        outcome: outcome(a),
      };
    }),
);
</script>

<template>
  <section class="panel list">
    <h2>Anomaly list <span class="muted count">({{ rows.length }})</span></h2>
    <div class="scroll">
      <table v-if="rows.length">
        <thead>
          <tr>
            <th>Start</th>
            <th>Duration</th>
            <th>Algorithm</th>
            <th>Main quantity</th>
            <th>What the deviation concerns</th>
            <th v-if="showTruth">Outcome</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) in rows" :key="i" :class="{ running: row.a.end === null }">
            <td class="num">{{ formatTime(row.a.start) }}</td>
            <td class="num">{{ duration(row.a) }}<span v-if="row.a.end === null" class="live"> running</span></td>
            <td>{{ ALGORITHM_LABELS[row.a.algorithm] ?? '–' }}</td>
            <td>{{ row.main }}</td>
            <td>{{ row.text }}</td>
            <td v-if="showTruth">
              <span :class="row.outcome.cls">{{ row.outcome.text }}</span>
              <span v-if="row.outcome.note" class="muted note"> · {{ row.outcome.note }}</span>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="muted">No anomalies yet.</p>
    </div>
  </section>
</template>

<style scoped>
.count {
  text-transform: none;
}
.scroll {
  max-height: 190px;
  overflow-y: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.95rem;
}
th {
  text-align: left;
  font-weight: 600;
  color: var(--color-text-muted);
  border-bottom: 1px solid var(--color-border-strong);
  padding: 4px 8px;
  position: sticky;
  top: 0;
  background: var(--color-surface);
}
td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--color-border);
  vertical-align: top;
}
.num {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
tr.running td {
  background: var(--color-danger-surface);
}
.live {
  color: var(--color-danger);
  font-weight: 600;
}
.ok {
  color: var(--color-ok);
  font-weight: 600;
}
.warn {
  color: var(--color-warning);
}
.bad {
  color: var(--color-danger);
  font-weight: 600;
}
.note {
  font-size: 0.85rem;
}
</style>
