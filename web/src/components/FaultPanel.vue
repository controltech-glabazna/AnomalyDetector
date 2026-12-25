<script setup>
// Faults: mode None / Manual / Random, in "Manual" also type, severity and speedup.
import { computed, ref, watch } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatNumber } from '../charts/helpers.js';

const MODES = [
  { value: 0, label: 'None' },
  { value: 1, label: 'Manual' },
  { value: 2, label: 'Random' },
];
const TYPES = [
  { value: 1, label: 'Sensor spike' },
  { value: 2, label: 'Bearing wear' },
  { value: 3, label: 'Clogged intake' },
  { value: 4, label: 'Frozen sensor' },
];
const TYPE_NAMES = { 0: 'none', 1: 'sensor spike', 2: 'bearing wear', 3: 'clogged intake', 4: 'frozen sensor' };

const { state, sendCommand, canControl } = useMachine();
const record = computed(() => state.lastRecord);
const mode = computed(() => record.value?.faultMode ?? 0);
// faults are locked during training
const locked = computed(() => state.status?.detector?.faultsLocked === true);
const enabled = computed(() => canControl.value && !locked.value);

// severity and speedup being edited
const severity = ref(100);
const speedup = ref(1);
watch(() => record.value?.faultSeverity, (v) => v != null && (severity.value = v), { immediate: true });
watch(() => record.value?.faultSpeedup, (v) => v != null && (speedup.value = v), { immediate: true });

const error = ref('');
async function send(tag, value) {
  error.value = '';
  const result = await sendCommand(tag, value); // the backend checks the range
  if (!result.ok) error.value = result.error;
}

const statusText = computed(() => {
  const r = record.value;
  if (!r) return '–';
  if (!r.faultActive) return mode.value === 2 ? 'None now, the next one comes at random' : 'No fault is running';
  return `Running: ${TYPE_NAMES[r.faultType]}, severity ${formatNumber(r.faultSeverity, 0)} %, developed ${formatNumber(r.faultLevel, 0)} %`;
});
</script>

<template>
  <section class="panel">
    <h2>Faults</h2>

    <div class="segmented" role="group" aria-label="Fault mode">
      <button
        v-for="m in MODES"
        :key="m.value"
        :class="{ selected: mode === m.value }"
        :aria-pressed="mode === m.value"
        :disabled="!enabled"
        @click="send('faultMode', m.value)"
      >
        {{ m.label }}
      </button>
    </div>

    <p v-if="locked" class="locked">Faults are locked during training.</p>
    <p class="status" :class="{ active: record?.faultActive }">{{ statusText }}</p>

    <template v-if="mode === 1">
      <div class="types">
        <button
          v-for="t in TYPES"
          :key="t.value"
          :class="{ selected: record?.faultActive && record?.faultType === t.value }"
          :disabled="!enabled"
          @click="send('faultType', t.value)"
        >
          {{ t.label }}
        </button>
      </div>
      <button class="repair" :disabled="!enabled || !record?.faultActive" @click="send('faultType', 0)">
        Repair (turn the fault off)
      </button>

      <div class="field row">
        <span class="name">Severity</span>
        <input v-model.number="severity" type="number" min="0" max="100" step="5" :disabled="!enabled" @keyup.enter="send('faultSeverity', severity)" />
        <span class="muted">%</span>
        <button :disabled="!enabled" @click="send('faultSeverity', severity)">Set</button>
      </div>
      <div class="field row">
        <span class="name">Speedup</span>
        <input v-model.number="speedup" type="number" min="1" max="10000" step="1" :disabled="!enabled" @keyup.enter="send('faultSpeedup', speedup)" />
        <span class="muted">×</span>
        <button :disabled="!enabled" @click="send('faultSpeedup', speedup)">Set</button>
      </div>
      <p class="hint muted">Speeds up only the fault development, not the machine time.</p>
    </template>

    <p v-if="error" class="error">{{ error }}</p>
  </section>
</template>

<style scoped>
.segmented {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0;
  border: 1px solid var(--color-border-strong);
  border-radius: 8px;
  overflow: hidden;
}
.segmented button {
  border: none;
  border-radius: 0;
  border-right: 1px solid var(--color-border-strong);
}
.segmented button:last-child {
  border-right: none;
}
button.selected {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-on-accent);
}
.locked {
  margin: 12px 0 0;
  color: var(--color-warning);
}
.status {
  margin: 12px 0;
  font-size: 1.05rem;
}
.status.active {
  color: var(--color-warning);
  font-weight: 600;
}
.types {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 8px;
}
.repair {
  width: 100%;
  margin-bottom: 12px;
}
.field {
  margin-bottom: 8px;
}
.name {
  width: 5.5em;
}
.hint {
  margin: 4px 0 0;
  font-size: 0.85rem;
}
</style>
