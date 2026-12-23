<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { usePresenceStore } from "@/stores/presence";
import { registerHistoryTools } from "@/webmcp";
import { clearLookupCache, coarseMapPoint, lookupPlace } from "@/domain/resultMap";

const presence = usePresenceStore();
const events = ref(null);
const loading = ref(true);
const canManagePlaces = computed(() => presence.isAuthenticated && presence.historyPlacesAccess === "allowed");
// Address lookup only needs history access, not place-registration rights:
// placesAccess can be empty when the registration owner is not configured.
const canLookUpPlace = computed(() => presence.isAuthenticated);
const name = ref("");
const latitude = ref("");
const longitude = ref("");
const nameInput = ref(null);
const mapLinks = new Map();
const lookupStates = ref(new Map());
const lookupControllers = new Map();
const saving = ref(false);
const saveStatus = ref("");
let historyTools;
const saveMessages = {
  saved: "地点を登録しました。",
  invalid_place: "地点名と緯度・経度を確認してください。",
  duplicate_name: "同じ名前の地点が別の座標で登録済みです。",
  place_limit: "登録できる地点は40件までです。",
  busy: "処理中です。少し待ってからやり直してください。",
  unavailable: "地点を登録できませんでした。",
};

function mapsUrl(event) {
  if (!Number.isFinite(event?.latitude) || !Number.isFinite(event?.longitude) ||
      Math.abs(event.latitude) > 90 || Math.abs(event.longitude) > 180) return "";
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${event.latitude},${event.longitude}`)}`;
}

function placeName(event) {
  return event.resolvedPlace?.name || event.place;
}

function addressPoint(event) {
  if (!canLookUpPlace.value || event.resolvedPlace?.source === "gsi") return null;
  return coarseMapPoint(event.latitude, event.longitude);
}

function pointKey(point) {
  return `${point.lat},${point.lon}`;
}

function address(event) {
  if (event.resolvedPlace?.source === "gsi") return event.resolvedPlace.name;
  const point = addressPoint(event);
  if (!point) return "";
  return lookupStates.value.get(pointKey(point))?.name || "";
}

function addressLoading(event) {
  const point = addressPoint(event);
  return Boolean(point && lookupStates.value.get(pointKey(point))?.loading);
}

async function showAddresses(rows) {
  const points = new Map();
  for (const event of rows) {
    const point = addressPoint(event);
    if (point) points.set(pointKey(point), point);
  }
  const queue = [...points.entries()];
  async function worker() {
    while (queue.length) {
      const [key, point] = queue.shift();
      if (lookupControllers.has(key) || lookupStates.value.get(key)?.name) continue;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      lookupControllers.set(key, controller);
      lookupStates.value.set(key, { loading: true });
      try {
        const result = await lookupPlace(point, controller.signal);
        if (lookupControllers.get(key) === controller) {
          lookupStates.value.set(key, { name: controller.signal.aborted ? "" : result });
        }
      } catch {
        if (lookupControllers.get(key) === controller) lookupStates.value.set(key, { name: "" });
      } finally {
        clearTimeout(timer);
        if (lookupControllers.get(key) === controller) lookupControllers.delete(key);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
}

function clearLookups() {
  for (const controller of lookupControllers.values()) controller.abort();
  lookupControllers.clear();
  lookupStates.value.clear();
  clearLookupCache();
}

function eventAt(row) {
  return !loading.value && Number.isInteger(row) && row > 0 ? events.value?.[row - 1] : null;
}

async function preparePlace(event, label = "") {
  if (!canManagePlaces.value || saving.value || !mapsUrl(event)) return false;
  name.value = label || address(event);
  latitude.value = event.latitude;
  longitude.value = event.longitude;
  saveStatus.value = "";
  await nextTick();
  nameInput.value?.focus();
  return true;
}

async function savePlace() {
  if (!canManagePlaces.value || saving.value) return;
  if (latitude.value === "" || longitude.value === "") {
    saveStatus.value = "invalid_place";
    return;
  }
  saving.value = true;
  const status = await presence.registerHistoryPlace({
    name: name.value.trim(), latitude: Number(latitude.value), longitude: Number(longitude.value),
  });
  saving.value = false;
  if (!canManagePlaces.value) return;
  saveStatus.value = status;
  if (status === "saved") {
    name.value = latitude.value = longitude.value = "";
    await load();
  }
}

const history = {
  list: () => loading.value || events.value === null ? { ok: false, code: "not_loaded" } : {
    ok: true, rows: events.value.slice(0, 50).map((event, index) => ({
      row: index + 1, place: placeName(event),
      source: event.resolvedPlace?.source || null, hasMap: Boolean(mapsUrl(event)),
    })),
  },
  async prepare(row, label) {
    if (typeof label !== "string" || !label.trim() || label.length > 40) return { ok: false, code: "invalid_name" };
    return await preparePlace(eventAt(row), label.trim())
      ? { ok: true, confirmationRequired: true } : { ok: false, code: "no_point" };
  },
  focusMap(row) {
    const link = eventAt(row) && mapLinks.get(row);
    if (!link) return { ok: false, code: "no_point" };
    link.focus();
    return { ok: true };
  },
};

function syncHistoryTools() {
  historyTools?.abort();
  historyTools = canManagePlaces.value && !presence.endpointError ? registerHistoryTools(presence, history) : null;
}
let requestEpoch = 0;
const formatter = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Tokyo",
});

function timestamp(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatter.format(date);
}

async function load() {
  clearLookups();
  loading.value = true;
  const epoch = ++requestEpoch;
  const result = await presence.listEvents();
  if (epoch !== requestEpoch) return;
  events.value = result;
  loading.value = false;
  if (result) showAddresses(result);
}

// Don't leave history on a page that the browser may restore after logout.
function hideEvents() {
  historyTools?.abort();
  name.value = latitude.value = longitude.value = saveStatus.value = "";
  mapLinks.clear();
  clearLookups();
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
  syncHistoryTools();
  load();
});
watch(() => presence.authMode, clearLookups, { flush: "sync" });
watch(canManagePlaces, syncHistoryTools);
onUnmounted(() => {
  hideEvents();
  window.removeEventListener("pagehide", hideEvents);
  window.removeEventListener("pageshow", onPageShow);
});
</script>

