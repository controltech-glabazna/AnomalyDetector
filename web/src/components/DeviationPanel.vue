<script setup>
// Co se nejvíc liší: podíl veličin na odchylce (z poměrů k hranicím) a u veličin nad hranicí poměr k ní.
// Popis odchylky větou je v panelu Stav a v seznamu anomálií.
// Je to nápověda, kde hledat, ne určení poruchy.
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatNumber } from '../charts/helpers.js';
import { QUANTITIES } from '../charts/quantities.js';

const { state } = useMachine();
const result = computed(() => (state.status?.detector?.state === 'monitoring' ? state.detection : null));

const rows = computed(() => {
  const r = result.value;
  if (!r) return [];
  return QUANTITIES.map((q) => ({
    ...q,
    share: r.contributions?.[q.key] ?? 0,
    ratio: r.ratios?.[q.key] ?? 0,
  })).sort((a, b) => b.share - a.share);
});
</script>

<template>
  <section class="panel">
    <h2>Co se nejvíc liší</h2>
    <template v-if="rows.length">
      <div v-for="row in rows" :key="row.key" class="row-item">
        <div class="line">
          <span class="name">{{ row.label }}</span>
          <span class="value">
            <span v-if="row.ratio > 1" class="over">{{ formatNumber(row.ratio, 1) }}× hranice · </span>{{ formatNumber(row.share * 100, 0) }} %
          </span>
        </div>
        <div class="bar"><div class="fill" :style="{ width: `${row.share * 100}%`, background: `var(${row.color})` }"></div></div>
      </div>
      <p class="note muted">Podíl ukazuje, kde se data nejvíc liší od naučeného normálu. Příčinu neurčuje.</p>
    </template>
    <p v-else class="muted">Detektor teď nehlídá.</p>
  </section>
</template>

<style scoped>
.row-item {
  margin-bottom: 5px;
}
.line {
  display: flex;
  justify-content: space-between;
  font-size: 0.95rem;
}
.value {
  font-variant-numeric: tabular-nums;
}
.bar {
  height: 8px;
  border-radius: 4px;
  background: var(--color-control);
  overflow: hidden;
  margin-top: 3px;
}
.fill {
  height: 100%;
  border-radius: 4px;
}
.over {
  color: var(--color-warning);
}
.note {
  margin: 8px 0 0;
  font-size: 0.8rem;
}
</style>
