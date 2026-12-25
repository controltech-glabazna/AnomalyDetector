<script setup>
// Poruchy: režim Žádné / Ručně / Náhodně, při „Ručně“ typ, síla a zrychlení.
import { computed, ref, watch } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatNumber } from '../charts/helpers.js';

const MODES = [
  { value: 0, label: 'Žádné' },
  { value: 1, label: 'Ručně' },
  { value: 2, label: 'Náhodně' },
];
const TYPES = [
  { value: 1, label: 'Špička teploty' },
  { value: 2, label: 'Opotřebení ložiska' },
  { value: 3, label: 'Ucpané sání' },
  { value: 4, label: 'Zamrzlý senzor' },
];
const TYPE_NAMES = { 0: 'žádná', 1: 'špička teploty', 2: 'opotřebení ložiska', 3: 'ucpané sání', 4: 'zamrzlý senzor' };

const { state, sendCommand, canControl } = useMachine();
const record = computed(() => state.lastRecord);
const mode = computed(() => record.value?.faultMode ?? 0);
// během učení jsou poruchy zamčené
const locked = computed(() => state.status?.detector?.faultsLocked === true);
const enabled = computed(() => canControl.value && !locked.value);

// rozepsané hodnoty síly a zrychlení
const severity = ref(100);
const speedup = ref(1);
watch(() => record.value?.faultSeverity, (v) => v != null && (severity.value = v), { immediate: true });
watch(() => record.value?.faultSpeedup, (v) => v != null && (speedup.value = v), { immediate: true });

const error = ref('');
async function send(tag, value) {
  error.value = '';
  const result = await sendCommand(tag, value); // rozsah zkontroluje backend
  if (!result.ok) error.value = result.error;
}

const statusText = computed(() => {
  const r = record.value;
  if (!r) return '–';
  if (!r.faultActive) return mode.value === 2 ? 'Teď neběží, další přijde náhodně' : 'Žádná porucha neběží';
  return `Běží: ${TYPE_NAMES[r.faultType]}, síla ${formatNumber(r.faultSeverity, 0)} %, rozvinutí ${formatNumber(r.faultLevel, 0)} %`;
});
</script>

<template>
  <section class="panel">
    <h2>Poruchy</h2>

    <div class="segmented" role="group" aria-label="Režim poruch">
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

    <p v-if="locked" class="locked">Poruchy jsou během učení zamčené.</p>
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
        Opravit (vypnout poruchu)
      </button>

      <div class="field row">
        <span class="name">Síla</span>
        <input v-model.number="severity" type="number" min="0" max="100" step="5" :disabled="!enabled" @keyup.enter="send('faultSeverity', severity)" />
        <span class="muted">%</span>
        <button :disabled="!enabled" @click="send('faultSeverity', severity)">Nastavit</button>
      </div>
      <div class="field row">
        <span class="name">Zrychlení</span>
        <input v-model.number="speedup" type="number" min="1" max="10000" step="1" :disabled="!enabled" @keyup.enter="send('faultSpeedup', speedup)" />
        <span class="muted">×</span>
        <button :disabled="!enabled" @click="send('faultSpeedup', speedup)">Nastavit</button>
      </div>
      <p class="hint muted">Zrychluje jen rozvoj poruchy, ne čas stroje.</p>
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
