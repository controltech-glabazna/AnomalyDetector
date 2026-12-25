<script setup>
// Stránka Stroj: aktuální hodnoty, grafy za 30 minut, kmitání, ovládání, poruchy a detektor.
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { formatNumber } from '../charts/helpers.js';
import ValueTile from '../components/ValueTile.vue';
import TimeChart from '../components/TimeChart.vue';
import WaveformChart from '../components/WaveformChart.vue';
import ControlPanel from '../components/ControlPanel.vue';
import FaultPanel from '../components/FaultPanel.vue';
import DetectorPanel from '../components/DetectorPanel.vue';
import { MACHINE_CHARTS } from '../charts/quantities.js';

const { state } = useMachine();
const r = computed(() => state.lastRecord ?? {});
</script>

<template>
  <main class="layout">
    <div class="tiles data">
      <ValueTile label="Otáčky" :value="r.speed" unit="ot/min" :decimals="0" color="--chart-speed" :note="r.speedSetpoint != null ? `žádané ${formatNumber(r.speedSetpoint, 0)}` : ''" />
      <ValueTile label="Tlak" :value="r.pressure" unit="bar" :decimals="2" color="--chart-pressure" />
      <ValueTile label="Proud" :value="r.current" unit="A" :decimals="1" color="--chart-current" />
      <ValueTile label="Teplota" :value="r.temperature" unit="°C" :decimals="1" color="--chart-temperature" />
      <ValueTile label="RMS kmitání" :value="r.rms" unit="mm/s" :decimals="2" color="--chart-rms" />
      <ValueTile label="Crest factor" :value="r.crest" :decimals="2" color="--chart-crest" note="špička / RMS" />
    </div>

    <div class="main">
      <section class="panel data">
        <h2>Posledních 30 minut</h2>
        <div class="chart-grid">
          <TimeChart v-for="c in MACHINE_CHARTS" :key="c.title" v-bind="c" />
        </div>
      </section>

      <section class="panel data">
        <h2>Kmitání, poslední 1 s (2048 vzorků)</h2>
        <WaveformChart />
      </section>
    </div>

    <div class="side">
      <ControlPanel />
      <FaultPanel />
      <DetectorPanel />
    </div>
  </main>
</template>

<style scoped>
.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 380px;
  grid-template-areas:
    'tiles tiles'
    'main side';
  align-items: start;
  gap: 12px;
}
.main {
  grid-area: main;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.tiles {
  grid-area: tiles;
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 12px;
}
.chart-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 20px;
}
.side {
  grid-area: side;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

@media (max-width: 1300px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'tiles' 'main' 'side';
  }
  .tiles {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 700px) {
  .tiles,
  .chart-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
