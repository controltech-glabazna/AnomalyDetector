<script setup>
// App frame: header with the Machine / Anomalies tabs, connection status and a warning when data is out of date.
// The page is chosen by the address after # (/#/machine, /#/anomalies), so each can be opened in its own window.
import { computed, onBeforeUnmount, ref } from 'vue';
import { useMachine } from './composables/useMachine.js';
import { formatTime } from './charts/helpers.js';
import MachinePage from './pages/MachinePage.vue';
import AnomalyPage from './pages/AnomalyPage.vue';

const PAGES = { machine: { title: 'Machine', component: MachinePage }, anomalies: { title: 'Anomalies', component: AnomalyPage } };

function pageFromHash() {
  const key = location.hash.replace(/^#\/?/, '');
  return PAGES[key] ? key : 'machine';
}
const page = ref(pageFromHash());
const onHash = () => {
  page.value = pageFromHash();
  document.title = `${PAGES[page.value].title} · pump`;
};
window.addEventListener('hashchange', onHash);
onHash();
onBeforeUnmount(() => window.removeEventListener('hashchange', onHash));

const { state, staleReason, isLive } = useMachine();
const lastTime = computed(() => state.lastRecord?.t ?? null);
const staleText = computed(() => {
  if (!staleReason.value) return '';
  if (!lastTime.value) return `${staleReason.value}. No data has arrived yet.`;
  const ago = Math.max(0, Math.round((state.now - lastTime.value) / 1000));
  return `${staleReason.value}. Data is out of date, last received at ${formatTime(lastTime.value)} (${ago} s ago).`;
});
</script>

<template>
  <div class="page" :class="{ stale: !isLive }">
    <header class="header">
      <div class="title">
        <h1>Pump</h1>
        <nav class="tabs" aria-label="Pages">
          <a v-for="(p, key) in PAGES" :key="key" :href="`#/${key}`" :class="{ active: page === key }" :aria-current="page === key ? 'page' : undefined">
            {{ p.title }}
          </a>
        </nav>
      </div>
      <div class="connection" :class="isLive ? 'live' : 'down'" role="status">
        <span class="dot" aria-hidden="true"></span>
        {{ isLive ? 'Live data' : 'Data out of date' }}
      </div>
      <div class="clock">{{ formatTime(lastTime) }}</div>
    </header>

    <div v-if="staleText" class="banner" role="alert">⚠ {{ staleText }}</div>

    <component :is="PAGES[page].component" />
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
.title {
  display: flex;
  align-items: center;
  gap: 20px;
}
.header h1 {
  margin: 0;
  font-size: 1.6rem;
}
.tabs {
  display: flex;
  border: 1px solid var(--color-border-strong);
  border-radius: 8px;
  overflow: hidden;
}
.tabs a {
  padding: 6px 18px;
  color: var(--color-text);
  text-decoration: none;
  font-size: 1.05rem;
  border-right: 1px solid var(--color-border-strong);
}
.tabs a:last-child {
  border-right: none;
}
.tabs a:hover {
  background: var(--color-control-hover);
}
.tabs a.active {
  background: var(--color-accent);
  color: var(--color-on-accent);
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
@media (max-width: 700px) {
  .page {
    padding: 12px 16px;
  }
  .header {
    flex-wrap: wrap;
  }
}
</style>
