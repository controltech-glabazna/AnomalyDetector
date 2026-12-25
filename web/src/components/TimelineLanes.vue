<script setup>
// Časová osa pod grafem skóre: kdy hlásila síť, kdy z-score a kdy opravdu běžela porucha.
// Stejné časové okno (30 min končících „teď“) a stejný levý okraj jako graf skóre.
import { computed } from 'vue';
import { useMachine } from '../composables/useMachine.js';
import { FAULT_NAMES } from '../charts/quantities.js';
import { formatTime } from '../charts/helpers.js';

const props = defineProps({
  labelWidth: { type: Number, default: 80 }, // = šířka osy Y grafu skóre
  showTruth: { type: Boolean, default: true },
});

const WINDOW_MS = 30 * 60 * 1000;
const { state, history, revision, detectionHistory, detectionRevision } = useMachine();

/** Souvislé úseky, kdy key(záznam) platí; mezera v datech úsek ukončí. */
function runs(records, active, label) {
  const out = [];
  let current = null;
  let previous = null;
  for (const r of records) {
    const gap = previous !== null && r.t - previous.t > 2500;
    if (current && (!active(r) || gap)) {
      current.end = previous.t;
      out.push(current);
      current = null;
    }
    if (active(r) && !current) current = { start: r.t, label: label(r) };
    previous = r;
  }
  if (current) {
    current.end = previous.t;
    out.push(current);
  }
  return out;
}

const lanes = computed(() => {
  revision.value; // přepočítat při nových datech
  detectionRevision.value;
  const from = state.now - WINDOW_MS;
  const position = (seg) => {
    const left = Math.max(0, (seg.start - from) / WINDOW_MS) * 100;
    const right = Math.min(1, (seg.end + 1000 - from) / WINDOW_MS) * 100;
    return { ...seg, left, width: Math.max(0.2, right - left) };
  };
  const visible = (seg) => seg.end >= from;
  const result = [
    { key: 'net', title: 'Síť', segments: runs(detectionHistory, (e) => e.alarm, () => 'hlášení sítě') },
    { key: 'zscore', title: 'Z-score', segments: runs(detectionHistory, (e) => e.zAlarm, () => 'hlášení z-score') },
  ];
  if (props.showTruth) {
    result.push({
      key: 'fault',
      title: 'Porucha',
      note: true,
      segments: runs(history, (r) => r.faultActive === true && r.faultType > 0, (r) => FAULT_NAMES[r.faultType] ?? 'porucha'),
    });
  }
  return result.map((lane) => ({ ...lane, segments: lane.segments.filter(visible).map(position) }));
});
</script>

<template>
  <div class="lanes">
    <div v-for="lane in lanes" :key="lane.key" class="lane">
      <span class="label" :style="{ width: `${labelWidth}px` }">{{ lane.title }}<sup v-if="lane.note">*</sup></span>
      <div class="track">
        <span
          v-for="(seg, i) in lane.segments"
          :key="i"
          class="segment"
          :class="lane.key"
          :style="{ left: `${seg.left}%`, width: `${seg.width}%` }"
          :title="`${seg.label}: ${formatTime(seg.start)} – ${formatTime(seg.end)}`"
        ></span>
      </div>
    </div>
    <p v-if="showTruth" class="note muted">* skutečná porucha ze simulátoru, slouží jen k vyhodnocení, detektor ji nevidí</p>
  </div>
</template>

<style scoped>
.lanes {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 6px;
}
.lane {
  display: flex;
  align-items: center;
}
.label {
  flex: none;
  font-size: 0.9rem;
  color: var(--color-text-muted);
}
.track {
  position: relative;
  flex: 1;
  height: 16px;
  margin-right: 12px; /* = pravý okraj grafu skóre */
  background: var(--lane-empty);
  border-radius: 3px;
}
.segment {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 3px;
}
.segment.net {
  background: var(--lane-net);
}
.segment.zscore {
  background: var(--lane-zscore);
}
.segment.fault {
  background: var(--lane-fault);
}
.note {
  margin: 2px 0 0;
  font-size: 0.8rem;
}
</style>
