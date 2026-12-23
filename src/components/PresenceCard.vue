<script setup>
import PresenceResultMap from "@/components/PresenceResultMap.vue";
import { registerPresenceTools } from "@/webmcp";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { usePresenceStore } from "@/stores/presence";
import { formatDraft, RECEPTION_DURATIONS } from "@/domain/presence";

const durationOptions = RECEPTION_DURATIONS.map((minutes) => ({
  minutes,
  label: minutes < 60 ? `${minutes}分` : `${minutes / 60}時間`,
}));

const store = usePresenceStore();
const dialog = ref(null);
let toolRegistration = null;

const draftText = computed(() => (store.draft ? formatDraft(store.draft) : ""));
const previewText = computed(() => (store.requestPreview ? formatDraft(store.requestPreview) : ""));
const locationButtonDisabled = computed(() => store.buttonDisabled ||
  (!store.locationText && (store.gasBusy || Boolean(store.draft) || !store.requestPreview)));
const isShare = computed(() => store.authMode === "share");
async function openReceptionAndPreview(
  durationMinutes = store.reception.durationMinutes,
) {
  await store.openReception(durationMinutes);
  if (store.reception.active) await store.prepare(false);
}
// Repeat measuring is owner-only (GAS rejects it for a share
// session with repeat_owner_only), so the same duration buttons
// open reception only for a share session: one explicit request
// can then be made while reception stays open.
function onDurationClick(minutes) {
  if (isShare.value) return openReceptionAndPreview(minutes);
  return store.requestLocationWithReception(minutes);
}
function durationButtonLabel(option) {
  return isShare.value
    ? `${option.label}受付を開く`
    : `${option.label}開いて3分ごとに計測`;
}
async function onLocationClick() {
  if (store.locationText) await store.requestDraft();
  else await store.requestLocationOnce();
}

// The mail draft is reviewed in a modal dialog before anything is sent.
watch(
  () => store.draft,
  (draft) => {
    if (draft && dialog.value && !dialog.value.open) {
      dialog.value.showModal();
    }
    if (!draft && dialog.value?.open) {
      dialog.value.close();
    }
  },
);

function onDialogClose() {
  store.cancelDraft();
}

function onPageHide() {
  store.clearLocation();
}

onMounted(() => {
  toolRegistration = registerPresenceTools(store);
  window.addEventListener("pagehide", onPageHide);
});

onBeforeUnmount(() => {
  toolRegistration?.abort();
  window.removeEventListener("pagehide", onPageHide);
  store.stopPolling();
  store.stopReceptionTimer();
  store.stopRepeatMeasure();
  store.clearLocation();
});
</script>

