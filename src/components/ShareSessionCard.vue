<script setup>
import { computed, onMounted, onUnmounted, ref } from "vue";
import { usePresenceStore } from "@/stores/presence";
import {
  buildShareUrl,
  formatShareExpiry,
  formatShareRemaining,
  shareSecondsLeft,
} from "@/domain/share";

const store = usePresenceStore();

const localBusy = ref(false);
// Disabled while any GAS call is in flight, not only this card's:
// issuing or revoking mid-request would race the location flow.
const busy = computed(() => localBusy.value || store.gasBusy);
const busyAction = ref("");
const actionError = ref("");
const copied = ref(false);
const copyFailed = ref(false);
const shareCopyInput = ref(null);
const nowMs = ref(Date.now());
let timer = null;

const issued = computed(() => store.issuedShare);
const shareUrl = computed(() => {
  if (!issued.value) {
    return "";
  }
  const base = `${window.location.origin}${import.meta.env.BASE_URL}`;
  return buildShareUrl(base, issued.value.token);
});
const secondsLeft = computed(() =>
  issued.value ? shareSecondsLeft(issued.value.expiresAt, nowMs.value) : null,
);
const remainingLabel = computed(() => formatShareRemaining(secondsLeft.value));
const expiresLabel = computed(() =>
  issued.value ? formatShareExpiry(issued.value.expiresAt) : "",
);

async function issue() {
  localBusy.value = true;
  busyAction.value = "issue";
  actionError.value = "";
  copyFailed.value = false;
  copied.value = false;
  try {
    await store.issueShare();
  } catch (error) {
    actionError.value = error?.message ?? "発行に失敗しました";
  } finally {
    localBusy.value = false;
    busyAction.value = "";
  }
}

async function revoke() {
  localBusy.value = true;
  busyAction.value = "revoke";
  actionError.value = "";
  copyFailed.value = false;
  try {
    await store.revokeShare();
  } catch (error) {
    actionError.value = error?.message ?? "無効化に失敗しました";
  } finally {
    localBusy.value = false;
    busyAction.value = "";
  }
}

async function copyUrl() {
  const url = shareUrl.value;
  if (!url) return;
  let success = false;
  try {
    await navigator.clipboard.writeText(url);
    success = true;
  } catch {
    shareCopyInput.value?.focus();
    shareCopyInput.value?.select();
    try {
      success = !!shareCopyInput.value && document.execCommand("copy") === true;
    } catch {
      /* manual copy */
    }
  }
  if (shareUrl.value !== url) return;
  copied.value = success;
  copyFailed.value = !success;
}

onMounted(() => {
  timer = setInterval(() => {
    nowMs.value = Date.now();
  }, 20000);
});

onUnmounted(() => {
  if (timer) {
    clearInterval(timer);
  }
});
</script>

<template>
  <section class="table-wrap" style="margin-top: 16px" :aria-busy="busy">
    <h2 class="section-title">マジックリンク</h2>
    <p class="meta">
      ログイン不要で1か月間有効なURLです。リンクを持っている人は、位置取得の依頼、非公開の地点名の閲覧・登録、リンクの再発行・無効化など、ログイン時と同じPresenceの操作ができます。新しいURLを発行すると前のURLは無効になります。マジックリンクからの再発行では、元の有効期限は延びません。この画面を閉じると発行したURLは再表示できません。
    </p>
    <p v-if="busy" class="meta busy-note" role="status">
      <span class="spinner" aria-hidden="true" />サーバーと通信しています…
    </p>
    <p v-if="actionError" class="error">{{ actionError }}</p>
    <p v-if="copyFailed" class="error" role="status">
      コピーできませんでした。URLを長押ししてコピーしてください。
    </p>

    <template v-if="issued">
      <p>
        <strong>{{ remainingLabel }}</strong>
        <span class="meta">（{{ expiresLabel }} まで有効）</span>
      </p>
      <p v-if="secondsLeft > 0">
        <input
          ref="shareCopyInput"
          class="share-url-input"
          type="text"
          readonly
          :disabled="busy"
          :value="shareUrl"
          aria-label="マジックリンクURL"
          @focus="(e) => e.target.select()"
        />
        <button class="theme-toggle" type="button" :disabled="busy" @click="copyUrl">
          {{ copied ? "コピーしました" : "URLをコピー" }}
        </button>
      </p>
      <p class="share-actions">
        <button class="theme-toggle" type="button" :disabled="busy" @click="issue">
          <span v-if="busyAction === 'issue'" class="spinner" aria-hidden="true" />{{
            busyAction === "issue" ? "発行中…" : "新しいURLを発行し直す"
          }}
        </button>
        <button class="theme-toggle" type="button" :disabled="busy" @click="revoke">
          <span v-if="busyAction === 'revoke'" class="spinner" aria-hidden="true" />{{
            busyAction === "revoke" ? "無効化中…" : "今すぐ無効化する"
          }}
        </button>
      </p>
    </template>
    <p v-else>
      <button class="theme-toggle" type="button" :disabled="busy" @click="issue">
        <span v-if="busyAction === 'issue'" class="spinner" aria-hidden="true" />{{
          busyAction === "issue" ? "発行中…" : store.authMode === "share" ? "新しいURLを発行し直す" : "1か月間有効なURLを発行"
        }}
      </button>
      <button v-if="store.authMode === 'share'" class="theme-toggle" type="button" :disabled="busy" @click="revoke">
        {{ busyAction === "revoke" ? "無効化中…" : "今すぐ無効化する" }}
      </button>
    </p>
  </section>
</template>

<style scoped>
.share-url-input {
  width: min(560px, 100%);
  padding: 6px 10px;
  margin-right: 8px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
}

.share-url-input:disabled {
  opacity: 0.5;
}

.share-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

button:disabled {
  opacity: 0.5;
  cursor: wait;
}

.spinner {
  display: inline-block;
  width: 12px;
  height: 12px;
  margin-right: 6px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  vertical-align: -2px;
  animation: share-spin 0.8s linear infinite;
}

.busy-note .spinner {
  margin-right: 8px;
}

@keyframes share-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
