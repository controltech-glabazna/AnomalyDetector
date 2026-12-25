<script setup>
// Detektor: stav, tlačítko „Naučit“, průběh učení a případná chyba.
import { computed, ref } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatNumber } from '../charts/helpers.js';

const STATE_LABELS = {
  untrained: 'Nenaučeno',
  training: 'Učení',
  collecting: 'Sbírám data',
  monitoring: 'Hlídání',
  error: 'Chyba',
};
const { state, startTraining, canControl } = useMachine();
const detector = computed(() => state.status?.detector ?? null);
const label = computed(() => STATE_LABELS[detector.value?.state] ?? '–');
const training = computed(() => detector.value?.state === 'training');
const progress = computed(() => detector.value?.training ?? null);
const percent = computed(() => Math.round((progress.value?.fraction ?? 0) * 100));

// krátký stav sítě při hlídání (podrobnosti budou na stránce Anomálie)
const result = computed(() => (detector.value?.state === 'monitoring' ? state.detection : null));

const startError = ref('');
async function train() {
  startError.value = '';
  const answer = await startTraining();
  if (!answer.ok) startError.value = answer.error;
}
</script>

<template>
  <section class="panel">
    <h2>Detektor</h2>
    <div class="row line">
      <span class="state" :class="detector?.state">{{ label }}</span>
      <button class="primary" :disabled="!canControl || training" @click="train">Naučit</button>
    </div>

    <div v-if="training && progress" class="progress">
      <div class="bar"><div class="fill" :style="{ width: `${percent}%` }"></div></div>
      <span class="muted">{{ progress.message }}</span>
    </div>

    <p v-if="result" class="hint">
      Skóre {{ formatNumber(result.score, 3) }}, hranice {{ formatNumber(result.threshold, 3) }}:
      <strong :class="{ alarm: result.alarm }">{{ result.alarm ? 'anomálie' : 'normální provoz' }}</strong>
    </p>
    <p v-else-if="detector?.state === 'collecting'" class="hint muted">Čekám na 60 s souvislých dat.</p>
    <p v-else-if="detector?.state === 'untrained'" class="hint muted">Naučení trvá asi půl minuty, poruchy se během něj zamknou.</p>

    <p v-if="detector?.error" class="error">{{ detector.error }}</p>
    <p v-if="startError" class="error">{{ startError }}</p>
  </section>
</template>

<style scoped>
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
