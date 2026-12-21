import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import App from "../src/App.vue";
import {
  SESSION_EXPIRES_STORAGE_KEY,
  SESSION_TOKEN_STORAGE_KEY,
  SHARE_TOKEN_STORAGE_KEY,
  usePresenceStore,
} from "../src/stores/presence";

const FUTURE = "2999-01-01T00:00:00.000Z";

function mockDraftFetch() {
  // Reception is closed: prepare stops at the status check and never
  // asks for a draft.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: "closed", active: false, remainingSec: 0 }),
    })),
  );
}

describe("App", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.stubEnv("BASE_URL", "/presence/");
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/presence/");
    delete window.google;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("shows the header and the login gate when signed out", async () => {
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.get("h1").text()).toBe("Presence");
    expect(wrapper.text()).toContain("Googleログインが必要です");
    expect(wrapper.text()).toContain("VITE_GOOGLE_CLIENT_ID が未設定です。");
    expect(wrapper.find('[title="サインアウト"]').exists()).toBe(false);
    expect(wrapper.find("header nav").exists()).toBe(false);
  });

  it("toggles the theme from the header", async () => {
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('[title="テーマ切り替え"]').trigger("click");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    document.documentElement.removeAttribute("data-theme");
  });

  it("shows both cards and sign-out for the owner", async () => {
    mockDraftFetch();
    localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, "dummy-session");
    localStorage.setItem(SESSION_EXPIRES_STORAGE_KEY, FUTURE);
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain("受付を開いてください");
    expect(wrapper.text()).toContain(
      "受付が閉じているため、取得を依頼できません。先に受付を開いてください。",
    );
    expect(wrapper.text()).toContain("受付を開く");
    expect(wrapper.text()).toContain("マジックリンク");
    const nav = wrapper.get("header nav");
    expect(nav.get('[aria-current="page"]').text()).toBe("受付");
    expect(nav.get('[aria-current="page"]').attributes("href")).toBe("/presence/");
    expect(nav.get('a[href="/presence/list"]').text()).toBe("イベント履歴");
    expect(wrapper.find('main a[href="/presence/list"]').exists()).toBe(false);
    expect(wrapper.find('[title="サインアウト"]').exists()).toBe(true);
  });

  it("hides the issuing card in share mode", async () => {
    mockDraftFetch();
    sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, "dummy-share");
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain("一時アクセスリンクで表示中です。");
    expect(wrapper.text()).not.toContain("マジックリンク");
    expect(wrapper.get('header nav a[href="/presence/list"]').text()).toBe("イベント履歴");
    expect(wrapper.find('[title="サインアウト"]').exists()).toBe(false);
  });

  it("shows the expired-link screen for a refused share token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ status: 401, error: "unauthorized" }),
      })),
    );
    sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, "dummy-share");
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain("リンクの有効期限が切れています");
  });

  it("signs the owner out from the header", async () => {
    mockDraftFetch();
    localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, "dummy-session");
    localStorage.setItem(SESSION_EXPIRES_STORAGE_KEY, FUTURE);
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('[title="サインアウト"]').trigger("click");
    await flushPromises();
    expect(usePresenceStore().authMode).toBe("none");
    expect(wrapper.text()).toContain("Googleログインが必要です");
  });
  it("disables sign-out while GAS is busy and shows login progress", async () => {
    mockDraftFetch();
    localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, "dummy-session");
    localStorage.setItem(SESSION_EXPIRES_STORAGE_KEY, FUTURE);
    const store = usePresenceStore();
    const wrapper = mount(App);
    await flushPromises();
    store.phase = "waiting";
    await wrapper.vm.$nextTick();
    expect(
      wrapper.get('[title="サインアウト"]').attributes("disabled"),
    ).toBeDefined();
    store.phase = "ready";
    store.authMode = "none";
    store.exchanging = true;
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("ログインを確認しています…");
    expect(wrapper.get(".google-login-button").classes()).toContain(
      "google-login-busy",
    );
  });

  it("shows the update banner when a new version is deployed", async () => {
    const script = document.createElement("script");
    script.src = "https://example.com/presence/assets/index-aaa.js";
    document.head.appendChild(script);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("example.com")) {
          return {
            ok: true,
            text: async () =>
              '<script src="/presence/assets/index-bbb.js"></script>',
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: "closed", active: false, remainingSec: 0 }),
        };
      }),
    );
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain("新しい版があります");
    expect(wrapper.get(".update-bar-button").text()).toBe("更新");
    script.remove();
  });

});

