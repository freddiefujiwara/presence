<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { usePresenceStore } from "@/stores/presence";
import { formatDraft } from "@/domain/presence";

const store = usePresenceStore();
const dialog = ref(null);

const draftText = computed(() => (store.draft ? formatDraft(store.draft) : ""));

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
  window.addEventListener("pagehide", onPageHide);
});

onBeforeUnmount(() => {
  window.removeEventListener("pagehide", onPageHide);
  store.stopPolling();
  store.clearLocation();
});
</script>

<template>
  <section class="table-wrap presence-card" aria-labelledby="presence-status">
    <p class="meta presence-eyebrow">本人専用 · 位置共有1回</p>
    <h2 id="presence-status" class="section-title" role="status">
      {{ store.statusText }}
    </h2>
    <p class="meta">{{ store.detailText }}</p>
    <p v-if="store.locationText" class="presence-location">
      {{ store.locationText }}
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
        iPhoneで許可した場合、取得時刻と概略位置を presence-events-sheet の
        owner_location_once に1件記録します。メールは下書き確認後に1通だけ送ります。
      </small>
    </p>
    <dialog ref="dialog" class="presence-dialog" @close="onDialogClose">
      <h2 class="section-title">メールの下書き</h2>
      <pre class="presence-draft">{{ draftText }}</pre>
      <p class="presence-dialog-actions">
        <button class="theme-toggle" type="button" @click="store.sendDraft()">
          この内容で1通送信
        </button>
        <button class="theme-toggle" type="button" @click="store.cancelDraft()">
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

.presence-request:disabled {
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

.presence-dialog-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
