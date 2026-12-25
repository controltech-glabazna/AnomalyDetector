<script setup>
// Stránka Stroj: aktuální hodnoty, grafy za 30 minut, kmitání, ovládání, poruchy a detektor.
import { computed } from 'vue';
import { useMachine } from './composables/useMachine.js';
import { formatNumber, formatTime } from './charts/helpers.js';
import ValueTile from './components/ValueTile.vue';
import TimeChart from './components/TimeChart.vue';
import WaveformChart from './components/WaveformChart.vue';
import ControlPanel from './components/ControlPanel.vue';
import FaultPanel from './components/FaultPanel.vue';
import DetectorPanel from './components/DetectorPanel.vue';

const { state, staleReason, isLive } = useMachine();
const r = computed(() => state.lastRecord ?? {});

const lastTime = computed(() => state.lastRecord?.t ?? null);
const staleText = computed(() => {
  if (!staleReason.value) return '';
  if (!lastTime.value) return `${staleReason.value}. Zatím nepřišla žádná data.`;
  const ago = Math.max(0, Math.round((state.now - lastTime.value) / 1000));
  return `${staleReason.value}. Data nejsou aktuální, poslední ${formatTime(lastTime.value)} (před ${ago} s).`;
});

// výchozí rozsahy os podle běžných hodnot (zdravý stroj 0 až 1800 ot/min)
const charts = [
  { title: 'Otáčky', unit: 'ot/min', decimals: 0, defaultRange: [0, 2000], series: [
    { key: 'speed', label: 'Otáčky', color: '--chart-speed' },
    { key: 'speedSetpoint', label: 'Žádané', color: '--chart-setpoint', dash: true },
  ] },
  { title: 'Tlak', unit: 'bar', decimals: 2, defaultRange: [0, 7], series: [{ key: 'pressure', label: 'Tlak', color: '--chart-pressure' }] },
  { title: 'Proud', unit: 'A', decimals: 1, defaultRange: [0, 25], series: [{ key: 'current', label: 'Proud', color: '--chart-current' }] },
  { title: 'Teplota', unit: '°C', decimals: 1, defaultRange: [0, 100], series: [{ key: 'temperature', label: 'Teplota', color: '--chart-temperature' }] },
  { title: 'RMS kmitání', unit: 'mm/s', decimals: 2, defaultRange: [0, 3], series: [{ key: 'rms', label: 'RMS', color: '--chart-rms' }] },
  { title: 'Crest factor', unit: '', decimals: 2, defaultRange: [0, 6], series: [{ key: 'crest', label: 'Crest factor', color: '--chart-crest' }] },
];
</script>

<template>
  <div class="page" :class="{ stale: !isLive }">
    <header class="header">
      <div>
        <h1>Čerpadlo</h1>
        <span class="muted">Stroj</span>
      </div>
      <div class="connection" :class="isLive ? 'live' : 'down'" role="status">
        <span class="dot" aria-hidden="true"></span>
        {{ isLive ? 'Živá data' : 'Data nejsou aktuální' }}
      </div>
      <div class="clock">{{ formatTime(lastTime) }}</div>
    </header>

    <div v-if="staleText" class="banner" role="alert">⚠ {{ staleText }}</div>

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
      <section class="panel charts data">
        <h2>Posledních 30 minut</h2>
        <div class="chart-grid">
          <TimeChart v-for="c in charts" :key="c.title" v-bind="c" />
        </div>
      </section>

      <section class="panel waveform data">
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
  </div>
</template>

<style scoped>
.page {
  max-width: 1920px;
  margin: 0 auto;
  padding: 16px 24px 24px;
}
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
}
.header h1 {
  display: inline;
  margin: 0 12px 0 0;
  font-size: 1.6rem;
}
.connection {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 1.15rem;
  font-weight: 600;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--color-border-strong);
}
.connection .dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
}
.connection.live .dot {
  background: var(--color-ok);
}
.connection.down {
  color: var(--color-on-danger);
  background: var(--color-danger);
  border-color: var(--color-danger);
}
.connection.down .dot {
  background: var(--color-on-danger);
}
.clock {
  font-size: 1.4rem;
  font-variant-numeric: tabular-nums;
}

.banner {
  background: var(--color-danger-surface);
  border: 2px solid var(--color-danger);
  color: var(--color-text);
  border-radius: 10px;
  padding: 12px 16px;
  font-size: 1.15rem;
  font-weight: 600;
  margin-bottom: 12px;
}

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

/* data nejsou aktuální: hodnoty a grafy zešednou */
.stale .data {
  filter: grayscale(1);
  opacity: 0.45;
}
/* stav v ovládání je jen poslední známý, ovládání je zamčené */
.stale .side {
  filter: grayscale(1);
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
  .page {
    padding: 12px 16px;
  }
  .tiles,
  .chart-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .header {
    flex-wrap: wrap;
  }
}
</style>