describe('/presence/list', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.stubEnv("BASE_URL", "/presence/");
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/presence/list');
    delete window.google;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const setOwner = () => {
    localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, 'dummy-session');
    localStorage.setItem(SESSION_EXPIRES_STORAGE_KEY, FUTURE);
  };

  it('uses only the owner events POST and displays stored events including zero coordinates', async () => {
    setOwner();
    const response = { events: [
      { timestamp: '2026-01-01T01:00:00Z', person: 'owner', place: '', action: 'location', latitude: 0, longitude: 12.34 },
      { timestamp: 'recorded time', person: 'sample', place: 'office', action: 'arrive' },
    ] };
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => response }));
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(App);
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain('読み込み中');
    await flushPromises();
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    expect(wrapper.get('tbody').text()).toContain('2026/01/01 10:00:00');
    expect(wrapper.get('tbody').text()).toContain('office');
    expect(wrapper.get('tbody').text()).toContain('recorded time');
    expect(wrapper.findAll('tbody tr')[0].findAll('td').map((cell) => cell.text()).slice(-2)).toEqual(['0', '12.34']);
    const nav = wrapper.get('header nav');
    expect(nav.get('a[href="/presence/"]').text()).toBe('受付');
    expect(nav.get('[aria-current="page"]').text()).toBe('イベント履歴');
    expect(nav.get('[aria-current="page"]').attributes('href')).toBe('/presence/list');
    expect(wrapper.text()).not.toContain('受付に戻る');
    expect(wrapper.text()).not.toContain('受付を開く');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(new URL(url).search).toBe('');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ action: 'presence_owner_events', session_token: 'dummy-session' });
  });

  it('distinguishes a preset place point from a measured iPhone location', async () => {
    setOwner();
    const events = [
      { timestamp: '2026-01-01T01:00:00Z', person: 'example-user', place: 'home', action: 'arrive', latitude: 10, longitude: 20, coordinateSource: 'preset' },
      { timestamp: '2026-01-01T02:00:00Z', person: 'example-user', place: 'iphone', action: 'location', latitude: 12, longitude: 34 },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ events }) })));
    const wrapper = mount(App);
    await flushPromises();
    const [preset, measured] = wrapper.findAll('tbody tr');
    expect(preset.text()).toContain('example-user');
    expect(preset.text()).toContain('home (基準点)');
    expect(measured.text()).toContain('iphone');
    expect(measured.text()).not.toContain('基準点');
  });

  it.each(['/presence/list/#share=dummy-share', '/presence/list/'])('loads history with a direct or stored magic link at %s', async (path) => {
    window.history.replaceState(null, '', path);
    if (!location.hash) sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, 'dummy-share');
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ events: [
      { timestamp: '2026-01-01T01:00:00Z', person: 'example', place: 'office', action: 'arrive' },
    ] }) }));
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.get('tbody').text()).toContain('office');
    expect(wrapper.get('header nav [aria-current="page"]').text()).toBe('イベント履歴');
    expect(wrapper.text()).not.toContain('受付を開く');
    expect(wrapper.text()).not.toContain('マジックリンク');
    expect(wrapper.find('[title="サインアウト"]').exists()).toBe(false);
    expect(location.hash).toBe('');
    expect(sessionStorage.getItem(SHARE_TOKEN_STORAGE_KEY)).toBe('dummy-share');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(new URL(url).search).toBe('');
    expect(options.method).toBe('POST');
    expect(options.cache).toBe('no-store');
    expect(JSON.parse(options.body)).toEqual({ action: 'presence_owner_events', share_token: 'dummy-share' });
  });

  it('hides history while signed out', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain('Googleログインが必要です');
    expect(wrapper.find('header nav').exists()).toBe(false);
    expect(wrapper.get('main a.page-link').attributes('href')).toBe('/presence/');
    expect(wrapper.find('table').exists()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not display history and clears a rejected magic link', async () => {
    window.history.replaceState(null, '', '/presence/list/#share=dummy-share');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ status: 401 }) })));
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain('リンクの有効期限が切れています');
    expect(wrapper.find('table').exists()).toBe(false);
    expect(wrapper.find('header nav').exists()).toBe(false);
    expect(sessionStorage.getItem(SHARE_TOKEN_STORAGE_KEY)).toBeNull();
    expect(location.hash).toBe('');
  });

  it('does not send a request when the stored token disappears', async () => {
    sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, 'original-share');
    const store = usePresenceStore();
    store.init();
    sessionStorage.clear();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(store.listEvents()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('discards an in-flight response from a replaced magic link', async () => {
    sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, 'original-share');
    const store = usePresenceStore();
    store.init();
    let resolveFetch;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; })));
    const pending = store.listEvents();
    sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, 'new-share');
    resolveFetch({ ok: true, json: async () => ({ events: [{ person: 'example' }] }) });
    await expect(pending).resolves.toBeNull();
  });

  it('shows a retry on failure, then shows an empty list on success', async () => {
    setOwner();
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 502 })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ error: 'unknown action' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ events: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(App);
    await flushPromises();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(wrapper.get('[role="alert"]').text()).toContain('イベント履歴を取得できませんでした');
      await wrapper.get('main button').trigger('click');
      await flushPromises();
    }
    expect(wrapper.text()).toContain('イベントはまだありません');
  });

  it('returns to the Google login gate when the saved owner session is refused', async () => {
    setOwner();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ status: 401 }) })));
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain('Googleログインが必要です');
    expect(localStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it.each(['signed out', 'different token'])('discards an in-flight result if %s', async (scenario) => {
    setOwner();
    const store = usePresenceStore();
    store.init();
    let resolveFetch;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; })));
    const pending = store.listEvents();
    if (scenario === 'signed out') store.authMode = 'none';
    else localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, 'different-token');
    resolveFetch({ ok: true, json: async () => ({ events: [{ person: 'example' }] }) });
    await expect(pending).resolves.toBeNull();
  });
});
