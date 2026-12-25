<script setup>
// Ovládání stroje: zapnout / vypnout, žádané otáčky, program provozu.
import { computed, ref, watch } from 'vue';
import { useMachine } from '../composables/useMachine.js';

const { state, sendCommand, canControl } = useMachine();
const record = computed(() => state.lastRecord);
const running = computed(() => record.value?.running === true);
const programActive = computed(() => record.value?.programActive === true);

// rozepsaná hodnota žádaných otáček; dokud ji uživatel nemění, sleduje stroj
const draft = ref(1500);
const editing = ref(false);
watch(
  () => record.value?.speedSetpoint,
  (value) => {
    if (!editing.value && value != null) draft.value = Math.round(value);
  },
  { immediate: true },
);

const error = ref('');
async function send(tag, value) {
  error.value = '';
  const result = await sendCommand(tag, value);
  if (!result.ok) error.value = result.error;
  return result.ok;
}

async function applySetpoint() {
  const value = Number(draft.value);
  if (await send('speedSetpoint', value)) editing.value = false;
}
</script>

<template>
  <section class="panel">
    <h2>Ovládání</h2>

    <div class="row big">
      <span class="state" :class="{ on: running }">{{ running ? 'Běží' : 'Stojí' }}</span>
      <button
        :class="running ? 'danger' : 'primary'"
        :disabled="!canControl"
        @click="send('running', !running)"
      >
        {{ running ? 'Vypnout' : 'Zapnout' }}
      </button>
    </div>

    <label class="field">
      <span>Žádané otáčky <span class="muted">(0 až 1800 ot/min)</span></span>
      <input
        v-model.number="draft"
        type="range"
        min="0"
        max="1800"
        step="10"
        :disabled="!canControl"
        @input="editing = true"
      />
      <span class="row">
        <input
          v-model.number="draft"
          type="number"
          min="0"
          max="1800"
          step="10"
          :disabled="!canControl"
          @input="editing = true"
          @keyup.enter="applySetpoint"
        />
        <span class="muted">ot/min</span>
        <button :disabled="!canControl" @click="applySetpoint">Nastavit</button>
      </span>
    </label>

    <label class="switch">
      <input
        type="checkbox"
        :checked="programActive"
        :disabled="!canControl"
        @change="send('programActive', $event.target.checked)"
      />
      <span>Program provozu</span>
    </label>
    <p class="hint muted">Ruční změna otáček nebo vypnutí program ukončí.</p>

    <p v-if="error" class="error">{{ error }}</p>
  </section>
</template>

<style scoped>
.big {
  justify-content: space-between;
  margin-bottom: 12px;
}
.state {
  font-size: 1.4rem;
  font-weight: 600;
  color: var(--color-text-muted);
}
.state.on {
  color: var(--color-ok);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}
.switch {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 1.05rem;
  cursor: pointer;
}
.switch input {
  width: 20px;
  height: 20px;
  accent-color: var(--color-accent);
}
.hint {
  margin: 6px 0 0;
  font-size: 0.85rem;
}
</style>
