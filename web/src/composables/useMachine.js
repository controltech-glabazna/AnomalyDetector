// Connection to the backend over WebSocket. One connection for the whole page,
// reconnects by itself after an outage. Exposes reactive state for the components.

import { reactive, computed, ref } from 'vue';

const HISTORY_MS = 30 * 60 * 1000;
const RECONNECT_MS = 2000;
const CLIENT_STALE_MS = 4000; // when no record arrives for 4 s, data is out of date by the browser as well

// history is a plain array (making 1800 records reactive would be a waste);
// the charts watch `revision`, which goes up with every change
const history = [];
const revision = ref(0);
// detection results for 30 min (score, alarms of the detector and z-score, estimates); same as the history
const detectionHistory = [];
const detectionRevision = ref(0);
// when the algorithm was switched in the last 30 min: { t, algorithm } (drawn into the detector charts)
const switches = [];

function setSwitches(list) {
  switches.length = 0;
  switches.push(...(list ?? []));
}

// "Show actual fault": separate for each browser window, remembered by the browser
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
    // without browser storage the choice is just not remembered
  }
}

const state = reactive({
  wsConnected: false,
  status: null, // state from the backend: { opcua, dataStale, lastRecordTime, detector }
  lastRecord: null,
  waveform: null, // { t, samples }
  detection: null, // last detection result (score, limit, shares, z-score)
  anomalyLog: null, // list of anomalies, actual faults and the comparison with z-score
  lastRecordAt: 0, // when the record arrived (browser clock)
  now: Date.now(), // ticks every second (time window of the charts, "X s ago")
});

let ws = null;
let started = false;
let nextCommandId = 0;
let trainResolve = null;
let switchResolve = null;
const pendingCommands = new Map();

function connect() {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${protocol}://${location.host}/ws`);
  ws.onopen = () => {
    state.wsConnected = true;
  };
  ws.onclose = () => {
    state.wsConnected = false;
    for (const resolve of pendingCommands.values()) resolve({ ok: false, error: 'The connection to the server was lost' });
    pendingCommands.clear();
    setTimeout(connect, RECONNECT_MS);
  };
  ws.onmessage = (event) => handleMessage(JSON.parse(event.data));
}

function pushRecord(record) {
  const last = history[history.length - 1];
  if (last && record.t <= last.t) return; // safeguard against duplicates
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
      setSwitches(message.switches);
      detectionRevision.value++;
      state.lastRecord = history[history.length - 1] ?? null;
      // the snapshot is history, not a new measurement; the next record decides whether data is current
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
      // new demo: empty list, comparison and detector charts
      state.anomalyLog = message.anomalyLog;
      state.detection = null;
      detectionHistory.length = 0;
      setSwitches([]);
      detectionRevision.value++;
      break;
    case 'algorithmSwitch':
      // another algorithm watches from now on; the charts keep the history
      setSwitches(message.switches);
      state.anomalyLog = message.anomalyLog;
      state.detection = null;
      detectionRevision.value++;
      break;
    case 'algorithmResult':
      switchResolve?.({ ok: message.ok, error: message.error });
      switchResolve = null;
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
 * Sends a command (tag write) and waits for the backend reply.
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
function sendCommand(tag, value) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'No connection to the server' });
  const id = ++nextCommandId;
  return new Promise((resolve) => {
    pendingCommands.set(id, resolve);
    ws.send(JSON.stringify({ type: 'command', id, tag, value }));
    setTimeout(() => {
      if (pendingCommands.delete(id)) resolve({ ok: false, error: 'The server did not respond' });
    }, 5000);
  });
}

/** Starts the training ("Learn"). Progress then arrives in the detector state. */
function startTraining() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'No connection to the server' });
  return new Promise((resolve) => {
    trainResolve = resolve;
    ws.send(JSON.stringify({ type: 'train' }));
    setTimeout(() => {
      if (trainResolve === resolve) {
        trainResolve = null;
        resolve({ ok: false, error: 'The server did not respond' });
      }
    }, 5000);
  });
}

/** Chooses the algorithm. The choice is kept by the backend and arrives in the detector state of all windows. */
function setAlgorithm(algorithm) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'No connection to the server' });
  return new Promise((resolve) => {
    switchResolve = resolve;
    ws.send(JSON.stringify({ type: 'setAlgorithm', algorithm }));
    setTimeout(() => {
      if (switchResolve === resolve) {
        switchResolve = null;
        resolve({ ok: false, error: 'The server did not respond' });
      }
    }, 5000);
  });
}

/** "New demo": the backend clears the anomaly list and the detector charts (and renames the old file). */
function startNewDemo() {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'newDemo' }));
}

// --- derived states ---

/** Why data is out of date (null = it is live). */
const staleReason = computed(() => {
  if (!state.wsConnected) return 'No connection to the server';
  if (!state.status || state.status.opcua !== 'connected') return 'The simulator is not connected';
  if (state.status.dataStale || state.now - state.lastRecordAt > CLIENT_STALE_MS) return 'The simulator is not sending data';
  return null;
});
const isLive = computed(() => staleReason.value === null);
/** Minutes until the temperature estimate is available (gradient boosting only), null = available or not monitoring. */
const temperatureReadyInMin = computed(() => {
  const d = state.status?.detector;
  return d?.state === 'monitoring' ? d.temperatureReadyInMin ?? null : null;
});
const temperatureNote = computed(() =>
  temperatureReadyInMin.value === null ? null : `Temperature estimate available in ${temperatureReadyInMin.value} min`,
);
/** Commands can be sent only when the backend is connected to the simulator. */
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
    state, history, revision, detectionHistory, detectionRevision, switches, sendCommand, startTraining, setAlgorithm, startNewDemo,
    showTruth, setShowTruth, temperatureReadyInMin, temperatureNote, staleReason, isLive, canControl,
  };
}
