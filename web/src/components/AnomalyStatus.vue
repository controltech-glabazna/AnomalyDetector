<script setup>
// Large detector state: "Normal operation", "Anomaly" or the state of the detector (Not trained, Training, ...).
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatNumber, formatTime } from '../charts/helpers.js';
import { ALGORITHM_LABELS, describeDeviation } from '../charts/quantities.js';

const STATE_LABELS = { untrained: 'Not trained', training: 'Training', collecting: 'Collecting data', error: 'Error' };
const { state, isLive, temperatureNote } = useMachine();

const algorithm = computed(() => ALGORITHM_LABELS[state.status?.detector?.algorithm] ?? null);
const detectorState = computed(() => state.status?.detector?.state ?? null);
const result = computed(() => (detectorState.value === 'monitoring' ? state.detection : null));
const kind = computed(() => {
  if (!isLive.value && detectorState.value === 'monitoring') return 'unknown';
  if (!result.value) return 'state';
  return result.value.alarm ? 'alarm' : 'normal';
});
const title = computed(() => {
  if (kind.value === 'unknown') return 'Data out of date';
  if (kind.value === 'alarm') return 'Anomaly';
  if (kind.value === 'normal') return 'Normal operation';
  return STATE_LABELS[detectorState.value] ?? '–';
});

// start of the running detector alarm, from the anomaly list
const since = computed(() => {
  const running = state.anomalyLog?.anomalies?.findLast?.((a) => a.detector === 'net' && a.end === null);
  return kind.value === 'alarm' && running ? running.start : null;
});

const descriptions = computed(() => {
  const d = result.value?.details;
  if (!d) return [];
  // the service sends the order, the main quantity first
  return (result.value.order ?? []).map((key) => ({ key, text: describeDeviation(key, d[key]) }))
    .filter((x) => x.text)
    .slice(0, 3);
});

const hint = computed(() => {
  if (detectorState.value === 'untrained') return 'Click Learn on the Machine page.';
  if (detectorState.value === 'collecting') return 'Waiting for 60 s of continuous data.';
  if (detectorState.value === 'training') return state.status?.detector?.training?.message ?? '';
  if (detectorState.value === 'error') return state.status?.detector?.error ?? '';
  return '';
});
</script>

<template>
  <section class="panel status" :class="kind">
    <div class="head">
      <h2>State</h2>
      <span v-if="algorithm" class="algorithm muted">Algorithm: <strong>{{ algorithm }}</strong></span>
    </div>
    <p class="title">{{ title }}</p>
    <p v-if="since" class="since">since {{ formatTime(since) }} ({{ Math.round((state.now - since) / 1000) }} s)</p>
    <p v-if="result" class="score">score <strong>{{ formatNumber(result.score, 2) }}</strong> <span class="muted">(limit 1)</span></p>
    <p v-if="hint" class="muted hint">{{ hint }}</p>
    <p v-if="temperatureNote" class="hint note">{{ temperatureNote }}</p>

    <div v-if="descriptions.length" class="descriptions">
      <p class="muted small">The deviation mainly concerns:</p>
      <ul>
        <li v-for="d in descriptions" :key="d.key">{{ d.text }}</li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.status {
  border-width: 2px;
}
.status.alarm {
  border-color: var(--color-danger);
  background: var(--color-danger-surface);
}
.status.normal {
  border-color: var(--color-ok);
}
.title {
  margin: 0;
  font-size: 2.4rem;
  font-weight: 700;
  line-height: 1.1;
}
.status.alarm .title {
  color: var(--color-danger);
}
.status.normal .title {
  color: var(--color-ok);
}
.status.state .title,
.status.unknown .title {
  color: var(--color-warning);
}
.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
.algorithm {
  font-size: 0.9rem;
}
.algorithm strong {
  color: var(--color-text);
}
.note {
  color: var(--color-warning);
  font-size: 0.9rem;
}
.since {
  margin: 6px 0 0;
  font-size: 1.1rem;
}
.score {
  margin: 8px 0 0;
  font-size: 1.1rem;
}
.hint {
  margin: 8px 0 0;
}
.descriptions {
  margin-top: 14px;
}
.small {
  margin: 0 0 4px;
  font-size: 0.85rem;
}
ul {
  margin: 0;
  padding-left: 20px;
  font-size: 1.15rem;
  line-height: 1.5;
}
</style>
