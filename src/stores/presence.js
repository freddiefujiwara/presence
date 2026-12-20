import { defineStore } from "pinia";
import {
  DEFAULT_DETAIL,
  formatCapturedAt,
  formatLocation,
  isDraft,
  isPast,
  isReceivedLocation,
  presenceButtonDisabled,
  presenceDetailText,
  presenceStatusText,
} from "@/domain/presence";
import { parseShareToken } from "@/domain/share";
import { isStagingBuild } from "@/staging-banner.js";

// The API endpoint can be overridden at build time (staging builds set
// VITE_GAS_ENDPOINT to the staging deployment). Production builds leave
// it unset and use the production endpoint below; a staging build
// without the override fails closed instead of calling production.
const PRODUCTION_API_URL = "https://script.google.com/macros/s/AKfycbxbKmyvvhwM9AZTbfIv0OeYsPG8J8HtJUs2dtx7qjktgOa-Pz1TOwDXJqmW1m71dN2H/exec";
export const PRESENCE_API_URL =
  import.meta.env.VITE_GAS_ENDPOINT ||
  (import.meta.env.VITE_STAGING === "1" ? "" : PRODUCTION_API_URL);
export const ENDPOINT_ERROR = PRESENCE_API_URL
  ? ""
  : "VITE_GAS_ENDPOINT が未設定のため、ステージングAPIに接続できません。";

// Storage keys are environment-scoped: localStorage is shared across
// the whole origin, so staging builds must never read or overwrite the
// production tokens (same pattern as health).
const storageKey = (base) => (isStagingBuild() ? `${base}:staging` : base);
export const SESSION_TOKEN_STORAGE_KEY = storageKey("presence-session-token");
export const SESSION_EXPIRES_STORAGE_KEY = storageKey(
  "presence-session-expires-at",
);
export const SHARE_TOKEN_STORAGE_KEY = storageKey("presence-share-token");

export const POLL_INTERVAL_MS = 1500;
export const LOCATION_TTL_MS = 90000;

const LOGIN_FAILED_MESSAGE = "ログインに失敗しました。もう一度お試しください。";
const ACCOUNT_NOT_ALLOWED_MESSAGE = "このアカウントでは利用できません。";
const SESSION_EXPIRED_MESSAGE =
  "ログインの有効期限が切れました。再度ログインしてください。";

/** "AUTH <status>" for an auth-failure body, else null. */
function authErrorOf(json) {
  return json && (json.status === 401 || json.status === 403)
    ? json.status
    : null;
}