<template>
  <section class="table-wrap presence-card" aria-labelledby="presence-status">
    <p class="meta presence-eyebrow">{{ isShare ? "共有リンク · 概略位置（受付を開いて1回だけ取得）" : "本人専用 · 概略位置（受付中は3分ごとに計測）" }}</p>
    <h2 id="presence-status" class="section-title" role="status">
      {{ store.statusText }}
    </h2>
    <p class="meta">{{ store.detailText }}</p>
    <p v-if="store.locationText" class="presence-location">
      {{ store.locationText }}
    </p>
    <PresenceResultMap v-if="store.locationPoint" :point="store.locationPoint" />
    <div class="presence-reception">
      <p class="meta presence-reception-title">受付</p>
      <template v-if="store.reception.active">
        <p class="presence-reception-remaining" role="timer">
          受付中・{{ store.receptionRemainingText }}
        </p>
        <p>
          <button
            class="theme-toggle presence-reception-close"
            type="button"
            :disabled="store.reception.busy"
            @click="store.closeReception()"
          >
            今すぐ停止
          </button>
        </p>
      </template>
      <template v-else>
        <p v-if="store.stopUnconfirmed">
          <button
            class="theme-toggle presence-reception-close"
            type="button"
            :disabled="store.reception.busy"
            @click="store.closeReception()"
          >
            今すぐ停止
          </button>
        </p>
        <p class="presence-reception-durations">
          <button
            v-for="option in durationOptions"
            :key="option.minutes"
            class="theme-toggle presence-one-tap"
            type="button"
            aria-describedby="presence-mail-note"
            :disabled="store.gasBusy || store.phase === 'checking'"
            @click="onDurationClick(option.minutes)"
          >{{ durationButtonLabel(option) }}</button>
        </p>
        <details>
          <summary>受付だけ開く</summary>
          <p class="presence-reception-durations" role="radiogroup" aria-label="受付時間">
            <label
              v-for="option in durationOptions"
              :key="option.minutes"
              class="presence-reception-duration"
            >
              <input
                v-model.number="store.reception.durationMinutes"
                type="radio"
                name="presence-reception-duration"
                :value="option.minutes"
                :disabled="store.gasBusy"
              />
              {{ option.label }}
            </label>
          </p>
          <p>
            <button
              class="theme-toggle presence-reception-open"
              type="button"
              :disabled="store.gasBusy || store.phase === 'checking'"
              @click="openReceptionAndPreview()"
            >
              受付を開く
            </button>
          </p>
        </details>
      </template>
      <p v-if="store.stopUnconfirmed && !store.reception.active" class="error">
        停止が確認できていません。定期計測が続いている可能性があります。
      </p>
      <p v-if="store.reception.message" class="error">
        {{ store.reception.message }}
      </p>
      <p class="meta">
        <small>
          受付を開くだけでは位置取得もメール送信もしません。<template v-if="isShare">共有リンクでは定期計測は開始できません。受付を開いてから「現在地を取得」を押すと1回だけ取得します。</template><template v-else>取得を始めると、
          受付が終わるまで3分ごとに計測します（このページを閉じても続きます）。</template>
        </small>
      </p>
    </div>
    <p v-if="store.reception.active || store.locationText">
      <button
        class="theme-toggle presence-request"
        type="button"
        :disabled="locationButtonDisabled"
        :aria-describedby="!store.locationText ? 'presence-mail-note' : undefined"
        @click="onLocationClick"
      >
        {{ store.buttonLabel }}
      </button>
    </p>
    <p id="presence-mail-note" v-if="!store.locationText || !store.reception.active" class="meta">
      <small>計測のたびに起動メールを1通送ります。<template v-if="store.requestPreview"> 宛先：{{ store.requestPreview.to }}</template></small>
    </p>
    <details v-if="store.reception.active && previewText && !store.locationText">
      <summary>起動メールの内容</summary>
      <pre class="presence-draft">{{ previewText }}</pre>
    </details>
    <button v-if="store.reception.active && !store.requestPreview && !store.gasBusy && !store.locationText"
      class="theme-toggle" type="button" @click="store.prepare(false)">下書きを読み込む</button>
    <p class="meta">
      <small>
        計測のたびに、取得時刻と概略位置を1件記録します。
        時間切れやエラー時も、その回の再送はしません。
        地名表示には、概略座標のみを国土地理院に送ります。
      </small>
    </p>
    <dialog ref="dialog" class="presence-dialog" @close="onDialogClose">
      <h2 class="section-title">メールの下書き</h2>
      <pre class="presence-draft">{{ draftText }}</pre>
      <p class="presence-dialog-actions">
        <button
          class="theme-toggle"
          type="button"
          :disabled="store.gasBusy"
          @click="store.sendDraft()"
        >
          この内容で1通送信
        </button>
        <button
          class="theme-toggle"
          type="button"
          :disabled="store.gasBusy"
          @click="store.cancelDraft()"
        >
          キャンセル
        </button>
      </p>
    </dialog>
  </section>
</template>

<style scoped>
.presence-eyebrow {
  margin: 0 0 4px;
  font-size: 0.85rem;
}

.presence-location {
  font-size: 1.1rem;
  font-weight: 700;
}

.presence-reception {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px;
  margin: 12px 0;
}

.presence-reception-title {
  margin: 0 0 4px;
  font-size: 0.85rem;
}

.presence-reception-remaining {
  margin: 0 0 8px;
  font-size: 1.1rem;
  font-weight: 700;
}

.presence-reception-durations {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  margin: 0 0 8px;
}

.presence-reception-duration {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.presence-reception p:last-child {
  margin-bottom: 0;
}

.presence-request:disabled,
.presence-reception button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.presence-dialog {
  max-width: min(30rem, calc(100vw - 32px));
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  color: var(--text);
}

.presence-dialog::backdrop {
  background: rgba(2, 6, 23, 0.6);
}

.presence-draft {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
}

.presence-dialog-actions button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.presence-dialog-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
