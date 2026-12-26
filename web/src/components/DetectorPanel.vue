<script setup>
// Detector: choice of the algorithm, state, the "Learn" button, training progress and any error.
import { computed, ref } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatNumber } from '../charts/helpers.js';
import { ALGORITHM_LABELS } from '../charts/quantities.js';

const STATE_LABELS = {
  untrained: 'Not trained',
  training: 'Training',
  collecting: 'Collecting data',
  monitoring: 'Monitoring',
  error: 'Error',
};
const { state, startTraining, setAlgorithm, canControl, temperatureNote } = useMachine();
const detector = computed(() => state.status?.detector ?? null);
const label = computed(() => STATE_LABELS[detector.value?.state] ?? '–');
const training = computed(() => detector.value?.state === 'training');
const progress = computed(() => detector.value?.training ?? null);
const percent = computed(() => Math.round((progress.value?.fraction ?? 0) * 100));

// short detector result while monitoring (details are on the Anomalies page)
const result = computed(() => (detector.value?.state === 'monitoring' ? state.detection : null));

const startError = ref('');
async function train() {
  startError.value = '';
  const answer = await startTraining();
  if (!answer.ok) startError.value = answer.error;
}

async function choose(algorithm) {
  startError.value = '';
  const answer = await setAlgorithm(algorithm);
  if (!answer.ok) startError.value = answer.error;
}
</script>

<template>
  <section class="panel">
    <h2>Detector</h2>
    <div class="segmented" role="group" aria-label="Algorithm">
      <button
        v-for="(text, key) in ALGORITHM_LABELS"
        :key="key"
        :class="{ selected: detector?.algorithm === key }"
        :aria-pressed="detector?.algorithm === key"
        :disabled="!state.wsConnected || !detector || training"
        @click="choose(key)"
      >{{ text }}</button>
    </div>
    <div class="row line">
      <span class="state" :class="detector?.state">{{ label }}</span>
      <button class="primary" :disabled="!canControl || training" @click="train">Learn</button>
    </div>

    <div v-if="training && progress" class="progress">
      <div class="bar"><div class="fill" :style="{ width: `${percent}%` }"></div></div>
      <span class="muted">{{ progress.message }}</span>
    </div>

    <p v-if="result" class="hint">
      Score {{ formatNumber(result.score, 3) }}, limit {{ formatNumber(result.threshold, 3) }}:
      <strong :class="{ alarm: result.alarm }">{{ result.alarm ? 'anomaly' : 'normal operation' }}</strong>
    </p>
    <p v-else-if="detector?.state === 'collecting'" class="hint muted">Waiting for 60 s of continuous data.</p>
    <p v-else-if="detector?.state === 'untrained'" class="hint muted">Training takes one to two minutes; faults are locked meanwhile.</p>

    <p v-if="temperatureNote" class="hint note">{{ temperatureNote }}</p>

    <p v-if="detector?.error" class="error">{{ detector.error }}</p>
    <p v-if="startError" class="error">{{ startError }}</p>
  </section>
</template>

<style scoped>
.segmented {
  margin-bottom: 10px;
}
.note {
  color: var(--color-warning);
}
.line {
  justify-content: space-between;
}
.state {
  font-size: 1.4rem;
  font-weight: 600;
}
.state.monitoring {
  color: var(--color-ok);
}
.state.error {
  color: var(--color-danger);
}
.state.training,
.state.collecting {
  color: var(--color-warning);
}
.progress {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.9rem;
}
.bar {
  height: 8px;
  border-radius: 4px;
  background: var(--color-control);
  overflow: hidden;
}
.fill {
  height: 100%;
  background: var(--color-accent);
  transition: width 0.3s;
}
.hint {
  margin: 8px 0 0;
  font-size: 0.9rem;
}
.alarm {
  color: var(--color-danger);
}
</style>
