<script setup>
// Machine page: current values, 30-minute charts, vibration, controls, faults and the detector.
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
      <ValueTile label="Speed" :value="r.speed" unit="rpm" :decimals="0" color="--chart-speed" :note="r.speedSetpoint != null ? `setpoint ${formatNumber(r.speedSetpoint, 0)}` : ''" />
      <ValueTile label="Pressure" :value="r.pressure" unit="bar" :decimals="2" color="--chart-pressure" />
      <ValueTile label="Current" :value="r.current" unit="A" :decimals="1" color="--chart-current" />
      <ValueTile label="Temperature" :value="r.temperature" unit="°C" :decimals="1" color="--chart-temperature" />
      <ValueTile label="Vibration RMS" :value="r.rms" unit="mm/s" :decimals="2" color="--chart-rms" />
      <ValueTile label="Crest factor" :value="r.crest" :decimals="2" color="--chart-crest" note="peak / RMS" />
    </div>

    <div class="main">
      <section class="panel data">
        <h2>Last 30 minutes</h2>
        <div class="chart-grid">
          <TimeChart v-for="c in MACHINE_CHARTS" :key="c.title" v-bind="c" />
        </div>
      </section>

      <section class="panel data">
        <h2>Vibration, last 1 s (2,048 samples)</h2>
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
