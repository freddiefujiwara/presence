<script setup>
import { onMounted, onUnmounted, ref } from "vue";
import { usePresenceStore } from "@/stores/presence";

const presence = usePresenceStore();
const events = ref(null);
const loading = ref(true);
let requestEpoch = 0;
const formatter = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Tokyo",
});

function timestamp(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatter.format(date);
}

async function load() {
  loading.value = true;
  const epoch = ++requestEpoch;
  const result = await presence.listEvents();
  if (epoch !== requestEpoch) return;
  events.value = result;
  loading.value = false;
}

// Don't leave history on a page that the browser may restore after logout.
function hideEvents() {
  requestEpoch++;
  events.value = null;
  loading.value = true;
}
function onPageShow(event) {
  if (event.persisted) window.location.reload();
}
onMounted(() => {
  window.addEventListener("pagehide", hideEvents);
  window.addEventListener("pageshow", onPageShow);
  load();
});
onUnmounted(() => {
  hideEvents();
  window.removeEventListener("pagehide", hideEvents);
  window.removeEventListener("pageshow", onPageShow);
});
</script>

<template>
  <section class="table-wrap" aria-labelledby="events-title" :aria-busy="loading">
    <h2 class="section-title" id="events-title">イベント履歴</h2>
    <p v-if="loading" class="meta" role="status">読み込み中…</p>
    <template v-else-if="events === null">
      <p class="error" role="alert">イベント履歴を取得できませんでした。</p>
      <button type="button" class="theme-toggle" @click="load">再試行</button>
    </template>
    <p v-else-if="!events.length" class="meta">イベントはまだありません。</p>
    <template v-else>
      <p class="meta scroll-hint">横にスクロールすると緯度・経度も表示できます。</p>
      <div class="events-scroll" tabindex="0" role="region" aria-label="イベント履歴の表">
        <table>
          <thead>
            <tr>
              <th scope="col">日時 (JST)</th>
              <th scope="col">人物</th>
              <th scope="col">場所</th>
              <th scope="col">種類</th>
              <th scope="col">緯度</th>
              <th scope="col">経度</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(event, index) in events" :key="index">
              <td>{{ timestamp(event.timestamp) }}</td>
              <td>{{ event.person }}</td>
              <td>
                {{ event.place || '-' }}
                <small v-if="event.coordinateSource === 'preset'" class="preset-point">(基準点)</small>
              </td>
              <td>{{ event.action }}</td>
              <td>{{ event.latitude ?? '-' }}</td>
              <td>{{ event.longitude ?? '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.events-scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 8px 12px; text-align: left; white-space: nowrap; }
th { color: var(--muted); }
td { border-top: 1px solid var(--border); }
.preset-point { color: var(--muted); }
.scroll-hint { display: none; margin: 0 0 6px; font-size: .85rem; }
@media (max-width: 640px) {
  .scroll-hint { display: block; }
  th, td { padding: 8px; font-size: .875rem; }
}
</style>