<template>
  <section class="table-wrap" aria-labelledby="events-title" :aria-busy="loading">
    <h2 class="section-title" id="events-title">イベント履歴</h2>
    <p v-if="presence.authMode === 'owner' && presence.historyPlacesAccess === 'reauthenticate'" class="meta">
      地点名の表示と登録を使うには、サインアウトしてGoogleで再ログインしてください。
    </p>
    <form v-if="canManagePlaces" class="place-form" @submit.prevent="savePlace">
      <h3>よく行く地点を登録</h3>
      <p class="meta">登録名は、この履歴にログインした人と有効なマジックリンクを持つ人に表示されます。</p>
      <div class="place-fields">
        <label>地点名 <input ref="nameInput" v-model="name" maxlength="40" required :disabled="saving"></label>
        <label>緯度 <input v-model="latitude" type="number" step="any" min="-90" max="90" required :disabled="saving"></label>
        <label>経度 <input v-model="longitude" type="number" step="any" min="-180" max="180" required :disabled="saving"></label>
        <button type="submit" class="theme-toggle" :disabled="saving">登録する</button>
      </div>
      <p v-if="saveStatus" :role="saveStatus === 'saved' ? 'status' : 'alert'">{{ saveMessages[saveStatus] || saveMessages.unavailable }}</p>
      <p class="meta gsi-note">未登録のiPhone実測点が別々の日に同じ範囲に記録された場合のみ、丸めた代表点で町字名を補足します。
        出典：<a href="https://maps.gsi.go.jp/" rel="noreferrer">国土地理院</a>（イベント履歴に合わせて加工）</p>
    </form>
    <p v-if="!loading && events?.some(addressPoint)" class="meta gsi-note">
      住所は、丸めた概略座標を<a href="https://maps.gsi.go.jp/" rel="noreferrer">国土地理院</a>に送って確認します（同じ範囲は1回だけ）。
    </p>
    <p v-if="loading" class="meta" role="status">読み込み中…</p>
    <template v-else-if="events === null">
      <p class="error" role="alert">イベント履歴を取得できませんでした。</p>
      <button type="button" class="theme-toggle" @click="load">再試行</button>
    </template>
    <p v-else-if="!events.length" class="meta">イベントはまだありません。</p>
    <template v-else>
      <p class="meta scroll-hint">横にスクロールすると座標と地図リンクを表示できます。</p>
      <div class="events-scroll" tabindex="0" role="region" aria-label="イベント履歴の表">
        <table>
          <thead>
            <tr>
              <th scope="col">日時 (JST)</th>
              <th scope="col">人物</th>
              <th scope="col">場所</th>
              <th scope="col">住所</th>
              <th scope="col">種類</th>
              <th scope="col">緯度</th>
              <th scope="col">経度</th>
              <th scope="col">地図・地点登録</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(event, index) in events" :key="index">
              <td>{{ timestamp(event.timestamp) }}</td>
              <td>{{ event.person }}</td>
              <td>
                {{ placeName(event) || '-' }}
                <small v-if="event.resolvedPlace?.source === 'gsi'" class="preset-point">(町字名)</small>
                <small v-if="event.coordinateSource === 'preset'" class="preset-point">(基準点)</small>
              </td>
              <td>
                {{ address(event) || (addressLoading(event) ? '確認中…' : '-') }}
              </td>
              <td>{{ event.action }}</td>
              <td>{{ event.latitude ?? '-' }}</td>
              <td>{{ event.longitude ?? '-' }}</td>
              <td>
                <template v-if="mapsUrl(event)">
                  <a :ref="el => el ? mapLinks.set(index + 1, el) : mapLinks.delete(index + 1)"
                    :href="mapsUrl(event)" target="_blank" rel="noopener noreferrer">Google Maps</a>
                  <button v-if="canManagePlaces" type="button" class="theme-toggle point-button" :disabled="saving"
                    @click="preparePlace(event)">この地点を使う</button>
                </template>
                <span v-else>-</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.place-form { margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
.place-form h3 { margin: 0 0 8px; }
.place-fields { display: flex; align-items: end; flex-wrap: wrap; gap: 8px; }
.place-fields label { display: grid; gap: 3px; }
.place-fields input { width: 10rem; max-width: 100%; padding: 5px 8px; font: inherit;
  color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; }
a { color: var(--link); }
.place-fields input:focus-visible, a:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.gsi-note { margin-top: 8px; }
.point-button { margin-left: 8px; }
.events-scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 8px 12px; text-align: left; white-space: nowrap; }
th { color: var(--muted); }
td { border-top: 1px solid var(--border); }
.preset-point { color: var(--muted); }
.scroll-hint { display: none; margin: 0 0 6px; font-size: .85rem; }
@media (max-width: 640px) {
  .scroll-hint { display: block; }
  .place-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .place-fields label:first-child { grid-column: 1 / -1; }
  .place-fields input { width: 100%; }
  .place-fields button { justify-self: start; }
  th, td { padding: 8px; font-size: .875rem; }
}
</style>
