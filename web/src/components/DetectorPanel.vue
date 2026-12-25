<script setup>
// Detektor: stav a tlačítko „Naučit“ (učení přibude s neuronovou sítí, zatím neaktivní).
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';

const STATE_LABELS = {
  untrained: 'Nenaučeno',
  training: 'Učení',
  collecting: 'Sbírám data',
  monitoring: 'Hlídání',
  error: 'Chyba',
};
const { state } = useMachine();
const label = computed(() => STATE_LABELS[state.status?.detector?.state] ?? '–');
</script>

<template>
  <section class="panel">
    <h2>Detektor</h2>
    <div class="row line">
      <span class="state">{{ label }}</span>
      <button class="primary" disabled title="Učení zatím není k dispozici">Naučit</button>
    </div>
    <p class="hint muted">Učení zatím není k dispozici.</p>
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
.hint {
  margin: 6px 0 0;
  font-size: 0.85rem;
}
</style>
