<script setup>
// Stránka Anomálie: stav, skóre v čase s hranicí, naměřeno a odhad sítě, co se nejvíc liší,
// seznam anomálií a srovnání se z-score.
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { EXPECTED_CHARTS, QUANTITIES } from '../charts/quantities.js';
import AnomalyStatus from '../components/AnomalyStatus.vue';
import ScoreChart from '../components/ScoreChart.vue';
import TimelineLanes from '../components/TimelineLanes.vue';
import TimeChart from '../components/TimeChart.vue';
import DeviationPanel from '../components/DeviationPanel.vue';
import AnomalyList from '../components/AnomalyList.vue';
import ComparisonPanel from '../components/ComparisonPanel.vue';

const AXIS = 80; // šířka osy Y grafu skóre = šířka popisků časové osy pod ním
const { history, detectionHistory, showTruth, setShowTruth, startNewDemo, canControl } = useMachine();

/** Naměřené hodnoty spojené s odhadem sítě podle času (odhad je jen tam, kde detektor hlídal). */
function mergedRecords() {
  const expected = new Map(detectionHistory.map((e) => [e.t, e.expected]));
  return history.map((r) => {
    const merged = { t: r.t };
    const e = expected.get(r.t);
    for (const q of QUANTITIES) {
      merged[q.key] = r[q.key];
      merged[`expected_${q.key}`] = e ? e[q.key] : null;
    }
    return merged;
  });
}

const truth = computed({ get: () => showTruth.value, set: (v) => setShowTruth(v) });

function newDemo() {
  const ok = window.confirm(
    'Začít novou ukázku?\n\nVyčistí se seznam anomálií, srovnání se z-score a grafy detektoru. ' +
      'Starý seznam zůstane uložený v data/ pod názvem s datem a časem. Naučený model zůstává.',
  );
  if (ok) startNewDemo();
}
</script>

<template>
  <main class="layout">
    <AnomalyStatus class="status" />

    <section class="panel score data">
      <div class="panel-head">
        <h2>Skóre anomálie, 30 minut</h2>
        <div class="tools">
          <label class="switch">
            <input v-model="truth" type="checkbox" />
            <span>Ukázat skutečnou poruchu</span>
          </label>
          <button :disabled="!canControl" @click="newDemo">Nová ukázka</button>
        </div>
      </div>
      <ScoreChart :axis-size="AXIS" />
      <TimelineLanes :label-width="AXIS" :show-truth="truth" />
    </section>

    <div class="left">
    <section class="panel data">
      <h2>Naměřeno a odhad sítě</h2>
      <p class="muted sub">Plná čára = naměřeno, přerušovaná = odhad sítě, která danou veličinu nevidí a dopočítá ji z ostatních.</p>
      <div class="chart-grid">
        <TimeChart v-for="c in EXPECTED_CHARTS" :key="c.title" v-bind="c" :height="92" :source="mergedRecords" />
      </div>
    </section>

    <AnomalyList :show-truth="truth" />
    </div>

    <div class="side">
      <DeviationPanel />
      <ComparisonPanel v-if="truth" />
    </div>
  </main>
</template>

<style scoped>
.layout {
  display: grid;
  grid-template-columns: 380px minmax(0, 1fr) 380px;
  grid-template-areas:
    'status score score'
    'left left side';
  align-items: start;
  gap: 12px;
}
.status {
  grid-area: status;
  align-self: stretch;
}
.score {
  grid-area: score;
}
/* levý sloupec: naměřeno a odhad, pod tím seznam anomálií */
.left {
  grid-area: left;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
/* pravý sloupec přes oba spodní řádky: co se nejvíc liší a srovnání se z-score */
.side {
  grid-area: side;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.panel-head h2 {
  margin: 0;
}
.tools {
  display: flex;
  align-items: center;
  gap: 16px;
}
.switch {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.switch input {
  width: 18px;
  height: 18px;
  accent-color: var(--color-accent);
}
.sub {
  margin: -6px 0 6px;
  font-size: 0.85rem;
}
.chart-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px 20px;
}
@media (max-width: 1300px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'status' 'score' 'left' 'side';
  }
  .chart-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 700px) {
  .chart-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .panel-head {
    flex-wrap: wrap;
  }
}
</style>