/** API URL with the given query parameters (empty values are omitted). */
function buildApiUrl(params) {
  const url = new URL(PRESENCE_API_URL);
  for (const [key, value] of Object.entries(params)) {
    if (value) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

/** Call an API action over GET and return its JSON body. */
async function fetchActionJson(action, params = {}) {
  const response = await fetch(buildApiUrl({ action, ...params }));
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * Call an API action over POST with a JSON body. The content type is
 * text/plain so the browser sends no CORS preflight, which Apps Script
 * web apps cannot answer; the body is still JSON.
 */
async function postActionJson(payload) {
  const response = await fetch(PRESENCE_API_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

export const usePresenceStore = defineStore("presence", {
  state: () => ({
    // "none" (login gate), "owner" (Google session) or "share"
    // (magic link). Share mode never sees the link-issuing card.
    authMode: "none",
    shareExpired: false,
    loginError: "",
    issuedShare: null,
    // One-time location request state, mirroring the old GAS page.
    phase: "checking",
    code: "",
    statusText: "準備を確認中です",
    detailText: DEFAULT_DETAIL,
    draft: null,
    locationText: "",
    // Bumped to stop an in-flight polling loop (sign-out, unmount).
    pollingEpoch: 0,
    locationTimer: null,
  }),
  getters: {
    endpointError: () => ENDPOINT_ERROR,
    isAuthenticated: (state) => state.authMode !== "none",
    showLoginGate: (state) =>
      state.authMode === "none" && !state.shareExpired,
    buttonLabel: (state) =>
      state.locationText ? "表示を消す" : "取得を依頼",
    buttonDisabled: (state) => {
      if (state.locationText) {
        return false;
      }
      if (state.phase === "ready") {
        return false;
      }
      if (state.phase === "state") {
        return presenceButtonDisabled(state.code);
      }
      return true;
    },
  },
  actions: {
    /**
     * Restore the sign-in from storage: a saved owner session first
     * (an expired one is dropped), else a magic-link share token from
     * the URL hash or sessionStorage.
     */
    init() {
      const sessionToken =
        globalThis.localStorage?.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
      const sessionExpiresAt =
        globalThis.localStorage?.getItem(SESSION_EXPIRES_STORAGE_KEY) ?? "";
      if (sessionToken && !isPast(sessionExpiresAt)) {
        this.authMode = "owner";
        return this.authMode;
      }
      if (sessionToken) {
        this.clearSession();
        this.loginError = SESSION_EXPIRED_MESSAGE;
      }
      const fromHash = parseShareToken(globalThis.location?.hash ?? "");
      if (fromHash) {
        globalThis.sessionStorage?.setItem(SHARE_TOKEN_STORAGE_KEY, fromHash);
        // Keep the token out of the address bar and history.
        globalThis.history?.replaceState(
          null,
          "",
          globalThis.location.pathname + globalThis.location.search,
        );
      }
      const shareToken =
        globalThis.sessionStorage?.getItem(SHARE_TOKEN_STORAGE_KEY) ?? "";
      if (shareToken) {
        this.authMode = "share";
        this.loginError = "";
      }
      return this.authMode;
    },
    clearSession() {
      globalThis.localStorage?.removeItem(SESSION_TOKEN_STORAGE_KEY);
      globalThis.localStorage?.removeItem(SESSION_EXPIRES_STORAGE_KEY);
    },
    /** Auth fields for the current sign-in, as the API contract names them. */
    authPayload() {
      if (this.authMode === "owner") {
        return {
          session_token:
            globalThis.localStorage?.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "",
        };
      }
      return {
        share_token:
          globalThis.sessionStorage?.getItem(SHARE_TOKEN_STORAGE_KEY) ?? "",
      };
    },
    /**
     * Handle an auth-failure body: a share link lands on the expired
     * screen, an owner session returns to the login gate. Returns true
     * when the body was an auth failure.
     */
    handleAuthFailure(json) {
      const status = authErrorOf(json);
      if (!status) {
        return false;
      }
      this.stopPolling();
      this.clearLocation();
      this.draft = null;
      this.issuedShare = null;
      if (this.authMode === "share") {
        globalThis.sessionStorage?.removeItem(SHARE_TOKEN_STORAGE_KEY);
        this.shareExpired = true;
      } else {
        this.clearSession();
        this.loginError =
          status === 403
            ? ACCOUNT_NOT_ALLOWED_MESSAGE
            : SESSION_EXPIRED_MESSAGE;
      }
      this.authMode = "none";
      return true;
    },
    /**
     * Exchange the Google credential for a 30-day owner session and
     * save it (with its expiry) in localStorage.
     */
    async exchangeSession(credential) {
      if (ENDPOINT_ERROR) {
        this.loginError = ENDPOINT_ERROR;
        return false;
      }
      let json;
      try {
        json = await fetchActionJson("exchange_session", {
          id_token: credential,
        });
      } catch {
        this.loginError = LOGIN_FAILED_MESSAGE;
        return false;
      }
      if (authErrorOf(json)) {
        this.loginError =
          json.status === 403
            ? ACCOUNT_NOT_ALLOWED_MESSAGE
            : LOGIN_FAILED_MESSAGE;
        return false;
      }
      if (!json.session_token) {
        this.loginError = LOGIN_FAILED_MESSAGE;
        return false;
      }
      globalThis.localStorage?.setItem(
        SESSION_TOKEN_STORAGE_KEY,
        json.session_token,
      );
      if (json.expires_at) {
        globalThis.localStorage?.setItem(
          SESSION_EXPIRES_STORAGE_KEY,
          json.expires_at,
        );
      } else {
        globalThis.localStorage?.removeItem(SESSION_EXPIRES_STORAGE_KEY);
      }
      this.authMode = "owner";
      this.shareExpired = false;
      this.loginError = "";
      return true;
    },
    /** Sign out: clear the local session and revoke it server-side. */
    async logout() {
      const sessionToken =
        globalThis.localStorage?.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
      this.stopPolling();
      this.clearLocation();
      this.draft = null;
      this.issuedShare = null;
      this.clearSession();
      this.authMode = "none";
      this.loginError = "";
      this.resetPresence();
      if (sessionToken && !ENDPOINT_ERROR) {
        try {
          await fetchActionJson("revoke_session", {
            session_token: sessionToken,
          });
        } catch {
          // The local session is already gone; revocation is best effort.
        }
      }
    },
    /** Issue a fresh one-month magic link (owner session only). */
    async issueShare() {
      const json = await fetchActionJson("issue_share", this.authPayload());
      if (this.handleAuthFailure(json)) {
        throw new Error(SESSION_EXPIRED_MESSAGE);
      }
      if (!json.share_token) {
        throw new Error("発行に失敗しました");
      }
      this.issuedShare = {
        token: json.share_token,
        expiresAt: json.expires_at ?? "",
      };
      return this.issuedShare;
    },
    /** Revoke the magic link at once (owner session only). */
    async revokeShare() {
      const json = await fetchActionJson("revoke_share", this.authPayload());
      if (this.handleAuthFailure(json)) {
        throw new Error(SESSION_EXPIRED_MESSAGE);
      }
      if (json.revoked !== true) {
        throw new Error("無効化に失敗しました");
      }
      this.issuedShare = null;
    },
    resetPresence() {
      this.phase = "checking";
      this.code = "";
      this.statusText = "準備を確認中です";
      this.detailText = DEFAULT_DETAIL;
    },
    setCode(code) {
      this.phase = "state";
      this.code = code ?? "unavailable";
      this.statusText = presenceStatusText(this.code);
      this.detailText = presenceDetailText(this.code);
    },
    /**
     * Ask the API whether a one-time request can start. With showDraft
     * the returned mail draft is kept for the review dialog.
     */
    async prepare(showDraft) {
      let json;
      try {
        json = await postActionJson({
          action: "presence_owner_draft",
          ...this.authPayload(),
        });
      } catch {
        this.setCode("unavailable");
        return;
      }
      if (this.handleAuthFailure(json)) {
        return;
      }
      if (!isDraft(json)) {
        this.setCode(json.code);
        return;
      }
      this.phase = "ready";
      this.code = "";
      this.statusText = "1回だけ依頼できます";
      this.detailText = DEFAULT_DETAIL;
      if (showDraft) {
        this.draft = {
          from: json.from,
          to: json.to,
          subject: json.subject,
          body: json.body,
        };
      }
    },
    /** The request button: clear a shown location, else fetch the draft. */
    async requestDraft() {
      if (this.locationText) {
        this.clearLocation();
        this.setCode("not_armed");
        return;
      }
      await this.prepare(true);
    },
    cancelDraft() {
      this.draft = null;
    },
    stopPolling() {
      this.pollingEpoch += 1;
    },
    /** Hide the location (pagehide, manual clear, or the 90s timer). */
    clearLocation() {
      if (this.locationTimer) {
        clearTimeout(this.locationTimer);
        this.locationTimer = null;
      }
      this.locationText = "";
    },
    /**
     * Send the approved draft (exactly one mail) and poll for the
     * iPhone reply every 1.5 seconds until the request expires.
     */
    async sendDraft() {
      if (!this.draft) {
        return;
      }
      const approved = this.draft;
      this.draft = null;
      this.phase = "sending";
      this.statusText = "送信中です";
      let json;
      try {
        json = await postActionJson({
          action: "presence_owner_start",
          ...this.authPayload(),
          approved,
        });
      } catch {
        this.setCode("send_unknown");
        return;
      }
      if (this.handleAuthFailure(json)) {
        return;
      }
      if (json.code !== "waiting") {
        this.setCode(json.code);
        return;
      }
      const endMs = Date.parse(json.expiresAt);
      if (!json.requestId || !Number.isFinite(endMs)) {
        this.setCode("unavailable");
        return;
      }
      this.phase = "waiting";
      this.statusText = "iPhoneからの返信を待っています";
      this.detailText = "追加のメールは送りません。";
      const epoch = this.pollingEpoch;
      while (Date.now() <= endMs) {
        let result;
        try {
          result = await postActionJson({
            action: "presence_owner_result",
            ...this.authPayload(),
            requestId: json.requestId,
          });
        } catch {
          if (epoch === this.pollingEpoch) {
            this.setCode("unavailable");
          }
          return;
        }
        if (epoch !== this.pollingEpoch) {
          return;
        }
        if (this.handleAuthFailure(result)) {
          return;
        }
        if (result.code === "received") {
          if (!isReceivedLocation(result)) {
            this.setCode("unexpected");
            return;
          }
          this.phase = "received";
          this.statusText = "概略位置をシートに記録しました";
          this.detailText = formatCapturedAt(result.capturedAt);
          this.locationText = formatLocation(
            result.latitude,
            result.longitude,
          );
          this.locationTimer = setTimeout(() => {
            this.clearLocation();
            this.setCode("not_armed");
          }, LOCATION_TTL_MS);
          return;
        }
        if (result.code !== "waiting") {
          this.setCode(result.code);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        if (epoch !== this.pollingEpoch) {
          return;
        }
      }
      // Reaching here means the loop ran out of time; a stop during
      // the wait returns from inside the loop instead.
      this.setCode("expired");
    },
  },
});
