import { coarseMapPoint } from "@/domain/resultMap";
import { defineStore } from "pinia";
import {
  DEFAULT_DETAIL,
  DEFAULT_RECEPTION_DURATION,
  formatCapturedAt,
  formatLocation,
  formatReceptionRemaining,
  isDraft,
  isOpenReception,
  isPast,
  isReceivedLocation,
  presenceButtonDisabled,
  presenceDetailText,
  presenceStatusText,
  receptionRemainingSec,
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
export const RECEPTION_TICK_MS = 1000;
// How often an open page re-checks GAS for the confirmed repeat
// state (measuring / halted / stopped by another client).
export const RECEPTION_STATUS_POLL_SEC = 30;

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
async function postActionJson(payload, { cache } = {}) {
  const response = await fetch(PRESENCE_API_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload),
    ...(cache ? { cache } : {}),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

export const usePresenceStore = defineStore("presence", {
  state: () => ({
    // "none" (login gate), "owner" (Google session) or "share"
    // (magic link). Link management and sign-out are Google-only.
    authMode: "none",
    shareExpired: false,
    historyPlacesAccess: "",
    loginError: "",
    issuedShare: null,
    // Reception opened on this page (15/30/60 minutes or 2/4
    // hours). Opening it alone fetches no location and sends no
    // mail; once a measurement is requested it repeats every
    // 3 minutes while reception stays open.
    reception: {
      active: false,
      expiresAt: "",
      remainingSec: 0,
      durationMinutes: DEFAULT_RECEPTION_DURATION,
      code: "",
      message: "",
      busy: false,
      repeat: false,
      repeatCode: "",
    },
    receptionTimer: null,
    receptionRefreshing: false,
    repeatMeasure: false,
    stopUnconfirmed: false,
    // Explicit location request state.
    phase: "checking",
    // True while prepare() is talking to GAS (reception status or
    // the draft fetch). Buttons stay disabled for the whole call,
    // including the moment right after the request button is tapped.
    preparing: false,
    // True while the Google credential is being exchanged.
    exchanging: false,
    code: "",
    statusText: "準備を確認中です",
    detailText: DEFAULT_DETAIL,
    draft: null,
    requestPreview: null,
    locationText: "",
    locationPoint: null,
    // Bumped to stop an in-flight polling loop (sign-out, unmount).
    pollingEpoch: 0,
    sendGeneration: 0,
    locationTimer: null,
  }),
  getters: {
    endpointError: () => ENDPOINT_ERROR,
    isAuthenticated: (state) => state.authMode !== "none",
    showLoginGate: (state) =>
      state.authMode === "none" && !state.shareExpired,
    buttonLabel: (state) =>
      state.locationText ? "表示を消す" : "現在地を取得",
    receptionRemainingText: (state) =>
      formatReceptionRemaining(state.reception.remainingSec),
    // Any GAS call in flight: every action button on the page is
    // disabled until it settles, so nothing can be double-tapped
    // or raced against a request that is already running.
    gasBusy: (state) =>
      state.preparing ||
      state.exchanging ||
      state.reception.busy ||
      state.phase === "sending" ||
      state.phase === "waiting",
    buttonDisabled: (state) => {
      if (state.locationText) {
        return false;
      }
      if (state.preparing || state.reception.busy) {
        return true;
      }
      // Closed reception disables the request button; the reason and
      // the open control stay visible next to it, so a tap can never
      // look like it silently did nothing.
      if (!state.reception.active) {
        return true;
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
      const fromHash = parseShareToken(globalThis.location?.hash ?? "");
      if (fromHash) this.clearShareHash();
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
      if (fromHash) {
        globalThis.sessionStorage?.setItem(SHARE_TOKEN_STORAGE_KEY, fromHash);
      }
      const shareToken =
        globalThis.sessionStorage?.getItem(SHARE_TOKEN_STORAGE_KEY) ?? "";
      if (shareToken) {
        this.authMode = "share";
        this.loginError = "";
      }
      return this.authMode;
    },
    clearShareHash() {
      // Keep the token out of the address bar and history.
      globalThis.history?.replaceState(
        null,
        "",
        globalThis.location.pathname + globalThis.location.search,
      );
    },
    clearSession() {
      this.historyPlacesAccess = "";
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
      // Auth expiry must not silently drop a possibly-running
      // repeat: keep the warning (and, after re-login, the stop
      // button via the refreshed reception) until stop is confirmed.
      if (this.reception.active) this.stopUnconfirmed = true;
      if (this.repeatMeasure) {
        // Measuring is no longer confirmed once auth is lost.
        this.phase = "state";
        this.code = "unavailable";
        this.statusText = "停止が確認できていません";
        this.detailText =
          "定期計測が続いている可能性があります。再度ログインして停止してください。";
      }
      this.stopPolling();
      this.clearLocation();
      this.resetReception();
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
      this.historyPlacesAccess = "";
      this.authMode = "none";
      return true;
    },
    /**
     * Exchange the Google credential for a 30-day owner session and
     * save it (with its expiry) in localStorage.
     */
    async exchangeSession(credential) {
      if (this.exchanging) {
        return false;
      }
      this.exchanging = true;
      try {
        return await this.exchangeSessionOnce(credential);
      } finally {
        this.exchanging = false;
      }
    },
    async exchangeSessionOnce(credential) {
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
    /** Read history with the current owner or magic-link session. */
    async listEvents() {
      const mode = this.authMode;
      if (ENDPOINT_ERROR || (mode !== "owner" && mode !== "share")) return null;
      const key = mode === "owner" ? "session_token" : "share_token";
      const token = this.authPayload()[key];
      if (!token) return null;
      try {
        const payload = { action: "presence_owner_events", [key]: token, resolvePlaces: true };
        const json = await postActionJson(payload, { cache: "no-store" });
        if (this.authMode !== mode || this.authPayload()[key] !== token) return null;
        if (this.handleAuthFailure(json)) return null;
        this.historyPlacesAccess = json?.placesAccess || "";
        return Array.isArray(json?.events) ? json.events : null;
      } catch {
        return null;
      }
    },
    /** Register a place with the active authorized Presence session. */
    async registerHistoryPlace(place) {
      const mode = this.authMode;
      if (ENDPOINT_ERROR || mode === "none" || this.historyPlacesAccess !== "allowed") return "unavailable";
      const key = mode === "owner" ? "session_token" : "share_token";
      const token = this.authPayload()[key];
      if (!token) return "unavailable";
      try {
        const json = await postActionJson({
          action: "presence_owner_register_place", [key]: token,
          name: place.name, latitude: place.latitude, longitude: place.longitude,
        }, { cache: "no-store" });
        if (this.authMode !== mode || this.authPayload()[key] !== token ||
            this.handleAuthFailure(json)) return "unavailable";
        return json?.ok === true ? "saved" : json?.code || "unavailable";
      } catch {
        return "unavailable";
      }
    },
    /** Sign out: clear the local session and revoke it server-side. */
    async logout() {
      const sessionToken =
        globalThis.localStorage?.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
      // Signing out does not stop reception server-side.
      if (this.reception.active) this.stopUnconfirmed = true;
      this.stopPolling();
      this.clearLocation();
      this.draft = null;
      this.issuedShare = null;
      this.clearSession();
      globalThis.sessionStorage?.removeItem(SHARE_TOKEN_STORAGE_KEY);
      this.shareExpired = false;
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
    /** Link management always requires a Google owner session. */
    async issueShare() {
      if (this.authMode !== "owner") throw new Error("Googleログインが必要です");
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
    async revokeShare() {
      if (this.authMode !== "owner") throw new Error("Googleログインが必要です");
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
      this.resetReception();
      this.phase = "checking";
      this.code = "";
      this.statusText = "準備を確認中です";
      this.detailText = DEFAULT_DETAIL;
    },
    /** Forget reception locally and stop its countdown (logout etc.). */
    resetReception() {
      this.requestPreview = null;
      this.stopRepeatMeasure();
      this.stopReceptionTimer();
      this.reception = {
        active: false,
        expiresAt: "",
        remainingSec: 0,
        durationMinutes: DEFAULT_RECEPTION_DURATION,
        code: "",
        message: "",
        busy: false,
        repeat: false,
        repeatCode: "",
      };
    },
    stopReceptionTimer() {
      if (this.receptionTimer) {
        clearInterval(this.receptionTimer);
        this.receptionTimer = null;
      }
    },
    startReceptionTimer() {
      this.stopReceptionTimer();
      this.receptionTimer = setInterval(() => {
        this.tickReception();
      }, RECEPTION_TICK_MS);
    },
    /**
     * One countdown step: remaining time is always derived from the
     * expiry, and reaching it returns the page to the closed state.
     */
    tickReception() {
      if (!this.reception.active) {
        return;
      }
      const remainingSec = receptionRemainingSec(this.reception.expiresAt);
      if (remainingSec > 0) {
        this.reception.remainingSec = remainingSec;
        if (remainingSec % RECEPTION_STATUS_POLL_SEC === 0) {
          void this.pollReceptionStatus();
        }
        return;
      }
      const wasMeasuring = this.repeatMeasure;
      this.requestPreview = null;
      this.reception.active = false;
      this.reception.expiresAt = "";
      this.reception.remainingSec = 0;
      this.reception.code = "closed";
      this.reception.repeat = false;
      this.reception.repeatCode = "";
      this.reception.message = "";
      this.stopUnconfirmed = false;
      this.stopRepeatMeasure();
      this.stopReceptionTimer();
      this.alignClosedStatus("closed", wasMeasuring);
    },
    /**
     * Re-check the GAS-confirmed reception/repeat state while the
     * page stays open, so a halt, a confirmed start, or a stop by
     * another client reaches the screen without a reload. A manual
     * request in flight owns the status (and re-checks reception
     * when it settles), so polling skips it; measuring does not.
     */
    async pollReceptionStatus() {
      const manualInFlight =
        (this.phase === "waiting" || this.phase === "sending") &&
        !this.repeatMeasure;
      if (
        this.receptionRefreshing ||
        this.preparing ||
        this.reception.busy ||
        this.authMode === "none" ||
        manualInFlight ||
        (!this.reception.repeat && !this.repeatMeasure && !this.stopUnconfirmed)
      ) {
        return;
      }
      this.receptionRefreshing = true;
      try {
        await this.refreshReception();
      } finally {
        this.receptionRefreshing = false;
      }
    },
    /**
     * Show why requests cannot start, unless a location is on screen
     * or a request is already in flight (those keep their status;
     * clearing the display re-checks reception afterwards). A
     * confirmed stop/expiry of repeat measuring forces the closed
     * status even from the measuring phase, so "計測中" never
     * outlives the stop that GAS confirmed.
     */
    alignClosedStatus(code, force = false) {
      if (
        this.locationText ||
        (!force && (this.phase === "waiting" || this.phase === "sending"))
      ) {
        return;
      }
      this.setCode(code === "closed" ? "not_armed" : code);
    },
    /**
     * Apply a reception response to local state and return its code.
     * Only a well-formed open response (future expiry included)
     * opens reception; everything else fails closed with a reason.
     */
    applyReception(json) {
      const wasMeasuring = this.repeatMeasure;
      const manualInFlight =
        (this.phase === "waiting" || this.phase === "sending") &&
        !wasMeasuring;
      if (isOpenReception(json)) {
        const repeatCode = json.repeatCode ?? "";
        const repeat =
          json.repeat === true ||
          ["measuring", "waiting", "waiting_interval", "repeat_halted",
            "repeat_not_started"].includes(repeatCode);
        this.reception.active = true;
        this.reception.expiresAt = json.expiresAt;
        this.reception.remainingSec = receptionRemainingSec(json.expiresAt);
        this.reception.code = "open";
        this.reception.repeat = repeat;
        this.reception.repeatCode = repeatCode;
        // GAS confirmed the current state, so any earlier
        // unconfirmed-stop warning is resolved by what follows.
        this.stopUnconfirmed = false;
        this.startReceptionTimer();
        if (["measuring", "waiting", "waiting_interval"].includes(repeatCode)) {
          // Only a GAS-confirmed start may read as measuring.
          this.repeatMeasure = true;
          this.reception.message = "";
          if (!this.locationText && !manualInFlight) {
            this.phase = "waiting";
            this.code = "";
            this.statusText = "3分ごとに計測中です";
            this.detailText = "受付が終わるまで計測を続けます。";
          }
        } else if (repeat) {
          // Halted, not started, or an unconfirmed first send:
          // automatic sending stays stopped on screen too, with
          // reception (and the stop button) kept open.
          this.repeatMeasure = false;
          this.reception.message =
            repeatCode === "repeat_halted"
              ? presenceDetailText("repeat_halted")
              : "初回送信が確認できませんでした。停止してからもう一度お試しください。";
          if (!this.locationText && !manualInFlight) {
            this.phase = "state";
            this.code = repeatCode || "unavailable";
            this.statusText =
              repeatCode === "repeat_halted"
                ? presenceStatusText("repeat_halted")
                : "計測を開始できませんでした";
            this.detailText = this.reception.message;
          }
        } else {
          this.repeatMeasure = false;
          this.reception.message = "";
          if (wasMeasuring && !this.locationText && !manualInFlight) {
            this.phase = "ready";
            this.code = "";
            this.statusText = "受付中です";
            this.detailText = DEFAULT_DETAIL;
          }
        }
        return "open";
      }
      let code = json?.code ?? "unavailable";
      if (code === "open") {
        code = "unavailable";
      }
      this.requestPreview = null;
      if (code === "closed" || code === "disabled") {
        // GAS confirmed the stop: measuring must not remain.
        this.reception.active = false;
        this.reception.expiresAt = "";
        this.reception.remainingSec = 0;
        this.reception.code = code;
        this.reception.repeat = false;
        this.reception.repeatCode = "";
        this.stopUnconfirmed = false;
        this.reception.message =
          code === "closed" ? "" : presenceStatusText(code);
        this.stopRepeatMeasure();
        this.stopReceptionTimer();
        if (
          !this.locationText &&
          (wasMeasuring ||
            (this.phase !== "waiting" && this.phase !== "sending"))
        ) {
          this.setCode(code === "closed" ? "not_armed" : code);
        }
        return code;
      }
      this.reception.code = code;
      if (this.reception.active) {
        // Unknown or rejected: reception and repeat measuring may
        // still be running server-side. Keep the stop button and
        // the countdown, claim neither measuring nor stopped, and
        // let the status poll reflect the confirmed state later.
        this.stopUnconfirmed = true;
        this.repeatMeasure = false;
        this.reception.message =
          "状態を確認できませんでした。定期計測が続いている可能性があります。停止するか、しばらく待ってください。";
        if (!this.locationText && !manualInFlight) {
          this.phase = "state";
          this.code = code;
          this.statusText = "状態を確認できませんでした";
          this.detailText = this.reception.message;
        }
        if (!this.receptionTimer) {
          this.startReceptionTimer();
        }
      } else {
        this.reception.repeat = false;
        this.reception.repeatCode = "";
        this.reception.message = presenceStatusText(code);
        this.stopRepeatMeasure();
        this.stopReceptionTimer();
      }
      return code;
    },
    /**
     * Fetch the current reception status. Returns "open", "closed",
     * another contract code, or "auth" after an auth failure has
     * already returned the page to the login gate.
     */
    async refreshReception() {
      const epoch = this.pollingEpoch;
      let json;
      try {
        json = await postActionJson({
          action: "presence_reception_status",
          ...this.authPayload(),
        });
      } catch {
        // A stop that landed while this check was in flight wins
        // over its late result, confirmed or not.
        if (epoch !== this.pollingEpoch) {
          return "stale";
        }
        return this.applyReception({ code: "unavailable" });
      }
      if (this.handleAuthFailure(json)) {
        return "auth";
      }
      if (epoch !== this.pollingEpoch) {
        return "stale";
      }
      return this.applyReception(json);
    },
    /**
     * Show reception as open, unless a location is on screen or a
     * request is already in flight (those keep their status).
     */
    alignOpenStatus() {
      if (
        this.reception.repeat ||
        this.locationText ||
        this.phase === "waiting" ||
        this.phase === "sending"
      ) {
        // Repeat state was already reflected by applyReception
        // (measuring / halted / not started); never overwrite it
        // with a plain "受付中".
        return;
      }
      this.phase = "ready";
      this.code = "";
      this.statusText = "受付中です";
      this.detailText = DEFAULT_DETAIL;
    },
    /**
     * Open reception for the selected duration. This alone fetches
     * no location, asks for no draft, and sends no mail; the next
     * explicit request does that.
     */
    async openReception(durationMinutes = this.reception.durationMinutes, action = "presence_reception_open", repeat = false) {
      if (this.reception.busy || this.preparing) {
        return;
      }
      this.reception.busy = true;
      try {
        let json;
        try {
          json = await postActionJson({
            action,
            ...this.authPayload(),
            durationMinutes,
            repeat,
          });
        } catch {
          json = { code: "unavailable" };
        }
        if (this.handleAuthFailure(json)) {
          return;
        }
        const code = this.applyReception(json);
        if (code === "open") {
          this.alignOpenStatus();
        } else if (!this.reception.active) {
          this.alignClosedStatus(code);
        }
        // An unknown result while reception was already open keeps
        // the unconfirmed-state warning applyReception set.
        return code;
      } finally {
        this.reception.busy = false;
      }
    },
    /** Stop reception at once; an unconfirmed stop keeps it open. */
    async closeReception() {
      // An unconfirmed start/stop must always be stoppable, even
      // when this page never saw reception as active: GAS may
      // have opened it and started measuring.
      if (this.reception.busy ||
          (!this.reception.active && !this.stopUnconfirmed)) {
        return;
      }
      // Stopping must work while a measurement is pending too:
      // cancel local polling first, then close server-side.
      this.stopPolling();
      this.reception.busy = true;
      try {
        let json;
        try {
          json = await postActionJson({
            action: "presence_reception_close",
            ...this.authPayload(),
          });
        } catch {
          json = { code: "unavailable" };
        }
        if (this.handleAuthFailure(json)) {
          return;
        }
        if (json?.code === "open") {
          this.applyReception(json);
        }
        if (json?.code !== "closed" && json?.code !== "disabled") {
          // The stop was not confirmed (rejected or unreachable),
          // so reception and repeat measuring may still be running
          // server-side: keep the stop button and say so plainly.
          this.reception.active = true;
          this.stopUnconfirmed = true;
          this.reception.code = json?.code ?? "unavailable";
          this.reception.message =
            "停止できませんでした。定期計測が続いている可能性があります。もう一度停止してください。";
          this.statusText = "停止できませんでした";
          this.detailText =
            "定期計測が続いている可能性があります。もう一度停止してください。";
          return;
        }
        // applyReception clears a measuring display on a
        // GAS-confirmed stop; alignClosedStatus covers the rest.
        const code = this.applyReception(json);
        this.alignClosedStatus(code);
      } finally {
        this.reception.busy = false;
      }
    },
    setCode(code) {
      this.phase = "state";
      this.code = code ?? "unavailable";
      this.statusText = presenceStatusText(this.code);
      this.detailText = presenceDetailText(this.code);
    },
    /**
     * Ask the API whether an explicit request can start. Reception
     * status is fetched first and the status line is aligned with
     * it: closed reception shows "受付を開いてください" without
     * asking for a draft. With showDraft the returned mail draft is
     * kept for the review dialog.
     */
    async prepare(showDraft, receptionCode) {
      if (this.preparing) {
        return;
      }
      this.preparing = true;
      this.requestPreview = null;
      try {
        await this.prepareOnce(showDraft, receptionCode);
      } finally {
        this.preparing = false;
      }
    },
    async prepareOnce(showDraft, receptionCode) {
      const epoch = this.pollingEpoch;
      receptionCode ??= await this.refreshReception();
      if (receptionCode === "auth" || receptionCode === "stale") {
        return;
      }
      if (receptionCode !== "open") {
        if (!this.reception.active) {
          this.setCode(receptionCode === "closed" ? "not_armed" : receptionCode);
        }
        // Still active means the state is unconfirmed; keep the
        // warning and stop button applyReception left in place.
        return;
      }
      if (this.reception.repeat) {
        // GAS owns repeat measuring (measuring / halted / not
        // started, already reflected): no manual draft may be
        // offered on top of it, and none is needed.
        return;
      }
      let json;
      try {
        json = await postActionJson({
          action: "presence_owner_draft",
          ...this.authPayload(),
        });
      } catch {
        if (epoch !== this.pollingEpoch) {
          return;
        }
        this.setCode("unavailable");
        return;
      }
      if (this.handleAuthFailure(json)) {
        return;
      }
      if (epoch !== this.pollingEpoch) {
        // A stop landed while the draft was in flight; its
        // confirmed state wins over this late draft.
        return;
      }
      if (!isDraft(json)) {
        this.setCode(json.code);
        if (json.code === "not_armed" || json.code === "disabled") {
          // Reception closed (or was disabled) between the status
          // check and the draft: re-align the reception display.
          await this.refreshReception();
        }
        return;
      }
      this.phase = "ready";
      this.code = "";
      this.statusText = "受付中です";
      this.detailText = DEFAULT_DETAIL;
      const preview = { from: json.from, to: json.to, subject: json.subject, body: json.body };
      this.requestPreview = preview;
      if (showDraft) this.draft = preview;
    },
    /** One press with a duration opens reception and starts
     * measuring every 3 minutes until reception ends. The server
     * preserves any reception opened meanwhile by another client.
     * Never fall back to a replacing open or send after an uncertain response.
     */
    async requestLocationWithReception(durationMinutes) {
      // Repeat measuring is the owner's own operation; a share
      // (magic-link) session can only open reception and request
      // one location. GAS enforces the same separation.
      if (this.authMode !== "owner") {
        this.phase = "state";
        this.code = "repeat_owner_only";
        this.statusText = "定期計測は本人ログインが必要です";
        this.detailText =
          "共有リンクでは受付を開いて1回だけ取得できます。";
        this.reception.message = this.detailText;
        return;
      }
      if (this.gasBusy || this.draft || this.reception.active) return;
      this.clearLocation();
      const code = await this.openReception(durationMinutes, "presence_reception_ensure", true);
      if (code !== "open") {
        this.stopRepeatMeasure();
        if (code === "unavailable" || code === "busy") {
          // The response is unknown: GAS may have opened reception
          // and started measuring. The browser sends nothing on
          // its own, and the warning stays until a later status
          // check (or pressing a duration again, which ensures the
          // same reception) confirms the actual state.
          this.stopUnconfirmed = true;
          this.phase = "state";
          this.code = code;
          this.statusText = "計測の開始を確認できませんでした";
          this.detailText =
            "定期計測が始まっている可能性があります。今すぐ停止するか、もう一度押して状態を確認してください。";
          this.reception.message = this.detailText;
        }
        return;
      }
      // GAS sends the first measurement as well as the repeats;
      // the browser never sends, so they cannot duplicate.
      // applyReception has already reflected the GAS-confirmed
      // state: measuring only on a confirmed start, halted /
      // not-started otherwise, with the stop button kept open.
      if (!this.repeatMeasure && !this.reception.repeat) {
        // Reception opened without repeat (for example an older
        // GAS): that is not a measuring start either.
        this.phase = "state";
        this.code = this.reception.repeatCode || "unavailable";
        this.statusText = "計測を開始できませんでした";
        this.detailText =
          "初回送信が確認できませんでした。停止してからもう一度お試しください。";
        this.reception.message = this.detailText;
      }
    },
    // This action is only called by an explicit UI press on the displayed
    // draft. WebMCP continues to use its separate draft/confirmation path.
    async requestLocationOnce() {
      if (this.gasBusy || this.draft || !this.requestPreview || !this.reception.active || this.reception.repeat) return;
      const approved = this.requestPreview;
      this.requestPreview = null;
      // Only the first measurement starts here; the server-side
      // tick repeats every 3 minutes, so the browser never sends
      // a duplicate for the same slot.
      await this.sendDraft(approved);
    },
    /** Stop the 3-minute repeat (close, expiry, sign-out, unmount). */
    stopRepeatMeasure() {
      this.repeatMeasure = false;
    },
    /**
     * The request button: clear a shown location (then re-check
     * reception), else fetch the draft. While reception is closed
     * the button is disabled with the reason on screen, and a direct
     * call still does nothing rather than sending anything.
     */
    async requestDraft() {
      if (
        this.preparing ||
        this.phase === "sending" ||
        this.phase === "waiting"
      ) {
        return;
      }
      if (this.locationText) {
        this.clearLocation();
        await this.prepare(false);
        return;
      }
      if (!this.reception.active) {
        return;
      }
      await this.prepare(true);
    },
    cancelDraft() {
      if (this.phase === "sending" || this.phase === "waiting") {
        return;
      }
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
      this.locationPoint = null;
    },
    /**
     * Send the approved draft (exactly one mail) and poll for the
     * iPhone reply every 1.5 seconds until the request expires.
     * Reception stays open across requests, so its status is
     * re-fetched after every terminal result.
     */
    async sendDraft(approved = this.draft) {
      if (
        !approved ||
        this.phase === "sending" ||
        this.phase === "waiting" ||
        this.reception.repeat
      ) {
        // A manual send must never resume a halted repeat or
        // duplicate a measuring one; GAS owns repeat sending.
        return;
      }
      if (!this.reception.active) {
        // Reception closed while the draft was under review: send
        // nothing and show why.
        this.draft = null;
        this.alignClosedStatus("closed");
        return;
      }
      this.draft = null;
      this.sendGeneration += 1;
      const startEpoch = this.pollingEpoch;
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
        if (startEpoch !== this.pollingEpoch) return;
        this.setCode("send_unknown");
        await this.refreshReception();
        return;
      }
      if (startEpoch !== this.pollingEpoch) return;
      if (this.handleAuthFailure(json)) {
        return;
      }
      if (json.code !== "waiting") {
        this.setCode(json.code);
        await this.refreshReception();
        return;
      }
      const endMs = Date.parse(json.expiresAt);
      if (!json.requestId || !Number.isFinite(endMs)) {
        this.setCode("unavailable");
        await this.refreshReception();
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
            await this.refreshReception();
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
            await this.refreshReception();
            return;
          }
          this.phase = "received";
          this.statusText = "概略位置をシートに記録しました";
          this.detailText = formatCapturedAt(result.capturedAt);
          this.locationText = formatLocation(
            result.latitude,
            result.longitude,
          );
          this.locationPoint = coarseMapPoint(result.latitude, result.longitude);
          this.locationTimer = setTimeout(() => {
            this.clearLocation();
            // Reception is not closed by a request, so re-check it
            // once the display clears.
            this.prepare(false);
          }, LOCATION_TTL_MS);
          await this.refreshReception();
          return;
        }
        if (result.code !== "waiting") {
          this.setCode(result.code);
          await this.refreshReception();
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
      await this.refreshReception();
    },
  },
});
