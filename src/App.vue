<script setup>
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useUiStore } from "@/stores/ui";
import { usePresenceStore } from "@/stores/presence";
import EventsList from "@/components/EventsList.vue";
import PresenceCard from "@/components/PresenceCard.vue";
import ShareSessionCard from "@/components/ShareSessionCard.vue";
import { buildReloadUrl, detectNewVersion } from "@/domain/versionCheck";

const uiStore = useUiStore();
uiStore.applyToDocument();

const presenceStore = usePresenceStore();
const appBase = import.meta.env.BASE_URL;
const listUrl = `${appBase}list`;
const isEventsList = window.location.pathname.replace(/\/$/, "") === listUrl;

const googleReady = ref(false);
const googleScriptError = ref(false);
const googleButtonRoot = ref(null);

const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID || "";
const hasGoogleClientId = computed(() => Boolean(googleClientId));

async function handleGoogleCredential(response) {
  const credential = response?.credential;
  if (!credential) return;
  const ok = await presenceStore.exchangeSession(credential);
  if (ok && !isEventsList) {
    presenceStore.prepare(false);
  }
}

function renderGoogleButton() {
  if (!googleReady.value || !googleButtonRoot.value) return;
  if (!googleClientId || !window.google?.accounts?.id) return;

  googleButtonRoot.value.innerHTML = "";
  window.google.accounts.id.initialize({
    client_id: googleClientId,
    callback: handleGoogleCredential,
  });
  window.google.accounts.id.renderButton(googleButtonRoot.value, {
    theme: "outline",
    size: "large",
    text: "signin_with",
    shape: "pill",
  });
}

function loadGoogleScript() {
  if (window.google?.accounts?.id) {
    googleReady.value = true;
    return;
  }

  const script = document.createElement("script");
  script.src = "https://accounts.google.com/gsi/client";
  script.async = true;
  script.defer = true;
  script.onload = () => {
    googleReady.value = true;
  };
  script.onerror = () => {
    googleScriptError.value = true;
  };
  document.head.appendChild(script);
}

// 新しい版が配信されていたら知らせる。ホーム画面のアプリでは
// 開いた時点の JS が保持され続けるため、起動時と前面復帰の
// ときに、間隔を空けて配信中の HTML と見比べる (versionCheck)。
const updateAvailable = ref(false);
let lastVersionCheckAt = 0;
const VERSION_CHECK_INTERVAL_MS = 5 * 60_000;

async function maybeCheckForNewVersion() {
  if (updateAvailable.value) return;
  const now = Date.now();
  if (now - lastVersionCheckAt < VERSION_CHECK_INTERVAL_MS) return;
  lastVersionCheckAt = now;
  if (await detectNewVersion()) updateAvailable.value = true;
}

function applyAppUpdate() {
  window.location.replace(buildReloadUrl());
}

onMounted(() => {
  maybeCheckForNewVersion();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      maybeCheckForNewVersion();
    }
  });
  presenceStore.init();
  if (!isEventsList && presenceStore.isAuthenticated && !presenceStore.endpointError) {
    presenceStore.prepare(false);
  }
  loadGoogleScript();
});

watch(
  () => [googleReady.value, presenceStore.showLoginGate],
  async () => {
    await nextTick();
    if (presenceStore.showLoginGate) renderGoogleButton();
  },
  { immediate: true },
);
</script>

<template>
  <div class="layout">
    <div v-if="updateAvailable" class="update-bar" role="status">
      <span>新しい版があります</span>
      <button type="button" class="update-bar-button" @click="applyAppUpdate">
        更新
      </button>
    </div>
    <header class="header">
      <h1>Presence</h1>
      <div class="header-actions">
        <nav v-if="presenceStore.isAuthenticated" class="nav" aria-label="Presence">
          <a :href="appBase" :aria-current="!isEventsList ? 'page' : undefined">受付</a>
          <a :href="listUrl" :aria-current="isEventsList ? 'page' : undefined">イベント履歴</a>
        </nav>
        <div class="header-buttons">
          <button
            class="icon-button"
            type="button"
            title="テーマ切り替え"
            @click="uiStore.toggleTheme"
          >
            ◐
          </button>
          <button
            v-if="presenceStore.authMode === 'owner'"
            class="icon-button"
            type="button"
            title="サインアウト"
            aria-label="サインアウト"
            :disabled="presenceStore.gasBusy"
            @click="presenceStore.logout()"
          >
            ⎋
          </button>
        </div>
      </div>
    </header>
    <main>
      <a v-if="isEventsList && !presenceStore.isAuthenticated" class="page-link" :href="appBase">受付に戻る</a>
      <p v-if="presenceStore.endpointError" class="error">
        {{ presenceStore.endpointError }}
      </p>
      <section v-if="presenceStore.shareExpired" class="table-wrap auth-gate">
        <h2 class="section-title">リンクの有効期限が切れています</h2>
        <p class="meta">
          この一時アクセスリンクは無効か、期限切れです。発行者に新しいリンクを依頼してください。
        </p>
        <p v-if="presenceStore.stopUnconfirmed" class="error">
          停止が確認できていません。定期計測が続いている可能性があります。新しいリンクで開いて停止してください。
        </p>

      </section>
      <section
        v-else-if="presenceStore.showLoginGate"
        class="table-wrap auth-gate"
      >
        <h2 class="section-title">Googleログインが必要です</h2>
        <p class="meta">許可されたアカウントでサインインしてください。</p>
        <p v-if="presenceStore.stopUnconfirmed" class="error">
          停止が確認できていません。定期計測が続いている可能性があります。再度ログインして停止してください。
        </p>
        <p v-if="presenceStore.loginError" class="error">
          {{ presenceStore.loginError }}
        </p>
        <p v-if="googleScriptError" class="error">
          Googleログインスクリプトの読み込みに失敗しました。広告ブロック等を解除して再読み込みしてください。
        </p>
        <div
          ref="googleButtonRoot"
          class="google-login-button"
          :class="{ 'google-login-busy': presenceStore.exchanging }"
          :aria-disabled="presenceStore.exchanging"
        ></div>
        <p v-if="presenceStore.exchanging" class="meta" role="status">
          ログインを確認しています…
        </p>
        <p v-if="!hasGoogleClientId" class="error">
          VITE_GOOGLE_CLIENT_ID が未設定です。
        </p>
      </section>
      <EventsList v-else-if="isEventsList && presenceStore.isAuthenticated && !presenceStore.endpointError" />
      <template v-else-if="!isEventsList">
        <PresenceCard />
        <ShareSessionCard v-if="presenceStore.authMode === 'owner'" />
      </template>
    </main>
  </div>
</template>

<style scoped>
.page-link {
  display: inline-block;
  margin-bottom: 12px;
  color: var(--link);
}

/* /asset と同じ、画面上部の細い更新通知バー。 */
.update-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 8px 16px;
  background: var(--surface-elevated);
  color: var(--link-active);
  font-weight: 700;
  font-size: 0.9rem;
}

.update-bar-button {
  border: 1px solid var(--link);
  background: var(--link);
  color: var(--surface);
  border-radius: 999px;
  padding: 4px 16px;
  font: inherit;
  font-size: 0.85rem;
  cursor: pointer;
}

.google-login-busy {
  opacity: 0.5;
  pointer-events: none;
}

.icon-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
