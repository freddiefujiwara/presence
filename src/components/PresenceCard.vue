<script setup>
import PresenceResultMap from "@/components/PresenceResultMap.vue";
import { registerPresenceTools } from "@/webmcp";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { usePresenceStore } from "@/stores/presence";
import { formatDraft } from "@/domain/presence";

const store = usePresenceStore();
const dialog = ref(null);
let toolRegistration = null;

const draftText = computed(() => (store.draft ? formatDraft(store.draft) : ""));

// Why the request button cannot be used right now. Reception being
// closed is the common case, and the open control sits right above
// the button, so the reason and the remedy are visible together
// instead of a tap that looks like it did nothing.
const requestBlockedReason = computed(() => {
  if (store.locationText || store.reception.active) {
    return "";
  }
  if (store.phase === "state" && store.code === "not_armed") {
    return "受付が閉じているため、取得を依頼できません。先に受付を開いてください。";
  }
  return "";
});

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
  store.clearLocation();
});
</script>

<template>
  <section class="table-wrap presence-card" aria-labelledby="presence-status">
    <p class="meta presence-eyebrow">本人専用 · 概略位置（明示依頼の都度）</p>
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
            :disabled="store.gasBusy"
            @click="store.closeReception()"
          >
            今すぐ停止
          </button>
        </p>
      </template>
      <template v-else>
        <p class="presence-reception-durations" role="radiogroup" aria-label="受付時間">
          <label class="presence-reception-duration">
            <input
              v-model.number="store.reception.durationMinutes"
              type="radio"
              name="presence-reception-duration"
              :value="15"
              :disabled="store.gasBusy"
            />
            15分
          </label>
          <label class="presence-reception-duration">
            <input
              v-model.number="store.reception.durationMinutes"
              type="radio"
              name="presence-reception-duration"
              :value="120"
              :disabled="store.gasBusy"
            />
            2時間（外出時）
          </label>
        </p>
        <p>
          <button
            class="theme-toggle presence-reception-open"
            type="button"
            :disabled="store.gasBusy || store.phase === 'checking'"
            @click="store.openReception()"
          >
            受付を開く
          </button>
        </p>
      </template>
      <p v-if="store.reception.message" class="error">
        {{ store.reception.message }}
      </p>
      <p class="meta">
        <small>
          受付を開くだけでは位置取得もメール送信もしません。取得は「取得を依頼」で
          明示依頼した都度だけ、概略位置を1回取得します。
        </small>
      </p>
    </div>
    <p v-if="requestBlockedReason" class="meta presence-request-reason">
      {{ requestBlockedReason }}
    </p>
    <p>
      <button
        class="theme-toggle presence-request"
        type="button"
        :disabled="store.buttonDisabled"
        @click="store.requestDraft()"
      >
        {{ store.buttonLabel }}
      </button>
    </p>
    <p class="meta">
      <small>
        明示依頼の都度、取得時刻と概略位置を presence-events-sheet の
        owner_location_once に1件記録します。メールは下書き確認後に1通だけ送ります。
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
