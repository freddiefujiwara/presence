import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createPinia, setActivePinia } from "pinia";
import {
  ENDPOINT_ERROR,
  LOCATION_TTL_MS,
  POLL_INTERVAL_MS,
  PRESENCE_API_URL,
  RECEPTION_TICK_MS,
  SESSION_EXPIRES_STORAGE_KEY,
  SESSION_TOKEN_STORAGE_KEY,
  SHARE_TOKEN_STORAGE_KEY,
  usePresenceStore,
} from "../../src/stores/presence";

const DRAFT = {
  from: "owner@example.com",
  to: "recipient@example.com",
  subject: "Presence-Location: ＜新しい依頼ID＞",
  body: "dummy body",
};
const FUTURE = "2999-01-01T00:00:00.000Z";
const PAST = "2000-01-01T00:00:00.000Z";
const OPEN = { code: "open", active: true, expiresAt: FUTURE, remainingSec: 900 };
const CLOSED = { code: "closed", active: false, remainingSec: 0 };

function jsonResponse(body, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

/** Queue of fetch results: bodies, or Errors to throw. */
function mockFetch(...results) {
  const fetchMock = vi.fn(async () => {
    const next = results.shift();
    if (next instanceof Error) {
      throw next;
    }
    return next;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function signInOwner() {
  localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, "dummy-session");
  localStorage.setItem(SESSION_EXPIRES_STORAGE_KEY, FUTURE);
  const store = usePresenceStore();
  store.init();
  return store;
}

function signInShare() {
  sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, "dummy-share");
  const store = usePresenceStore();
  store.init();
  return store;
}

describe("presence store", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/presence/");
  });

  afterEach(() => {
    usePresenceStore().stopReceptionTimer();
    usePresenceStore().stopRepeatMeasure();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses the production endpoint by default outside staging", () => {
    expect(PRESENCE_API_URL).toMatch(
      /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/,
    );
    expect(ENDPOINT_ERROR).toBe("");
    expect(POLL_INTERVAL_MS).toBe(1500);
    expect(LOCATION_TTL_MS).toBe(90000);
    expect(RECEPTION_TICK_MS).toBe(1000);
  });

  describe("init", () => {
    it("shows the login gate when nothing is saved", () => {
      const store = usePresenceStore();
      expect(store.init()).toBe("none");
      expect(store.showLoginGate).toBe(true);
      expect(store.isAuthenticated).toBe(false);
    });

    it("restores a saved owner session", () => {
      const store = signInOwner();
      expect(store.authMode).toBe("owner");
      expect(store.isAuthenticated).toBe(true);
      expect(store.showLoginGate).toBe(false);
    });

    it("restores a session whose expiry is unknown", () => {
      localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, "dummy-session");
      const store = usePresenceStore();
      expect(store.init()).toBe("owner");
    });

    it("drops an expired owner session back to the login gate", () => {
      localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, "dummy-session");
      localStorage.setItem(SESSION_EXPIRES_STORAGE_KEY, PAST);
      const store = usePresenceStore();
      expect(store.init()).toBe("none");
      expect(store.loginError).toContain("有効期限が切れました");
      expect(localStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBeNull();
      expect(localStorage.getItem(SESSION_EXPIRES_STORAGE_KEY)).toBeNull();
    });

    it("takes a magic link from the hash into sessionStorage", () => {
      window.history.replaceState(null, "", "/presence/#share=dummy-share");
      const store = usePresenceStore();
      expect(store.init()).toBe("share");
      expect(sessionStorage.getItem(SHARE_TOKEN_STORAGE_KEY)).toBe(
        "dummy-share",
      );
      // The token is removed from the address bar.
      expect(window.location.hash).toBe("");
    });

    it("restores a saved share token", () => {
      const store = signInShare();
      expect(store.authMode).toBe("share");
    });

    it("prefers the owner session over a share link", () => {
      sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, "dummy-share");
      const store = signInOwner();
      expect(store.authMode).toBe("owner");
    });

    it("copes when location is unavailable", () => {
      vi.stubGlobal("location", undefined);
      const store = usePresenceStore();
      expect(store.init()).toBe("none");
    });

    it("falls back to the share link when the session has expired", () => {
      localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, "dummy-session");
      localStorage.setItem(SESSION_EXPIRES_STORAGE_KEY, PAST);
      sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, "dummy-share");
      const store = usePresenceStore();
      expect(store.init()).toBe("share");
      expect(store.loginError).toBe("");
    });
  });

  describe("exchangeSession", () => {
    it("saves the 30-day session and its expiry", async () => {
      const fetchMock = mockFetch(
        jsonResponse({
          session_token: "dummy-session",
          expires_at: FUTURE,
          ttl_seconds: 2592000,
        }),
      );
      const store = usePresenceStore();
      await expect(store.exchangeSession("dummy-credential")).resolves.toBe(
        true,
      );
      expect(store.authMode).toBe("owner");
      expect(localStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBe(
        "dummy-session",
      );
      expect(localStorage.getItem(SESSION_EXPIRES_STORAGE_KEY)).toBe(FUTURE);
      const url = new URL(fetchMock.mock.calls[0][0]);
      expect(url.searchParams.get("action")).toBe("exchange_session");
      expect(url.searchParams.get("id_token")).toBe("dummy-credential");
    });

    it("saves the session without an expiry when none is returned", async () => {
      localStorage.setItem(SESSION_EXPIRES_STORAGE_KEY, PAST);
      mockFetch(jsonResponse({ session_token: "dummy-session" }));
      const store = usePresenceStore();
      await expect(store.exchangeSession("dummy-credential")).resolves.toBe(
        true,
      );
      expect(localStorage.getItem(SESSION_EXPIRES_STORAGE_KEY)).toBeNull();
    });

    it("reports a forbidden account", async () => {
      mockFetch(jsonResponse({ status: 403, error: "forbidden" }));
      const store = usePresenceStore();
      await expect(store.exchangeSession("dummy-credential")).resolves.toBe(
        false,
      );
      expect(store.loginError).toBe("このアカウントでは利用できません。");
      expect(store.authMode).toBe("none");
    });

    it("reports a rejected credential", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = usePresenceStore();
      await expect(store.exchangeSession("dummy-credential")).resolves.toBe(
        false,
      );
      expect(store.loginError).toContain("ログインに失敗しました");
    });

    it("reports a response without a session token", async () => {
      mockFetch(jsonResponse({}));
      const store = usePresenceStore();
      await expect(store.exchangeSession("dummy-credential")).resolves.toBe(
        false,
      );
      expect(store.loginError).toContain("ログインに失敗しました");
    });

    it("reports a network failure", async () => {
      mockFetch(new Error("offline"));
      const store = usePresenceStore();
      await expect(store.exchangeSession("dummy-credential")).resolves.toBe(
        false,
      );
      expect(store.loginError).toContain("ログインに失敗しました");
    });

    it("reports an HTTP failure", async () => {
      mockFetch(jsonResponse({}, false, 500));
      const store = usePresenceStore();
      await expect(store.exchangeSession("dummy-credential")).resolves.toBe(
        false,
      );
      expect(store.loginError).toContain("ログインに失敗しました");
    });
  });

  describe("logout", () => {
    it("clears the session and revokes it server-side", async () => {
      const fetchMock = mockFetch(jsonResponse({ revoked: true }));
      const store = signInOwner();
      store.issuedShare = { token: "dummy-share", expiresAt: FUTURE };
      await store.logout();
      expect(store.authMode).toBe("none");
      expect(store.issuedShare).toBeNull();
      expect(store.statusText).toBe("準備を確認中です");
      expect(localStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBeNull();
      const url = new URL(fetchMock.mock.calls[0][0]);
      expect(url.searchParams.get("action")).toBe("revoke_session");
      expect(url.searchParams.get("session_token")).toBe("dummy-session");
    });

    it("still signs out when revocation fails", async () => {
      mockFetch(new Error("offline"));
      const store = signInOwner();
      await store.logout();
      expect(store.authMode).toBe("none");
    });

    it("does not call the API without a session", async () => {
      const fetchMock = mockFetch();
      const store = usePresenceStore();
      await store.logout();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("clears a share-link token without a server request", async () => {
      const fetchMock = mockFetch();
      sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, "dummy-share");
      const store = usePresenceStore();
      store.init();
      await store.logout();
      expect(store.authMode).toBe("none");
      expect(sessionStorage.getItem(SHARE_TOKEN_STORAGE_KEY)).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("issueShare / revokeShare", () => {
    it("does not send link-management requests from a magic link", async () => {
      const fetchMock = mockFetch();
      sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, "dummy-share");
      const store = usePresenceStore();
      store.init();
      await expect(store.issueShare()).rejects.toThrow("Googleログインが必要です");
      await expect(store.revokeShare()).rejects.toThrow("Googleログインが必要です");
      expect(store.authMode).toBe("share");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("issues a one-month magic link", async () => {
      const fetchMock = mockFetch(
        jsonResponse({
          share_token: "dummy-share",
          expires_at: FUTURE,
          ttl_seconds: 2592000,
        }),
      );
      const store = signInOwner();
      await expect(store.issueShare()).resolves.toEqual({
        token: "dummy-share",
        expiresAt: FUTURE,
      });
      expect(store.issuedShare.token).toBe("dummy-share");
      const url = new URL(fetchMock.mock.calls[0][0]);
      expect(url.searchParams.get("action")).toBe("issue_share");
      expect(url.searchParams.get("session_token")).toBe("dummy-session");
    });

    it("issues a link without an expiry when none is returned", async () => {
      mockFetch(jsonResponse({ share_token: "dummy-share" }));
      const store = signInOwner();
      await store.issueShare();
      expect(store.issuedShare.expiresAt).toBe("");
    });

    it("omits an empty session token from the query", async () => {
      const fetchMock = mockFetch(
        jsonResponse({ status: 401, error: "unauthorized" }),
      );
      const store = signInOwner();
      localStorage.clear();
      await expect(store.issueShare()).rejects.toThrow("有効期限が切れました");
      const url = new URL(fetchMock.mock.calls[0][0]);
      expect(url.searchParams.has("session_token")).toBe(false);
    });

    it("throws when issuing returns no token", async () => {
      mockFetch(jsonResponse({}));
      const store = signInOwner();
      await expect(store.issueShare()).rejects.toThrow("発行に失敗しました");
    });

    it("returns to the login gate when the session is refused", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = signInOwner();
      await expect(store.issueShare()).rejects.toThrow("有効期限が切れました");
      expect(store.authMode).toBe("none");
      expect(store.loginError).toContain("有効期限が切れました");
      expect(localStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBeNull();
    });

    it("revokes the magic link", async () => {
      const fetchMock = mockFetch(jsonResponse({ revoked: true }));
      const store = signInOwner();
      store.issuedShare = { token: "dummy-share", expiresAt: FUTURE };
      await store.revokeShare();
      expect(store.issuedShare).toBeNull();
      const url = new URL(fetchMock.mock.calls[0][0]);
      expect(url.searchParams.get("action")).toBe("revoke_share");
    });

    it("throws when revoking is not confirmed", async () => {
      mockFetch(jsonResponse({ revoked: false }));
      const store = signInOwner();
      await expect(store.revokeShare()).rejects.toThrow(
        "無効化に失敗しました",
      );
    });

    it("returns to the login gate when revoking is refused", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = signInOwner();
      await expect(store.revokeShare()).rejects.toThrow("有効期限が切れました");
      expect(store.authMode).toBe("none");
    });
  });

  describe("prepare", () => {
    it("checks reception first, then reports ready without keeping the draft", async () => {
      const fetchMock = mockFetch(jsonResponse(OPEN), jsonResponse(DRAFT));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.phase).toBe("ready");
      expect(store.statusText).toBe("受付中です");
      expect(store.reception.active).toBe(true);
      expect(store.buttonDisabled).toBe(false);
      expect(store.draft).toBeNull();
      const bodies = fetchMock.mock.calls.map(([, init]) => {
        expect(init.method).toBe("POST");
        return JSON.parse(init.body);
      });
      expect(bodies).toEqual([
        {
          action: "presence_reception_status",
          session_token: "dummy-session",
        },
        {
          action: "presence_owner_draft",
          session_token: "dummy-session",
        },
      ]);
    });

    it("keeps the draft for the review dialog when asked", async () => {
      mockFetch(jsonResponse(OPEN), jsonResponse(DRAFT));
      const store = signInShare();
      store.reception.active = true;
      await store.requestDraft();
      expect(store.draft).toEqual(DRAFT);
      store.cancelDraft();
      expect(store.draft).toBeNull();
    });

    it("sends the share token in share mode", async () => {
      const fetchMock = mockFetch(jsonResponse(OPEN), jsonResponse(DRAFT));
      const store = signInShare();
      await store.prepare(false);
      const bodies = fetchMock.mock.calls.map(([, init]) =>
        JSON.parse(init.body),
      );
      expect(bodies).toEqual([
        { action: "presence_reception_status", share_token: "dummy-share" },
        { action: "presence_owner_draft", share_token: "dummy-share" },
      ]);
    });

    it.each([
      ["disabled", "位置取得は無効です"],
      ["unavailable", "接続を確認してください"],
      ["invalid_duration", "受付時間の選択を確認してください"],
    ])("shows the %s reception state without asking for a draft", async (code, statusText) => {
      const fetchMock = mockFetch(jsonResponse({ code, active: false }));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.statusText).toBe(statusText);
      expect(store.reception.active).toBe(false);
      expect(store.buttonDisabled).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("shows closed reception as not_armed with the request disabled", async () => {
      const fetchMock = mockFetch(jsonResponse(CLOSED));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.code).toBe("not_armed");
      expect(store.statusText).toBe("受付を開いてください");
      expect(store.detailText).toBe(
        "受付を開いて取得を始めると、受付が終わるまで3分ごとに計測します。",
      );
      expect(store.reception.active).toBe(false);
      // The button must not look tappable while reception is closed.
      expect(store.buttonDisabled).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).action).toBe(
        "presence_reception_status",
      );
    });

    it.each([
      ["off", "iPhoneの共有モードがオフです", false],
      ["busy", "別の依頼が処理中です", false],
      ["unavailable", "接続を確認してください", true],
    ])("shows the %s draft state while reception stays open", async (code, statusText, disabled) => {
      mockFetch(jsonResponse(OPEN), jsonResponse({ code }));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.statusText).toBe(statusText);
      expect(store.reception.active).toBe(true);
      expect(store.buttonDisabled).toBe(disabled);
    });

    it.each([
      ["not_armed", CLOSED],
      ["disabled", { code: "disabled", active: false }],
    ])("re-aligns reception when the draft says %s", async (code, status) => {
      const fetchMock = mockFetch(
        jsonResponse(OPEN),
        jsonResponse({ code }),
        jsonResponse(status),
      );
      const store = signInOwner();
      await store.prepare(false);
      expect(store.code).toBe(code);
      expect(store.reception.active).toBe(false);
      expect(store.buttonDisabled).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("treats a response without a code as unavailable", async () => {
      mockFetch(jsonResponse({}));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.code).toBe("unavailable");
    });

    it("shows unavailable on a network failure", async () => {
      mockFetch(new Error("offline"));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.code).toBe("unavailable");
      expect(store.buttonDisabled).toBe(true);
    });

    it("shows unavailable on an HTTP failure", async () => {
      mockFetch(jsonResponse({}, false, 500));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.code).toBe("unavailable");
    });

    it("treats a draft response without a code as unavailable", async () => {
      mockFetch(jsonResponse(OPEN), jsonResponse({}));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.code).toBe("unavailable");
      expect(store.reception.active).toBe(true);
    });

    it("shows unavailable when the draft fetch fails while reception is open", async () => {
      mockFetch(jsonResponse(OPEN), new Error("offline"));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.code).toBe("unavailable");
      expect(store.reception.active).toBe(true);
      expect(store.buttonDisabled).toBe(true);
    });

    it("returns to the login gate when the draft fetch is refused", async () => {
      mockFetch(
        jsonResponse(OPEN),
        jsonResponse({ status: 401, error: "unauthorized" }),
      );
      const store = signInOwner();
      await store.prepare(false);
      expect(store.authMode).toBe("none");
      expect(store.reception.active).toBe(false);
    });

    it("sends an empty token when storage was cleared mid-session", async () => {
      const fetchMock = mockFetch(jsonResponse(CLOSED));
      const store = signInOwner();
      localStorage.clear();
      await store.prepare(false);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_reception_status",
        session_token: "",
      });
    });

    it("sends an empty share token when storage was cleared", async () => {
      const fetchMock = mockFetch(jsonResponse(CLOSED));
      const store = signInShare();
      sessionStorage.clear();
      await store.prepare(false);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_reception_status",
        share_token: "",
      });
    });

    it("shows the expired-link screen when a share token is refused", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = signInShare();
      await store.prepare(false);
      expect(store.shareExpired).toBe(true);
      expect(store.authMode).toBe("none");
      expect(store.showLoginGate).toBe(false);
      expect(sessionStorage.getItem(SHARE_TOKEN_STORAGE_KEY)).toBeNull();
    });

    it("returns to the login gate when the session is refused", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.authMode).toBe("none");
      expect(store.loginError).toContain("有効期限が切れました");
    });

    it("reports a forbidden account on refusal", async () => {
      mockFetch(jsonResponse({ status: 403, error: "forbidden" }));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.loginError).toBe("このアカウントでは利用できません。");
    });
  });

  describe("one-click location request", () => {
    it("sends only the displayed draft, disables while sending, and does not retry", async () => {
      const store = signInOwner();
      store.reception.active = true;
      const approved = { ...DRAFT };
      delete approved.code;
      store.requestPreview = approved;
      let release;
      const fetcher = vi.fn()
        .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }))
        .mockResolvedValueOnce(jsonResponse({ code: "closed" }));
      vi.stubGlobal("fetch", fetcher);
      const first = store.requestLocationOnce();
      expect(store.buttonDisabled).toBe(true);
      await store.requestLocationOnce();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
        action: "presence_owner_start", session_token: "dummy-session", approved,
      });
      release(jsonResponse({ code: "expired" }));
      await first;
      expect(fetcher.mock.calls.filter(([, options]) =>
        JSON.parse(options.body).action === "presence_owner_start")).toHaveLength(1);
      expect(store.requestPreview).toBeNull();
    });

    it("cannot send without an open reception or preview, or while a WebMCP draft is under review", async () => {
      const store = signInOwner();
      const mock = mockFetch();
      await store.requestLocationOnce();
      store.requestPreview = { ...DRAFT };
      await store.requestLocationOnce();
      store.reception.active = true;
      store.draft = { ...DRAFT };
      await store.requestLocationOnce();
      expect(mock).not.toHaveBeenCalled();
    });

    it("does not repeat from the browser; the server tick owns repeats", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-21T05:00:00.000Z"));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = "2026-12-21T05:15:00.000Z";
      store.repeatMeasure = true;
      store.requestPreview = { ...DRAFT };
      const open = jsonResponse({
        code: "open", active: true,
        expiresAt: "2026-12-21T05:15:00.000Z", remainingSec: 900,
      });
      const fetchMock = mockFetch(
        jsonResponse({ code: "expired" }), open,
      );
      await store.requestLocationOnce();
      const starts = () => fetchMock.mock.calls.filter(([, o]) =>
        JSON.parse(o.body).action === "presence_owner_start").length;
      expect(starts()).toBe(1);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(starts()).toBe(1);
    });
  });

  describe("sendDraft", () => {
    function armDraft(store) {
      store.reception.active = true;
      store.reception.expiresAt = "2026-12-21T05:15:00.000Z";
      store.reception.remainingSec = 900;
      store.draft = { ...DRAFT };
    }

    it("does nothing without a draft", async () => {
      const fetchMock = mockFetch();
      const store = signInOwner();
      await store.sendDraft();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends once, polls, and shows the location for 90 seconds", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-21T05:00:00.000Z"));
      const fetchMock = mockFetch(
        jsonResponse({
          code: "waiting",
          requestId: "dummy-request",
          expiresAt: "2026-12-21T05:02:00.000Z",
        }),
        jsonResponse({ code: "waiting" }),
        jsonResponse({
          code: "received",
          latitude: "35.123",
          longitude: "139.123",
          capturedAt: "2026-12-21T05:00:09.000Z",
        }),
        // Reception is re-fetched after the result; a request does
        // not close it.
        jsonResponse({
          code: "open",
          active: true,
          expiresAt: "2026-12-21T05:15:00.000Z",
          remainingSec: 899,
        }),
        // Clearing the display after 90s re-checks reception and
        // readiness.
        jsonResponse({
          code: "open",
          active: true,
          expiresAt: "2026-12-21T05:15:00.000Z",
          remainingSec: 809,
        }),
        jsonResponse(DRAFT),
      );
      const store = signInOwner();
      armDraft(store);
      const sending = store.sendDraft();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.statusText).toBe("iPhoneからの返信を待っています");
      expect(store.detailText).toBe("追加のメールは送りません。");
      expect(store.buttonDisabled).toBe(true);
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      await sending;
      expect(store.statusText).toBe("概略位置をシートに記録しました");
      expect(store.detailText).toBe("取得時刻：14:00:09（日本時間）");
      expect(store.locationText).toBe("緯度 35.123° ／ 経度 139.123°");
      expect(store.buttonLabel).toBe("表示を消す");
      expect(store.buttonDisabled).toBe(false);
      expect(store.reception.active).toBe(true);
      expect(store.reception.remainingSec).toBe(899);
      expect(store.receptionRemainingText).toBe("残り 14分59秒");
      // The approved draft is sent exactly as reviewed, exactly once.
      const bodies = fetchMock.mock.calls.map(([, init]) =>
        JSON.parse(init.body),
      );
      expect(bodies[0]).toEqual({
        action: "presence_owner_start",
        session_token: "dummy-session",
        approved: DRAFT,
      });
      expect(bodies[1]).toEqual({
        action: "presence_owner_result",
        session_token: "dummy-session",
        requestId: "dummy-request",
      });
      expect(bodies[3]).toEqual({
        action: "presence_reception_status",
        session_token: "dummy-session",
      });
      // 90 seconds later the location disappears on its own and
      // reception is re-checked; it is still open for the next
      // explicit request.
      await vi.advanceTimersByTimeAsync(LOCATION_TTL_MS);
      expect(store.locationText).toBe("");
      expect(store.statusText).toBe("受付中です");
      expect(store.reception.active).toBe(true);
      expect(store.buttonLabel).toBe("現在地を取得");
      expect(store.buttonDisabled).toBe(false);
    });

    it("clears a shown location from the request button and re-checks reception", async () => {
      const fetchMock = mockFetch(jsonResponse(CLOSED));
      const store = signInOwner();
      store.locationText = "緯度 35.123° ／ 経度 139.123°";
      await store.requestDraft();
      expect(store.locationText).toBe("");
      expect(store.code).toBe("not_armed");
      expect(store.statusText).toBe("受付を開いてください");
      expect(store.buttonDisabled).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("can request again after clearing while reception is still open", async () => {
      mockFetch(jsonResponse(OPEN), jsonResponse(DRAFT));
      const store = signInOwner();
      store.reception.active = true;
      store.locationText = "緯度 35.123° ／ 経度 139.123°";
      await store.requestDraft();
      expect(store.locationText).toBe("");
      expect(store.phase).toBe("ready");
      expect(store.buttonDisabled).toBe(false);
    });

    it("does nothing from the request button while reception is closed", async () => {
      const fetchMock = mockFetch();
      const store = signInOwner();
      store.setCode("not_armed");
      await store.requestDraft();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(store.statusText).toBe("受付を開いてください");
      expect(store.draft).toBeNull();
    });

    it("sends nothing when reception closed during draft review", async () => {
      const fetchMock = mockFetch();
      const store = signInOwner();
      store.draft = { ...DRAFT };
      await store.sendDraft();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(store.draft).toBeNull();
      expect(store.code).toBe("not_armed");
      expect(store.statusText).toBe("受付を開いてください");
    });

    it("reports send_unknown without resending on a network failure", async () => {
      const fetchMock = mockFetch(new Error("offline"), jsonResponse(OPEN));
      const store = signInOwner();
      armDraft(store);
      await store.sendDraft();
      expect(store.code).toBe("send_unknown");
      expect(store.detailText).toBe("自動では再送しません。");
      // One start attempt plus the reception re-check; no resend.
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(store.reception.active).toBe(true);
    });

    it.each(["resolve", "reject"])(
      "stop during sending wins over the late %s",
      async (mode) => {
        let settle;
        const pending = new Promise((resolve, reject) => {
          settle = mode === "resolve" ? resolve : reject;
        });
        const fetchMock = vi.fn(() => pending);
        vi.stubGlobal("fetch", fetchMock);
        const store = signInOwner();
        armDraft(store);
        const sending = store.sendDraft();
        store.stopPolling();
        settle(mode === "resolve"
          ? jsonResponse({ code: "waiting", requestId: "x", expiresAt: FUTURE })
          : new Error("offline"));
        await sending;
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(store.code).toBe("");
      },
    );

    it.each(["off", "busy", "approve", "disabled", "not_armed"])(
      "shows the %s code from start and re-checks reception",
      async (code) => {
        const status =
          code === "not_armed"
            ? CLOSED
            : code === "disabled"
              ? { code: "disabled", active: false }
              : OPEN;
        const fetchMock = mockFetch(jsonResponse({ code }), jsonResponse(status));
        const store = signInOwner();
        armDraft(store);
        await store.sendDraft();
        expect(store.code).toBe(code);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(store.reception.active).toBe(status === OPEN);
      },
    );

    it("shows unavailable when start returns no request id", async () => {
      mockFetch(
        jsonResponse({ code: "waiting", expiresAt: FUTURE }),
        jsonResponse(OPEN),
      );
      const store = signInOwner();
      armDraft(store);
      await store.sendDraft();
      expect(store.code).toBe("unavailable");
    });

    it("shows unavailable when start returns a bad expiry", async () => {
      mockFetch(
        jsonResponse({
          code: "waiting",
          requestId: "dummy-request",
          expiresAt: "not-a-date",
        }),
        jsonResponse(OPEN),
      );
      const store = signInOwner();
      armDraft(store);
      await store.sendDraft();
      expect(store.code).toBe("unavailable");
    });

    it("returns to the login gate when start is refused", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = signInOwner();
      armDraft(store);
      await store.sendDraft();
      expect(store.authMode).toBe("none");
    });

    it("shows unavailable when polling fails", async () => {
      mockFetch(
        jsonResponse({
          code: "waiting",
          requestId: "dummy-request",
          expiresAt: FUTURE,
        }),
        new Error("offline"),
        jsonResponse(OPEN),
      );
      const store = signInOwner();
      armDraft(store);
      await store.sendDraft();
      expect(store.code).toBe("unavailable");
    });

    it("shows the expired-link screen when polling is refused", async () => {
      mockFetch(
        jsonResponse({
          code: "waiting",
          requestId: "dummy-request",
          expiresAt: FUTURE,
        }),
        jsonResponse({ status: 401, error: "unauthorized" }),
      );
      const store = signInShare();
      armDraft(store);
      await store.sendDraft();
      expect(store.shareExpired).toBe(true);
    });

    it.each(["expired", "save_failed", "unexpected", "unavailable"])(
      "shows the %s code from polling and re-checks reception",
      async (code) => {
        mockFetch(
          jsonResponse({
            code: "waiting",
            requestId: "dummy-request",
            expiresAt: FUTURE,
          }),
          jsonResponse({ code }),
          jsonResponse(OPEN),
        );
        const store = signInOwner();
        armDraft(store);
        await store.sendDraft();
        expect(store.code).toBe(code);
      },
    );

    it("rejects an implausible received location", async () => {
      mockFetch(
        jsonResponse({
          code: "waiting",
          requestId: "dummy-request",
          expiresAt: FUTURE,
        }),
        jsonResponse({
          code: "received",
          latitude: "0.000",
          longitude: "0.000",
          capturedAt: "2026-12-21T05:00:09.000Z",
        }),
        jsonResponse(OPEN),
      );
      const store = signInOwner();
      armDraft(store);
      await store.sendDraft();
      expect(store.code).toBe("unexpected");
      expect(store.locationText).toBe("");
    });

    it("expires when no reply arrives in time", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-21T05:00:00.000Z"));
      mockFetch(
        jsonResponse({
          code: "waiting",
          requestId: "dummy-request",
          expiresAt: "2026-12-21T05:00:02.000Z",
        }),
        jsonResponse({ code: "waiting" }),
        jsonResponse({ code: "waiting" }),
        jsonResponse(OPEN),
      );
      const store = signInOwner();
      armDraft(store);
      const sending = store.sendDraft();
      await vi.advanceTimersByTimeAsync(10000);
      await sending;
      expect(store.code).toBe("expired");
    });

    it("stops polling when signed out mid-wait", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-21T05:00:00.000Z"));
      let resolveResult;
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            code: "waiting",
            requestId: "dummy-request",
            expiresAt: "2026-12-21T05:02:00.000Z",
          }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveResult = () => resolve(jsonResponse({ code: "waiting" }));
            }),
        )
        .mockResolvedValue(jsonResponse({ revoked: true }));
      vi.stubGlobal("fetch", fetchMock);
      const store = signInOwner();
      armDraft(store);
      const sending = store.sendDraft();
      await vi.advanceTimersByTimeAsync(0);
      const loggingOut = store.logout();
      resolveResult();
      await loggingOut;
      await sending;
      expect(store.authMode).toBe("none");
      // start + one result poll + revoke_session, nothing after.
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("stops polling after the wait when stopped mid-sleep", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-21T05:00:00.000Z"));
      const fetchMock = mockFetch(
        jsonResponse({
          code: "waiting",
          requestId: "dummy-request",
          expiresAt: "2026-12-21T05:02:00.000Z",
        }),
        jsonResponse({ code: "waiting" }),
      );
      const store = signInOwner();
      armDraft(store);
      const sending = store.sendDraft();
      await vi.advanceTimersByTimeAsync(0);
      store.stopPolling();
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      await sending;
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(store.phase).toBe("waiting");
    });

    it("does not expire after polling was stopped during the last wait", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-21T05:00:00.000Z"));
      mockFetch(
        jsonResponse({
          code: "waiting",
          requestId: "dummy-request",
          expiresAt: "2026-12-21T05:00:01.000Z",
        }),
        jsonResponse({ code: "waiting" }),
      );
      const store = signInOwner();
      armDraft(store);
      const sending = store.sendDraft();
      await vi.advanceTimersByTimeAsync(0);
      store.stopPolling();
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      await sending;
      expect(store.phase).toBe("waiting");
    });

    it("ignores a polling failure after polling was stopped", async () => {
      let rejectResult;
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            code: "waiting",
            requestId: "dummy-request",
            expiresAt: FUTURE,
          }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              rejectResult = () => reject(new Error("offline"));
            }),
        );
      vi.stubGlobal("fetch", fetchMock);
      const store = signInOwner();
      armDraft(store);
      const sending = store.sendDraft();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      store.stopPolling();
      rejectResult();
      await sending;
      expect(store.phase).toBe("waiting");
    });
  });
  describe("reception", () => {
    const NOW = "2026-12-21T05:00:00.000Z";
    const IN_15_MIN = "2026-12-21T05:15:00.000Z";
    const IN_2_HOURS = "2026-12-21T07:00:00.000Z";

    function openResponse(expiresAt = IN_15_MIN, remainingSec = 900) {
      return { code: "open", active: true, expiresAt, remainingSec };
    }

    it("starts closed with 15 minutes selected and the request disabled", () => {
      const store = signInOwner();
      expect(store.reception).toEqual({
        active: false,
        expiresAt: "",
        remainingSec: 0,
        durationMinutes: 15,
        code: "",
        message: "",
        busy: false,
        repeat: false,
        repeatCode: "",
      });
      expect(store.receptionRemainingText).toBe("残り 0秒");
      expect(store.buttonDisabled).toBe(true);
    });

    it("refreshes an open reception and derives remaining from the expiry", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      // The server snapshot disagrees on purpose: expiresAt wins.
      const fetchMock = mockFetch(jsonResponse(openResponse(IN_15_MIN, 9999)));
      const store = signInOwner();
      await expect(store.refreshReception()).resolves.toBe("open");
      expect(store.reception.active).toBe(true);
      expect(store.reception.expiresAt).toBe(IN_15_MIN);
      expect(store.reception.remainingSec).toBe(900);
      expect(store.receptionRemainingText).toBe("残り 15分0秒");
      expect(store.reception.code).toBe("open");
      expect(store.reception.message).toBe("");
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_reception_status",
        session_token: "dummy-session",
      });
      // The countdown ticks once a second.
      await vi.advanceTimersByTimeAsync(RECEPTION_TICK_MS);
      expect(store.reception.remainingSec).toBe(899);
      expect(store.receptionRemainingText).toBe("残り 14分59秒");
    });

    it("refreshes a closed reception in share mode", async () => {
      const fetchMock = mockFetch(jsonResponse(CLOSED));
      const store = signInShare();
      store.reception.active = true;
      await expect(store.refreshReception()).resolves.toBe("closed");
      expect(store.reception.active).toBe(false);
      expect(store.reception.remainingSec).toBe(0);
      expect(store.reception.code).toBe("closed");
      expect(store.reception.message).toBe("");
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_reception_status",
        share_token: "dummy-share",
      });
    });

    it("refresh shows disabled as a confirmed stop", async () => {
      mockFetch(jsonResponse({ code: "disabled", active: false }));
      const store = signInOwner();
      store.reception.active = true;
      await expect(store.refreshReception()).resolves.toBe("disabled");
      expect(store.reception.active).toBe(false);
      expect(store.reception.message).toBe("位置取得は無効です");
      expect(store.receptionTimer).toBeNull();
      expect(store.stopUnconfirmed).toBe(false);
    });

    it.each(["unavailable", "invalid_duration", "something-else"])(
      "refresh keeps the stop button on an unconfirmed %s state",
      async (code) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        mockFetch(jsonResponse({ code, active: false }));
        const store = signInOwner();
        store.reception.active = true;
        store.reception.expiresAt = IN_15_MIN;
        store.reception.remainingSec = 900;
        await expect(store.refreshReception()).resolves.toBe(code);
        // Not confirmed closed: reception may still be open and
        // measuring server-side, so neither claim is made.
        expect(store.reception.active).toBe(true);
        expect(store.reception.expiresAt).toBe(IN_15_MIN);
        expect(store.statusText).toBe("状態を確認できませんでした");
        expect(store.reception.message).toContain("定期計測が続いている可能性があります");
        expect(store.stopUnconfirmed).toBe(true);
        expect(store.repeatMeasure).toBe(false);
        expect(store.receptionTimer).not.toBeNull();
      },
    );

    it.each([
      [{}, "unavailable"],
      [null, "unavailable"],
      [{ code: "open", active: false, expiresAt: FUTURE }, "unavailable"],
      [{ code: "open", active: true, expiresAt: PAST }, "unavailable"],
      [{ code: "open", active: true, expiresAt: "not-a-date" }, "unavailable"],
      [{ code: "open", active: true }, "unavailable"],
    ])("refresh treats a malformed open response as unavailable", async (body, code) => {
      mockFetch(jsonResponse(body));
      const store = signInOwner();
      await expect(store.refreshReception()).resolves.toBe(code);
      expect(store.reception.active).toBe(false);
      expect(store.reception.message).toBe("接続を確認してください");
    });

    it("refresh reports unavailable on network and HTTP failures", async () => {
      mockFetch(new Error("offline"));
      const store = signInOwner();
      await expect(store.refreshReception()).resolves.toBe("unavailable");
      expect(store.reception.active).toBe(false);
      mockFetch(jsonResponse({}, false, 500));
      await expect(store.refreshReception()).resolves.toBe("unavailable");
    });

    it("refresh returns to the login gate on an auth failure", async () => {
      mockFetch(jsonResponse({ status: 403, error: "forbidden" }));
      const store = signInOwner();
      store.reception.active = true;
      await expect(store.refreshReception()).resolves.toBe("auth");
      expect(store.authMode).toBe("none");
      expect(store.loginError).toBe("このアカウントでは利用できません。");
      expect(store.reception.active).toBe(false);
      expect(store.receptionTimer).toBeNull();
    });

    it("refresh shows the expired-link screen for a refused share token", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = signInShare();
      await expect(store.refreshReception()).resolves.toBe("auth");
      expect(store.shareExpired).toBe(true);
      expect(store.reception.active).toBe(false);
    });

    it("opens reception for 15 minutes by default without fetching or mailing", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const fetchMock = mockFetch(jsonResponse(openResponse()));
      const store = signInOwner();
      store.setCode("not_armed");
      await store.openReception();
      // Exactly one call: opening alone asks for no draft, sends no
      // mail, and fetches no location.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_reception_open",
        session_token: "dummy-session",
        durationMinutes: 15,
        repeat: false,
      });
      expect(store.reception.active).toBe(true);
      expect(store.reception.remainingSec).toBe(900);
      expect(store.phase).toBe("ready");
      expect(store.statusText).toBe("受付中です");
      expect(store.buttonDisabled).toBe(false);
      expect(store.reception.busy).toBe(false);
    });

    it("opens reception for 2 hours when selected", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const fetchMock = mockFetch(
        jsonResponse(openResponse(IN_2_HOURS, 7200)),
      );
      const store = signInOwner();
      store.reception.durationMinutes = 120;
      await store.openReception();
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).durationMinutes).toBe(
        120,
      );
      expect(store.reception.remainingSec).toBe(7200);
      expect(store.receptionRemainingText).toBe("残り 2時間0分0秒");
    });

    it("opens reception in share mode with the share token", async () => {
      const fetchMock = mockFetch(jsonResponse(OPEN));
      const store = signInShare();
      await store.openReception();
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_reception_open",
        share_token: "dummy-share",
        durationMinutes: 15,
        repeat: false,
      });
      expect(store.reception.active).toBe(true);
    });

    it.each([
      ["invalid_duration", "受付時間の選択を確認してください"],
      ["unavailable", "接続を確認してください"],
      ["disabled", "位置取得は無効です"],
      ["closed", "受付を開いてください"],
    ])("shows why opening failed on %s", async (code, statusText) => {
      mockFetch(jsonResponse({ code, active: false, remainingSec: 0 }));
      const store = signInOwner();
      await store.openReception();
      expect(store.reception.active).toBe(false);
      expect(store.statusText).toBe(statusText);
      expect(store.buttonDisabled).toBe(true);
      expect(store.reception.busy).toBe(false);
    });

    it("shows unavailable when opening fails on the network", async () => {
      mockFetch(new Error("offline"));
      const store = signInOwner();
      await store.openReception();
      expect(store.code).toBe("unavailable");
      expect(store.reception.message).toBe("接続を確認してください");
    });

    it("returns to the login gate when opening is refused", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = signInOwner();
      await store.openReception();
      expect(store.authMode).toBe("none");
      expect(store.reception.active).toBe(false);
      expect(store.reception.busy).toBe(false);
    });

    it("ignores a second open while one is in flight", async () => {
      const fetchMock = mockFetch();
      const store = signInOwner();
      store.reception.busy = true;
      await store.openReception();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("keeps a shown location when opening fails", async () => {
      mockFetch(jsonResponse({ code: "disabled", active: false }));
      const store = signInOwner();
      store.phase = "received";
      store.statusText = "概略位置をシートに記録しました";
      store.locationText = "緯度 35.123° ／ 経度 139.123°";
      await store.openReception();
      expect(store.statusText).toBe("概略位置をシートに記録しました");
      expect(store.locationText).not.toBe("");
      expect(store.reception.message).toBe("位置取得は無効です");
      expect(store.buttonDisabled).toBe(false);
    });

    it("closes reception at once and stops the countdown", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const fetchMock = mockFetch(jsonResponse(CLOSED));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = IN_15_MIN;
      store.reception.remainingSec = 900;
      store.phase = "ready";
      store.startReceptionTimer();
      await store.closeReception();
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_reception_close",
        session_token: "dummy-session",
      });
      expect(store.reception.active).toBe(false);
      expect(store.reception.remainingSec).toBe(0);
      expect(store.receptionTimer).toBeNull();
      expect(store.code).toBe("not_armed");
      expect(store.statusText).toBe("受付を開いてください");
      expect(store.buttonDisabled).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(store.reception.remainingSec).toBe(0);
    });

    it("keeps a shown location when reception is stopped", async () => {
      mockFetch(jsonResponse(CLOSED));
      const store = signInOwner();
      store.reception.active = true;
      store.phase = "received";
      store.statusText = "概略位置をシートに記録しました";
      store.locationText = "緯度 35.123° ／ 経度 139.123°";
      await store.closeReception();
      expect(store.reception.active).toBe(false);
      expect(store.statusText).toBe("概略位置をシートに記録しました");
      expect(store.buttonLabel).toBe("表示を消す");
      expect(store.buttonDisabled).toBe(false);
    });

    it.each(["server", "network"])(
      "keeps reception open when the stop is unconfirmed (%s)",
      async (kind) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        mockFetch(
          kind === "server"
            ? jsonResponse({ code: "unavailable", active: true })
            : new Error("offline"),
        );
        const store = signInOwner();
        store.reception.active = true;
        store.reception.expiresAt = IN_15_MIN;
        store.reception.remainingSec = 900;
        store.startReceptionTimer();
        await store.closeReception();
        expect(store.reception.active).toBe(true);
        expect(store.reception.code).toBe("unavailable");
        expect(store.reception.message).toBe(
          "停止できませんでした。定期計測が続いている可能性があります。もう一度停止してください。",
        );
        expect(store.reception.busy).toBe(false);
        await vi.advanceTimersByTimeAsync(RECEPTION_TICK_MS);
        expect(store.reception.remainingSec).toBe(899);
      },
    );

    it("shows disabled when closing reports the feature disabled", async () => {
      mockFetch(jsonResponse({ code: "disabled", active: false }));
      const store = signInOwner();
      store.reception.active = true;
      await store.closeReception();
      expect(store.reception.active).toBe(false);
      expect(store.code).toBe("disabled");
      expect(store.statusText).toBe("位置取得は無効です");
    });

    it("stays open when closing still reports open", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(jsonResponse(openResponse()));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = IN_15_MIN;
      await store.closeReception();
      expect(store.reception.active).toBe(true);
      expect(store.reception.remainingSec).toBe(900);
      expect(store.statusText).toBe("停止できませんでした");
      expect(store.reception.message).toContain("定期計測が続いている可能性があります");
    });

    it("returns to the login gate when closing is refused", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = signInOwner();
      store.reception.active = true;
      await store.closeReception();
      expect(store.authMode).toBe("none");
      expect(store.reception.active).toBe(false);
      expect(store.reception.busy).toBe(false);
      // The unconfirmed stop survives auth expiry as a warning.
      expect(store.stopUnconfirmed).toBe(true);
    });

    it.each(["send_unknown", "repeat_not_started", "unavailable", ""])(
      "does not show measuring when GAS did not confirm the first send (%s)",
      async (repeatCode) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        mockFetch(jsonResponse({ ...openResponse(), repeat: true, repeatCode }));
        const store = signInOwner();
        await store.requestLocationWithReception(15);
        expect(store.statusText).toBe("計測を開始できませんでした");
        expect(store.reception.active).toBe(true);
        expect(store.reception.repeat).toBe(true);
        expect(store.repeatMeasure).toBe(false);
        expect(store.reception.message).toContain("初回送信が確認できませんでした");
      },
    );

    it("shows a GAS-confirmed halt instead of measuring on the first send", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(jsonResponse({
        ...openResponse(), repeat: true, repeatCode: "repeat_halted",
      }));
      const store = signInOwner();
      await store.requestLocationWithReception(15);
      expect(store.statusText).toBe("定期計測は中断しています");
      expect(store.detailText).toContain("自動送信は止まっています");
      expect(store.code).toBe("repeat_halted");
      expect(store.reception.active).toBe(true);
      expect(store.repeatMeasure).toBe(false);
      expect(store.reception.message).toContain("自動送信は止まっています");
    });

    it("shows measuring only on a GAS-confirmed start", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(jsonResponse({ ...openResponse(), repeat: true, repeatCode: "waiting_interval" }));
      const store = signInOwner();
      await store.requestLocationWithReception(15);
      expect(store.statusText).toBe("3分ごとに計測中です");
      expect(store.reception.active).toBe(true);
    });

    it("ignores closing while closed or busy", async () => {
      const fetchMock = mockFetch();
      const store = signInOwner();
      await store.closeReception();
      store.reception.active = true;
      store.reception.busy = true;
      await store.closeReception();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("returns to the closed state when the countdown reaches the expiry", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(
        jsonResponse(openResponse("2026-12-21T05:00:03.000Z", 3)),
      );
      const store = signInOwner();
      await store.openReception();
      expect(store.reception.remainingSec).toBe(3);
      await vi.advanceTimersByTimeAsync(2000);
      expect(store.reception.active).toBe(true);
      expect(store.reception.remainingSec).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.reception.active).toBe(false);
      expect(store.reception.expiresAt).toBe("");
      expect(store.reception.remainingSec).toBe(0);
      expect(store.reception.code).toBe("closed");
      expect(store.receptionTimer).toBeNull();
      expect(store.code).toBe("not_armed");
      expect(store.statusText).toBe("受付を開いてください");
      expect(store.buttonDisabled).toBe(true);
    });

    it("keeps the waiting status when reception expires mid-request", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = "2026-12-21T05:00:01.000Z";
      store.reception.remainingSec = 1;
      store.phase = "waiting";
      store.statusText = "iPhoneからの返信を待っています";
      store.startReceptionTimer();
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.reception.active).toBe(false);
      expect(store.phase).toBe("waiting");
      expect(store.statusText).toBe("iPhoneからの返信を待っています");
    });

    it("keeps a shown location when reception expires", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = "2026-12-21T05:00:01.000Z";
      store.phase = "received";
      store.statusText = "概略位置をシートに記録しました";
      store.locationText = "緯度 35.123° ／ 経度 139.123°";
      store.startReceptionTimer();
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.reception.active).toBe(false);
      expect(store.statusText).toBe("概略位置をシートに記録しました");
      expect(store.buttonDisabled).toBe(false);
    });

    it("tick does nothing while reception is closed", () => {
      const store = signInOwner();
      store.tickReception();
      expect(store.reception.active).toBe(false);
      expect(store.reception.remainingSec).toBe(0);
    });

    it("stops the countdown and resets reception on logout", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(jsonResponse({ revoked: true }));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = IN_15_MIN;
      store.reception.remainingSec = 900;
      store.reception.durationMinutes = 120;
      store.startReceptionTimer();
      await store.logout();
      expect(store.reception.active).toBe(false);
      expect(store.reception.durationMinutes).toBe(15);
      expect(store.receptionTimer).toBeNull();
      await vi.advanceTimersByTimeAsync(5000);
      expect(store.reception.remainingSec).toBe(0);
    });

    it("keeps a shown location when reception opens", async () => {
      mockFetch(jsonResponse(OPEN));
      const store = signInOwner();
      store.phase = "received";
      store.statusText = "概略位置をシートに記録しました";
      store.locationText = "緯度 35.123° ／ 経度 139.123°";
      await store.openReception();
      expect(store.reception.active).toBe(true);
      expect(store.statusText).toBe("概略位置をシートに記録しました");
      expect(store.buttonLabel).toBe("表示を消す");
    });

    it.each(["waiting", "sending"])(
      "keeps the %s status when reception opens",
      async (phase) => {
        mockFetch(jsonResponse(OPEN));
        const store = signInOwner();
        store.phase = phase;
        store.statusText = "処理中です";
        await store.openReception();
        expect(store.reception.active).toBe(true);
        expect(store.phase).toBe(phase);
        expect(store.statusText).toBe("処理中です");
      },
    );

    it("keeps the sending status when reception is stopped", async () => {
      mockFetch(jsonResponse(CLOSED));
      const store = signInOwner();
      store.reception.active = true;
      store.phase = "sending";
      store.statusText = "送信中です";
      await store.closeReception();
      expect(store.reception.active).toBe(false);
      expect(store.phase).toBe("sending");
      expect(store.statusText).toBe("送信中です");
    });

    it("treats an empty close response as unavailable and keeps the stop button", async () => {
      mockFetch(jsonResponse(null));
      const store = signInOwner();
      store.reception.active = true;
      await store.closeReception();
      expect(store.reception.active).toBe(true);
      expect(store.reception.code).toBe("unavailable");
      expect(store.reception.message).toContain("定期計測が続いている可能性があります");
      expect(store.statusText).toBe("停止できませんでした");
    });

    it("clears the measuring display on a GAS-confirmed stop", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(jsonResponse(CLOSED));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = IN_15_MIN;
      store.reception.remainingSec = 900;
      store.reception.repeat = true;
      store.reception.repeatCode = "measuring";
      store.repeatMeasure = true;
      store.phase = "waiting";
      store.statusText = "3分ごとに計測中です";
      store.startReceptionTimer();
      await store.closeReception();
      expect(store.reception.active).toBe(false);
      expect(store.reception.repeat).toBe(false);
      expect(store.reception.repeatCode).toBe("");
      expect(store.repeatMeasure).toBe(false);
      expect(store.stopUnconfirmed).toBe(false);
      expect(store.phase).toBe("state");
      expect(store.code).toBe("not_armed");
      expect(store.statusText).toBe("受付を開いてください");
      expect(store.receptionTimer).toBeNull();
    });

    it("clears the measuring display when reception expires", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = "2026-12-21T05:00:01.000Z";
      store.reception.remainingSec = 1;
      store.reception.repeat = true;
      store.reception.repeatCode = "measuring";
      store.repeatMeasure = true;
      store.phase = "waiting";
      store.statusText = "3分ごとに計測中です";
      store.startReceptionTimer();
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.reception.active).toBe(false);
      expect(store.repeatMeasure).toBe(false);
      expect(store.statusText).toBe("受付を開いてください");
    });

    it.each([
      ["measuring", "3分ごとに計測中です", true],
      ["waiting", "3分ごとに計測中です", true],
      ["repeat_halted", "定期計測は中断しています", false],
      ["repeat_not_started", "計測を開始できませんでした", false],
    ])(
      "prepare reflects the GAS-confirmed %s state without a draft",
      async (repeatCode, statusText, repeatMeasure) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        const fetchMock = mockFetch(jsonResponse({
          ...openResponse(), repeat: true, repeatCode,
        }));
        const store = signInOwner();
        await store.prepare(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(store.statusText).toBe(statusText);
        expect(store.reception.active).toBe(true);
        expect(store.reception.repeat).toBe(true);
        expect(store.reception.repeatCode).toBe(repeatCode);
        expect(store.repeatMeasure).toBe(repeatMeasure);
        expect(store.requestPreview).toBeNull();
        if (repeatCode === "repeat_halted") {
          expect(store.reception.message).toContain("自動送信は止まっています");
        }
        if (repeatCode === "repeat_not_started") {
          expect(store.reception.message).toContain("初回送信が確認できませんでした");
        }
      },
    );

    it("polls GAS while measuring and reflects a halt, then a stop", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const fetchMock = mockFetch(
        jsonResponse({ ...openResponse(), repeat: true, repeatCode: "waiting" }),
        jsonResponse({ ...openResponse(), repeat: true, repeatCode: "repeat_halted" }),
        jsonResponse(CLOSED),
      );
      const store = signInOwner();
      await store.requestLocationWithReception(15);
      expect(store.statusText).toBe("3分ごとに計測中です");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(store.statusText).toBe("定期計測は中断しています");
      expect(store.reception.message).toContain("自動送信は止まっています");
      expect(store.reception.active).toBe(true);
      expect(store.repeatMeasure).toBe(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(store.statusText).toBe("受付を開いてください");
      expect(store.reception.active).toBe(false);
      expect(store.stopUnconfirmed).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("keeps automatic sending stopped on an unknown poll, then reflects measuring", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(
        jsonResponse({ ...openResponse(), repeat: true, repeatCode: "waiting" }),
        new Error("offline"),
        jsonResponse({ ...openResponse(), repeat: true, repeatCode: "measuring" }),
      );
      const store = signInOwner();
      await store.requestLocationWithReception(15);
      await vi.advanceTimersByTimeAsync(30_000);
      // Unknown is neither measuring nor stopped on screen.
      expect(store.statusText).toBe("状態を確認できませんでした");
      expect(store.reception.active).toBe(true);
      expect(store.stopUnconfirmed).toBe(true);
      expect(store.repeatMeasure).toBe(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(store.statusText).toBe("3分ごとに計測中です");
      expect(store.stopUnconfirmed).toBe(false);
      expect(store.repeatMeasure).toBe(true);
    });

    it.each([
      ["network", new Error("offline"), "unavailable"],
      ["busy", jsonResponse({ code: "busy", active: true }), "busy"],
    ])(
      "does not claim or retry a start on an unknown %s response",
      async (_kind, result, code) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        const fetchMock = mockFetch(result);
        const store = signInOwner();
        await store.requestLocationWithReception(15);
        expect(store.statusText).toBe("計測の開始を確認できませんでした");
        expect(store.code).toBe(code);
        expect(store.stopUnconfirmed).toBe(true);
        expect(store.repeatMeasure).toBe(false);
        expect(store.reception.active).toBe(false);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      },
    );

    it("can stop after an unconfirmed start even while inactive", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const fetchMock = mockFetch(
        new Error("offline"),
        jsonResponse(CLOSED),
      );
      const store = signInOwner();
      await store.requestLocationWithReception(15);
      expect(store.reception.active).toBe(false);
      expect(store.stopUnconfirmed).toBe(true);
      await store.closeReception();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetchMock.mock.calls[1][1].body).action)
        .toBe("presence_reception_close");
      expect(store.stopUnconfirmed).toBe(false);
      expect(store.statusText).toBe("受付を開いてください");
    });

    it("starts repeat measuring from a share session like the owner", async () => {
      const fetchMock = mockFetch(
        jsonResponse({ ...openResponse(), repeat: true, repeatCode: "waiting" }),
      );
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const store = signInShare();
      await store.requestLocationWithReception(15);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).repeat).toBe(true);
      expect(store.reception.active).toBe(true);
      expect(store.repeatMeasure).toBe(true);
    });

    it("does not show measuring when reception opens without repeat", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(jsonResponse({
        ...openResponse(), repeat: false, repeatCode: "off",
      }));
      const store = signInOwner();
      await store.requestLocationWithReception(15);
      expect(store.statusText).toBe("計測を開始できませんでした");
      expect(store.reception.active).toBe(true);
      expect(store.repeatMeasure).toBe(false);
      expect(store.reception.message).toContain("初回送信が確認できませんでした");
    });

    it("clears measuring when GAS reports reception-only again", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(jsonResponse({
        ...openResponse(), repeat: false, repeatCode: "off",
      }));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.repeat = true;
      store.repeatMeasure = true;
      store.phase = "waiting";
      store.statusText = "3分ごとに計測中です";
      await store.refreshReception();
      expect(store.statusText).toBe("受付中です");
      expect(store.phase).toBe("ready");
      expect(store.repeatMeasure).toBe(false);
    });

    it.each([
      ["measuring", true, ""],
      ["repeat_halted", false, "自動送信は止まっています"],
      ["off", false, ""],
    ])(
      "keeps a shown location while reflecting %s in the message",
      async (repeatCode, repeatMeasure, message) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        mockFetch(jsonResponse({
          ...openResponse(),
          repeat: repeatCode !== "off",
          repeatCode,
        }));
        const store = signInOwner();
        store.reception.active = true;
        store.repeatMeasure = true;
        store.phase = "received";
        store.statusText = "概略位置をシートに記録しました";
        store.locationText = "緯度 35.123° ／ 経度 139.123°";
        await store.refreshReception();
        expect(store.statusText).toBe("概略位置をシートに記録しました");
        expect(store.repeatMeasure).toBe(repeatMeasure);
        expect(store.reception.message).toContain(message);
      },
    );

    it.each([
      ["measuring", true, ""],
      ["repeat_halted", false, "自動送信は止まっています"],
    ])(
      "keeps a manual wait while reflecting %s",
      async (repeatCode, repeatMeasure, message) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        mockFetch(jsonResponse({
          ...openResponse(), repeat: true, repeatCode,
        }));
        const store = signInOwner();
        store.reception.active = true;
        store.phase = "waiting";
        store.statusText = "iPhoneからの返信を待っています";
        await store.refreshReception();
        expect(store.statusText).toBe("iPhoneからの返信を待っています");
        expect(store.repeatMeasure).toBe(repeatMeasure);
        expect(store.reception.message).toContain(message);
      },
    );

    it("shows disabled instead of measuring on a confirmed disable", async () => {
      mockFetch(jsonResponse({ code: "disabled", active: false }));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.repeat = true;
      store.repeatMeasure = true;
      store.phase = "waiting";
      store.statusText = "3分ごとに計測中です";
      await store.refreshReception();
      expect(store.statusText).toBe("位置取得は無効です");
      expect(store.code).toBe("disabled");
      expect(store.reception.active).toBe(false);
      expect(store.repeatMeasure).toBe(false);
    });

    it("keeps a shown location on a confirmed disable while measuring", async () => {
      mockFetch(jsonResponse({ code: "disabled", active: false }));
      const store = signInOwner();
      store.reception.active = true;
      store.repeatMeasure = true;
      store.phase = "received";
      store.statusText = "概略位置をシートに記録しました";
      store.locationText = "緯度 35.123° ／ 経度 139.123°";
      await store.refreshReception();
      expect(store.statusText).toBe("概略位置をシートに記録しました");
      expect(store.reception.active).toBe(false);
      expect(store.repeatMeasure).toBe(false);
      expect(store.reception.message).toBe("位置取得は無効です");
    });

    it.each(["resolve", "reject"])(
      "a late status %s after a confirmed stop does not resurrect measuring",
      async (mode) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        let settle;
        const pending = new Promise((resolve, reject) => {
          settle = mode === "resolve" ? resolve : reject;
        });
        const fetchMock = vi.fn()
          .mockImplementationOnce(() => pending)
          .mockResolvedValueOnce(jsonResponse(CLOSED));
        vi.stubGlobal("fetch", fetchMock);
        const store = signInOwner();
        store.reception.active = true;
        store.reception.expiresAt = IN_15_MIN;
        store.reception.repeat = true;
        store.repeatMeasure = true;
        store.phase = "waiting";
        store.statusText = "3分ごとに計測中です";
        const refreshing = store.refreshReception();
        await store.closeReception();
        expect(store.statusText).toBe("受付を開いてください");
        settle(mode === "resolve"
          ? jsonResponse({ ...openResponse(), repeat: true, repeatCode: "measuring" })
          : new Error("offline"));
        await expect(refreshing).resolves.toBe("stale");
        expect(store.reception.active).toBe(false);
        expect(store.statusText).toBe("受付を開いてください");
        expect(store.repeatMeasure).toBe(false);
      },
    );

    it("prepare does not resurrect measuring after a stop during its status check", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      let resolveStatus;
      const fetchMock = vi.fn()
        .mockImplementationOnce(() => new Promise((resolve) => {
          resolveStatus = resolve;
        }))
        .mockResolvedValueOnce(jsonResponse(CLOSED));
      vi.stubGlobal("fetch", fetchMock);
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = IN_15_MIN;
      store.reception.repeat = true;
      store.repeatMeasure = true;
      store.phase = "waiting";
      store.statusText = "3分ごとに計測中です";
      const preparing = store.prepare(false);
      await store.closeReception();
      resolveStatus(jsonResponse({
        ...openResponse(), repeat: true, repeatCode: "measuring",
      }));
      await preparing;
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(store.reception.active).toBe(false);
      expect(store.statusText).toBe("受付を開いてください");
    });

    it.each(["resolve", "reject"])(
      "a late draft %s after a stop does not reopen the display",
      async (mode) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        let settleDraft;
        const fetchMock = vi.fn()
          .mockResolvedValueOnce(jsonResponse(openResponse()))
          .mockImplementationOnce(() => new Promise((resolve, reject) => {
            settleDraft = mode === "resolve" ? resolve : reject;
          }))
          .mockResolvedValueOnce(jsonResponse(CLOSED));
        vi.stubGlobal("fetch", fetchMock);
        const store = signInOwner();
        store.reception.active = true;
        store.reception.expiresAt = IN_15_MIN;
        const preparing = store.prepare(false);
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        await store.closeReception();
        settleDraft(mode === "resolve"
          ? jsonResponse(DRAFT)
          : new Error("offline"));
        await preparing;
        expect(store.reception.active).toBe(false);
        expect(store.statusText).toBe("受付を開いてください");
        expect(store.requestPreview).toBeNull();
        expect(store.draft).toBeNull();
      },
    );

    it("poll skips guards and reception-only state", async () => {
      const fetchMock = mockFetch();
      const store = signInOwner();
      store.reception.active = true;
      store.reception.repeat = true;
      store.receptionRefreshing = true;
      await store.pollReceptionStatus();
      store.receptionRefreshing = false;
      store.preparing = true;
      await store.pollReceptionStatus();
      store.preparing = false;
      store.reception.busy = true;
      await store.pollReceptionStatus();
      store.reception.busy = false;
      store.authMode = "none";
      await store.pollReceptionStatus();
      store.authMode = "owner";
      store.phase = "waiting";
      await store.pollReceptionStatus();
      store.phase = "ready";
      store.reception.repeat = false;
      await store.pollReceptionStatus();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("never sends manually on top of a repeat reception", async () => {
      const fetchMock = mockFetch();
      const store = signInOwner();
      store.reception.active = true;
      store.reception.repeat = true;
      store.reception.repeatCode = "repeat_halted";
      store.phase = "state";
      store.code = "repeat_halted";
      store.requestPreview = { ...DRAFT };
      await store.requestLocationOnce();
      await store.sendDraft({ ...DRAFT });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(store.requestPreview).toEqual(DRAFT);
    });

    it("clears measuring and warns when auth is lost while measuring", async () => {
      mockFetch(jsonResponse({ status: 401, error: "unauthorized" }));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.repeat = true;
      store.repeatMeasure = true;
      store.phase = "waiting";
      store.statusText = "3分ごとに計測中です";
      await store.refreshReception();
      expect(store.authMode).toBe("none");
      expect(store.statusText).toBe("停止が確認できていません");
      expect(store.stopUnconfirmed).toBe(true);
      expect(store.repeatMeasure).toBe(false);
    });

    it("warns that signing out does not stop an open reception", async () => {
      mockFetch(jsonResponse({ revoked: true }));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.repeat = true;
      store.reception.repeatCode = "repeat_halted";
      await store.logout();
      expect(store.authMode).toBe("none");
      expect(store.stopUnconfirmed).toBe(true);
      expect(store.reception.active).toBe(false);
    });

    it("prepare keeps the unconfirmed warning and stop button on an unknown state", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const fetchMock = mockFetch(new Error("offline"));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = IN_15_MIN;
      store.reception.repeat = true;
      store.repeatMeasure = true;
      store.phase = "waiting";
      store.statusText = "3分ごとに計測中です";
      await store.prepare(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(store.statusText).toBe("状態を確認できませんでした");
      expect(store.reception.active).toBe(true);
      expect(store.stopUnconfirmed).toBe(true);
      expect(store.repeatMeasure).toBe(false);
      expect(store.requestPreview).toBeNull();
    });

    it("open keeps the unconfirmed warning while reception was already open", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(jsonResponse({ code: "unavailable", active: false }));
      const store = signInOwner();
      store.reception.active = true;
      store.reception.expiresAt = IN_15_MIN;
      store.reception.remainingSec = 900;
      store.startReceptionTimer();
      await store.openReception();
      expect(store.reception.active).toBe(true);
      expect(store.statusText).toBe("状態を確認できませんでした");
      expect(store.stopUnconfirmed).toBe(true);
    });

    it.each([
      ["location", { locationText: "緯度 35.123° ／ 経度 139.123°", phase: "received", statusText: "概略位置をシートに記録しました" }],
      ["manual wait", { phase: "waiting", statusText: "iPhoneからの返信を待っています" }],
    ])(
      "keeps the %s display on an unknown state while warning",
      async (_kind, display) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(NOW));
        mockFetch(new Error("offline"));
        const store = signInOwner();
        Object.assign(store, display);
        store.reception.active = true;
        store.reception.expiresAt = IN_15_MIN;
        store.reception.repeat = true;
        await store.refreshReception();
        expect(store.statusText).toBe(display.statusText);
        expect(store.reception.active).toBe(true);
        expect(store.stopUnconfirmed).toBe(true);
        expect(store.reception.message).toContain("定期計測が続いている可能性があります");
      },
    );

    it("does not warn about an unknown start on a confirmed disable", async () => {
      mockFetch(jsonResponse({ code: "disabled", active: false }));
      const store = signInOwner();
      await store.requestLocationWithReception(15);
      expect(store.statusText).toBe("位置取得は無効です");
      expect(store.stopUnconfirmed).toBe(false);
      expect(store.repeatMeasure).toBe(false);
    });

    it("does not show measuring when an open response omits repeat state", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      mockFetch(jsonResponse(openResponse()));
      const store = signInOwner();
      await store.requestLocationWithReception(15);
      expect(store.statusText).toBe("計測を開始できませんでした");
      expect(store.code).toBe("unavailable");
      expect(store.reception.active).toBe(true);
      expect(store.repeatMeasure).toBe(false);
    });

    it("gates the request button on reception in every phase", () => {
      const store = signInOwner();
      store.phase = "ready";
      expect(store.buttonDisabled).toBe(true);
      store.reception.active = true;
      expect(store.buttonDisabled).toBe(false);
      store.phase = "checking";
      expect(store.buttonDisabled).toBe(true);
      store.phase = "waiting";
      expect(store.buttonDisabled).toBe(true);
      store.phase = "state";
      store.code = "off";
      expect(store.buttonDisabled).toBe(false);
      store.code = "unavailable";
      expect(store.buttonDisabled).toBe(true);
      store.locationText = "緯度 35.123° ／ 経度 139.123°";
      store.reception.active = false;
      expect(store.buttonDisabled).toBe(false);
    });
  });

  describe("busy disables", () => {
    it("disables the request button while the draft is being fetched", async () => {
      const store = signInOwner();
      store.reception.active = true;
      let resolveFetch;
      const fetchMock = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const pending = store.requestDraft();
      // Right after the tap, before GAS answers, everything is off.
      expect(store.preparing).toBe(true);
      expect(store.gasBusy).toBe(true);
      expect(store.buttonDisabled).toBe(true);
      // A second tap does not start another fetch.
      await store.requestDraft();
      await store.prepare(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      resolveFetch(jsonResponse({ ok: true, ...OPEN }));
      // refreshReception settles, then the draft fetch starts.
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(store.preparing).toBe(true);
      resolveFetch(jsonResponse({ ok: true, ...DRAFT }));
      await pending;
      expect(store.preparing).toBe(false);
      expect(store.gasBusy).toBe(false);
      expect(store.draft).toEqual(DRAFT);
    });

    it("blocks open while preparing, but close always works", async () => {
      const store = signInOwner();
      store.reception = { ...store.reception, active: true, expiresAt: FUTURE };
      const fetchMock = mockFetch(
        jsonResponse({ code: "closed", active: false, remainingSec: 0 }),
      );
      store.preparing = true;
      store.phase = "waiting";
      await store.openReception();
      expect(fetchMock).not.toHaveBeenCalled();
      await store.closeReception();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(store.reception.active).toBe(false);
    });

    it("blocks a second send or cancel while sending or waiting", async () => {
      const store = signInOwner();
      const fetchMock = mockFetch();
      store.draft = { ...DRAFT };
      store.phase = "sending";
      await store.sendDraft();
      await store.requestDraft();
      store.cancelDraft();
      expect(store.draft).not.toBeNull();
      store.phase = "waiting";
      await store.sendDraft();
      await store.requestDraft();
      store.cancelDraft();
      expect(store.draft).not.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("exchanges a Google credential only once at a time", async () => {
      const store = usePresenceStore();
      let resolveFetch;
      const fetchMock = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const pending = store.exchangeSession("dummy-credential");
      expect(store.exchanging).toBe(true);
      expect(store.gasBusy).toBe(true);
      await expect(store.exchangeSession("dummy-credential")).resolves.toBe(
        false,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      resolveFetch(
        jsonResponse({
          ok: true,
          session_token: "dummy-session",
          expiresAt: FUTURE,
        }),
      );
      await expect(pending).resolves.toBe(true);
      expect(store.exchanging).toBe(false);
    });

    it("reports gasBusy for reception and waiting states", () => {
      const store = signInOwner();
      expect(store.gasBusy).toBe(false);
      store.reception.busy = true;
      expect(store.gasBusy).toBe(true);
      expect(store.buttonDisabled).toBe(true);
      store.reception.busy = false;
      store.phase = "waiting";
      expect(store.gasBusy).toBe(true);
      store.phase = "sending";
      expect(store.gasBusy).toBe(true);
    });
  });

});
