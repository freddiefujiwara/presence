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
  });

  describe("issueShare / revokeShare", () => {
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
    it("reports ready without keeping the draft", async () => {
      const fetchMock = mockFetch(jsonResponse(DRAFT));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.phase).toBe("ready");
      expect(store.statusText).toBe("1回だけ依頼できます");
      expect(store.buttonDisabled).toBe(false);
      expect(store.draft).toBeNull();
      const [, init] = fetchMock.mock.calls[0];
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual({
        action: "presence_owner_draft",
        session_token: "dummy-session",
      });
    });

    it("keeps the draft for the review dialog when asked", async () => {
      mockFetch(jsonResponse(DRAFT));
      const store = signInShare();
      await store.requestDraft();
      expect(store.draft).toEqual(DRAFT);
      store.cancelDraft();
      expect(store.draft).toBeNull();
    });

    it("sends the share token in share mode", async () => {
      const fetchMock = mockFetch(jsonResponse(DRAFT));
      const store = signInShare();
      await store.prepare(false);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_owner_draft",
        share_token: "dummy-share",
      });
    });

    it.each([
      ["disabled", "位置取得は無効です", true],
      ["not_armed", "1回分の許可を待っています", false],
      ["off", "iPhoneの共有モードがオフです", false],
      ["busy", "別の依頼が処理中です", false],
      ["unavailable", "接続を確認してください", true],
    ])("shows the %s state", async (code, statusText, disabled) => {
      mockFetch(jsonResponse({ code }));
      const store = signInOwner();
      await store.prepare(false);
      expect(store.statusText).toBe(statusText);
      expect(store.buttonDisabled).toBe(disabled);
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

    it("sends an empty token when storage was cleared mid-session", async () => {
      const fetchMock = mockFetch(jsonResponse({ code: "not_armed" }));
      const store = signInOwner();
      localStorage.clear();
      await store.prepare(false);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_owner_draft",
        session_token: "",
      });
    });

    it("sends an empty share token when storage was cleared", async () => {
      const fetchMock = mockFetch(jsonResponse({ code: "not_armed" }));
      const store = signInShare();
      sessionStorage.clear();
      await store.prepare(false);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        action: "presence_owner_draft",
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

  describe("sendDraft", () => {
    function armDraft(store) {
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
      // 90 seconds later the location disappears on its own.
      await vi.advanceTimersByTimeAsync(LOCATION_TTL_MS);
      expect(store.locationText).toBe("");
      expect(store.statusText).toBe("1回分の許可を待っています");
      expect(store.buttonLabel).toBe("取得を依頼");
    });

    it("clears a shown location from the request button", async () => {
      const store = signInOwner();
      store.locationText = "緯度 35.123° ／ 経度 139.123°";
      await store.requestDraft();
      expect(store.locationText).toBe("");
      expect(store.code).toBe("not_armed");
    });

    it("reports send_unknown without resending on a network failure", async () => {
      const fetchMock = mockFetch(new Error("offline"));
      const store = signInOwner();
      armDraft(store);
      await store.sendDraft();
      expect(store.code).toBe("send_unknown");
      expect(store.detailText).toBe("自動では再送しません。");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each(["off", "busy", "approve", "disabled", "not_armed"])(
      "shows the %s code from start",
      async (code) => {
        mockFetch(jsonResponse({ code }));
        const store = signInOwner();
        armDraft(store);
        await store.sendDraft();
        expect(store.code).toBe(code);
      },
    );

    it("shows unavailable when start returns no request id", async () => {
      mockFetch(
        jsonResponse({ code: "waiting", expiresAt: FUTURE }),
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
      "shows the %s code from polling",
      async (code) => {
        mockFetch(
          jsonResponse({
            code: "waiting",
            requestId: "dummy-request",
            expiresAt: FUTURE,
          }),
          jsonResponse({ code }),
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
});
