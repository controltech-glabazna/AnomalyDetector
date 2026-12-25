// Spojení s backendem přes WebSocket. Jedno spojení pro celou stránku,
// po výpadku se samo znovu připojí. Vystavuje reaktivní stav pro komponenty.

import { reactive, computed, ref } from 'vue';

const HISTORY_MS = 30 * 60 * 1000;
const RECONNECT_MS = 2000;
const CLIENT_STALE_MS = 4000; // když 4 s nepřijde záznam, data nejsou aktuální ani podle prohlížeče

// historie je obyčejné array (1800 záznamů by bylo zbytečné dělat reaktivní);
// grafy sledují `revision`, které se zvýší při každé změně
const history = [];
const revision = ref(0);
// výsledky detektoru za 30 min (skóre, hlášení sítě a z-score, odhad veličin); stejně jako historie
const detectionHistory = [];
const detectionRevision = ref(0);

// „Ukázat skutečnou poruchu“: zvlášť pro každé okno prohlížeče, pamatuje si ho prohlížeč
function loadShowTruth() {
  try {
    return localStorage.getItem('showTruth') !== 'false';
  } catch {
    return true;
  }
}
const showTruth = ref(loadShowTruth());
function setShowTruth(value) {
  showTruth.value = value;
  try {
    localStorage.setItem('showTruth', String(value));
  } catch {
    // bez úložiště prohlížeče se volba jen nezapamatuje
  }
}

const state = reactive({
  wsConnected: false,
  status: null, // stav z backendu: { opcua, dataStale, lastRecordTime, detector }
  lastRecord: null,
  waveform: null, // { t, samples }
  detection: null, // poslední výsledek sítě (skóre, hranice, podíly, z-score)
  anomalyLog: null, // seznam anomálií, skutečné poruchy a srovnání se z-score
  lastRecordAt: 0, // kdy záznam přišel (hodiny prohlížeče)
  now: Date.now(), // tiká každou sekundu (časové okno grafů, „před X s“)
});

let ws = null;
let started = false;
let nextCommandId = 0;
let trainResolve = null;
const pendingCommands = new Map();

function connect() {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${protocol}://${location.host}/ws`);
  ws.onopen = () => {
    state.wsConnected = true;
  };
  ws.onclose = () => {
    state.wsConnected = false;
    for (const resolve of pendingCommands.values()) resolve({ ok: false, error: 'Spojení se serverem se přerušilo' });
    pendingCommands.clear();
    setTimeout(connect, RECONNECT_MS);
  };
  ws.onmessage = (event) => handleMessage(JSON.parse(event.data));
}

function pushRecord(record) {
  const last = history[history.length - 1];
  if (last && record.t <= last.t) return; // pojistka proti zdvojení
  history.push(record);
  const oldest = record.t - HISTORY_MS;
  let drop = 0;
  while (drop < history.length && history[drop].t < oldest) drop++;
  if (drop) history.splice(0, drop);
}

function pushDetection(entry) {
  const last = detectionHistory[detectionHistory.length - 1];
  if (last && entry.t <= last.t) return;
  detectionHistory.push(entry);
  const oldest = entry.t - HISTORY_MS;
  let drop = 0;
  while (drop < detectionHistory.length && detectionHistory[drop].t < oldest) drop++;
  if (drop) detectionHistory.splice(0, drop);
}

function handleMessage(message) {
  switch (message.type) {
    case 'snapshot':
      history.length = 0;
      for (const record of message.history) pushRecord(record);
      state.status = message.status;
      state.waveform = message.waveform;
      state.detection = message.detection ?? null;
      state.anomalyLog = message.anomalyLog ?? null;
      detectionHistory.length = 0;
      for (const entry of message.detectionHistory ?? []) pushDetection(entry);
      detectionRevision.value++;
      state.lastRecord = history[history.length - 1] ?? null;
      // snapshot je historie, ne nové měření; aktuálnost určí až příští záznam
      state.lastRecordAt = message.status.dataStale ? 0 : Date.now();
      revision.value++;
      break;
    case 'record':
      pushRecord(message.record);
      state.lastRecord = message.record;
      state.waveform = message.waveform;
      state.lastRecordAt = Date.now();
      revision.value++;
      break;
    case 'status':
      state.status = message.status;
      break;
    case 'detection':
      state.detection = message.result;
      pushDetection(message.entry);
      detectionRevision.value++;
      break;
    case 'anomalyLog':
      state.anomalyLog = message.anomalyLog;
      break;
    case 'demoReset':
      // nová ukázka: prázdný seznam, srovnání i grafy detektoru
      state.anomalyLog = message.anomalyLog;
      state.detection = null;
      detectionHistory.length = 0;
      detectionRevision.value++;
      break;
    case 'trainResult':
      trainResolve?.({ ok: message.ok, error: message.error });
      trainResolve = null;
      break;
    case 'commandResult': {
      const resolve = pendingCommands.get(message.id);
      pendingCommands.delete(message.id);
      resolve?.({ ok: message.ok, error: message.error });
      break;
    }
  }
}

/**
 * Pošle povel (zápis tagu) a počká na odpověď backendu.
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
function sendCommand(tag, value) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'Bez spojení se serverem' });
  const id = ++nextCommandId;
  return new Promise((resolve) => {
    pendingCommands.set(id, resolve);
    ws.send(JSON.stringify({ type: 'command', id, tag, value }));
    setTimeout(() => {
      if (pendingCommands.delete(id)) resolve({ ok: false, error: 'Server neodpověděl' });
    }, 5000);
  });
}

/** Spustí učení („Naučit“). Průběh pak chodí ve stavu detektoru. */
function startTraining() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'Bez spojení se serverem' });
  return new Promise((resolve) => {
    trainResolve = resolve;
    ws.send(JSON.stringify({ type: 'train' }));
    setTimeout(() => {
      if (trainResolve === resolve) {
        trainResolve = null;
        resolve({ ok: false, error: 'Server neodpověděl' });
      }
    }, 5000);
  });
}

/** „Nová ukázka“: backend vyčistí seznam anomálií a grafy detektoru (starý soubor přejmenuje). */
function startNewDemo() {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'newDemo' }));
}

// --- odvozené stavy ---

/** Proč data nejsou aktuální (null = jsou živá). */
const staleReason = computed(() => {
  if (!state.wsConnected) return 'Bez spojení se serverem';
  if (!state.status || state.status.opcua !== 'connected') return 'Simulátor není připojený';
  if (state.status.dataStale || state.now - state.lastRecordAt > CLIENT_STALE_MS) return 'Simulátor neposílá data';
  return null;
});
const isLive = computed(() => staleReason.value === null);
/** Povely jdou poslat, jen když je backend spojený se simulátorem. */
const canControl = computed(() => state.wsConnected && state.status?.opcua === 'connected');

export function useMachine() {
  if (!started) {
    started = true;
    connect();
    setInterval(() => {
      state.now = Date.now();
    }, 1000);
  }
  return {
    state, history, revision, detectionHistory, detectionRevision, sendCommand, startTraining, startNewDemo,
    showTruth, setShowTruth, staleReason, isLive, canControl,
  };
}
