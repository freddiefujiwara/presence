import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import App from "../src/App.vue";
import { clearLookupCache } from "../src/domain/resultMap";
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
    clearLookupCache();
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
    expect(wrapper.find('[aria-label="サインアウト"]').exists()).toBe(false);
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
    expect(wrapper.text()).toContain("15分開いて3分ごとに計測");
    expect(wrapper.text()).toContain("2時間開いて3分ごとに計測");
    expect(wrapper.text()).toContain("受付を開く");
    expect(wrapper.text()).toContain("マジックリンク");
    const nav = wrapper.get("header nav");
    expect(nav.get('[aria-current="page"]').text()).toBe("受付");
    expect(nav.get('[aria-current="page"]').attributes("href")).toBe("/presence/");
    expect(nav.get('a[href="/presence/list"]').text()).toBe("イベント履歴");
    expect(wrapper.find('main a[href="/presence/list"]').exists()).toBe(false);
    expect(wrapper.get('button[aria-label="サインアウト"]').text()).toBe("⎋");
  });

  it("hides link management and sign-out in share mode", async () => {
    mockDraftFetch();
    sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, "dummy-share");
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).not.toContain("マジックリンク");
    expect(wrapper.text()).not.toContain("今すぐ無効化する");
    expect(wrapper.get('header nav a[href="/presence/list"]').text()).toBe("イベント履歴");
    expect(wrapper.find('[aria-label="サインアウト"]').exists()).toBe(false);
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
    await wrapper.get('[aria-label="サインアウト"]').trigger("click");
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
      wrapper.get('[aria-label="サインアウト"]').attributes("disabled"),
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
    expect(wrapper.findAll('tbody tr')[0].findAll('td').map((cell) => cell.text()).slice(5, 7)).toEqual(['0', '12.34']);
    const nav = wrapper.get('header nav');
    expect(nav.get('a[href="/presence/"]').text()).toBe('受付');
    expect(nav.get('[aria-current="page"]').text()).toBe('イベント履歴');
    expect(nav.get('[aria-current="page"]').attributes('href')).toBe('/presence/list');
    expect(wrapper.text()).not.toContain('受付に戻る');
    expect(wrapper.text()).not.toContain('受付を開く');
    // One owner events POST plus GSI address lookups for the measured row.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, options] = fetchMock.mock.calls[0];
    expect(new URL(url).search).toBe('');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ action: 'presence_owner_events', session_token: 'dummy-session', resolvePlaces: true });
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

  it('offers Maps links, private registration and WebMCP without sending anything before owner review', async () => {
    setOwner();
    const registered = [];
    vi.stubGlobal('modelContext', undefined);
    Object.defineProperty(document, 'modelContext', { configurable: true, value: {
      registerTool: (tool) => registered.push(tool),
    } });
    const events = [
      { timestamp: '2026-01-01T01:00:00Z', place: 'iphone', latitude: 0, longitude: 12.34,
        resolvedPlace: { name: '一丁目', source: 'gsi' } },
      { timestamp: '2026-01-01T01:00:00Z', place: 'unmapped' },
    ];
    const fetchMock = vi.fn(async (_url, options) => ({ ok: true, json: async () =>
      JSON.parse(options.body).action === 'presence_owner_register_place'
        ? { ok: true } : { events, placesAccess: 'allowed' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(App, { attachTo: document.body });
    try {
      await flushPromises();
      const anchors = wrapper.findAll('tbody a');
      expect(anchors).toHaveLength(1);
      expect(anchors[0].attributes('href')).toBe('https://www.google.com/maps/search/?api=1&query=0%2C12.34');
      expect(anchors[0].attributes('rel')).toBe('noopener noreferrer');
      expect(wrapper.get('tbody').text()).toContain('一丁目 (町字名)');
      const find = (name) => registered.find((tool) => tool.name === name);
      const places = find('presence_history_places');
      const prepare = find('presence_prepare_place_registration');
      const maps = find('presence_focus_map_link');
      expect(places.execute()).toEqual({ ok: true, rows: [
        { row: 1, place: '一丁目', source: 'gsi', hasMap: true },
        { row: 2, place: 'unmapped', source: null, hasMap: false },
      ] });
      expect(await prepare.execute({ row: 2, name: '図書館' })).toEqual({ ok: false, code: 'no_point' });
      expect(await prepare.execute({ row: 1, name: '図書館' })).toEqual({ ok: true, confirmationRequired: true });
      expect(maps.execute({ row: 1 })).toEqual({ ok: true });
      expect(document.activeElement).toBe(anchors[0].element);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const fields = wrapper.findAll('form input');
      expect(fields.map((field) => field.element.value)).toEqual(['図書館', '0', '12.34']);
      await wrapper.get('form').trigger('submit');
      await flushPromises();
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
        action: 'presence_owner_register_place', session_token: 'dummy-session', name: '図書館', latitude: 0, longitude: 12.34,
      });
      expect(wrapper.get('form').text()).toContain('地点を登録しました。');
      wrapper.unmount();
      expect(places.execute()).toEqual({ ok: false, code: 'not_signed_in' });
    } finally {
      delete document.modelContext;
    }
  });

  it('shows addresses for all history rows, deduplicated by coarse point', async () => {
    setOwner();
    const events = [
      { place: 'iphone', timestamp: '2026-01-01T01:00:00Z', latitude: 35.681432, longitude: 139.767123 },
      { place: 'iphone', timestamp: '2026-01-01T02:00:00Z', latitude: 34.700, longitude: 135.500 },
      { place: 'registered', timestamp: '2026-01-01T03:00:00Z', latitude: 43.060, longitude: 141.350,
        resolvedPlace: { source: 'registered', name: '登録済み地点' } },
      { place: 'iphone', timestamp: '2026-01-01T04:00:00Z', latitude: 43.060, longitude: 141.350,
        coordinateSource: 'preset' },
    ];
    const fetchMock = vi.fn(async (url) => String(url).includes('LonLatToAddress')
      ? { ok: true, json: async () => ({ results: { muniCd: '13101', lv01Nm: '丸の内一丁目' } }) }
      : String(url).includes('muni.js')
        ? { ok: true, text: async () => `GSI.MUNI_ARRAY["13101"] = '13,東京都,13101,千代田区';` }
        : { ok: true, json: async () => ({ events, placesAccess: 'allowed' }) });
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(App);
    await flushPromises();
    const rows = wrapper.findAll('tbody tr');
    expect(rows[2].text()).toContain('登録済み地点');
    expect(wrapper.text()).not.toContain('地名を表示');
    // 3 unique coarse points (rows 3 and 4 share one) + 1 catalog fetch.
    const gsiCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('gsi.go.jp'));
    expect(gsiCalls).toHaveLength(4);
    expect(new URL(gsiCalls[0][0]).searchParams.toString()).toBe('lat=35.681&lon=139.767');
    expect(gsiCalls[0][1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(rows[0].get('td:nth-child(4)').text()).toBe('東京都千代田区丸の内一丁目');
    expect(rows[1].get('td:nth-child(4)').text()).toBe('東京都千代田区丸の内一丁目');
    wrapper.unmount();
  });

  it('shows addresses automatically in magic-link history', async () => {
    window.history.replaceState(null, '', '/presence/list/#share=dummy-share');
    const fetchMock = vi.fn(async (url) => String(url).includes('LonLatToAddress')
      ? { ok: true, json: async () => ({ results: { muniCd: '13101', lv01Nm: '丸の内一丁目' } }) }
      : String(url).includes('muni.js')
        ? { ok: true, text: async () => `GSI.MUNI_ARRAY["13101"] = '13,東京都,13101,千代田区';` }
        : { ok: true, json: async () => ({ events: [
          { place: 'iphone', timestamp: '2026-01-01T01:00:00Z', latitude: 35.681432, longitude: 139.767123 },
          { place: 'iphone', timestamp: '2026-01-01T02:00:00Z' },
        ] }) });
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.find('form').exists()).toBe(false);
    expect(wrapper.findAll('tbody button')).toHaveLength(0);
    const gsiCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('gsi.go.jp'));
    expect(gsiCalls).toHaveLength(2);
    expect(new URL(gsiCalls[0][0]).searchParams.toString()).toBe('lat=35.681&lon=139.767');
    expect(gsiCalls[0][1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(wrapper.get('tbody').text()).toContain('丸の内一丁目');
    expect(wrapper.text()).not.toContain('この地点を使う');
    wrapper.unmount();
  });

  it('shows addresses for an owner login even without place-registration access', async () => {
    setOwner();
    const fetchMock = vi.fn(async (url) => String(url).includes('LonLatToAddress')
      ? { ok: true, json: async () => ({ results: { muniCd: '13101', lv01Nm: '丸の内一丁目' } }) }
      : String(url).includes('muni.js')
        ? { ok: true, text: async () => `GSI.MUNI_ARRAY["13101"] = '13,東京都,13101,千代田区';` }
        : { ok: true, json: async () => ({ events: [
          { place: 'iphone', timestamp: '2026-01-01T01:00:00Z', latitude: 35.681432, longitude: 139.767123 },
        ] }) });
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.find('form').exists()).toBe(false);
    expect(wrapper.get('tbody td:nth-child(4)').text()).toBe('東京都千代田区丸の内一丁目');
    wrapper.unmount();
  });

  it('renders the same private labels, registration form and history tools when a magic link is authorized', async () => {
    window.history.replaceState(null, '', '/presence/list/#share=dummy-share');
    const tools = [];
    Object.defineProperty(document, 'modelContext', { configurable: true, value: {
      registerTool: tool => tools.push(tool),
    } });
    const fetchMock = vi.fn(async (_url, options) => ({ ok: true, json: async () =>
      JSON.parse(options.body).action === 'presence_owner_register_place' ? { ok: true } : {
        placesAccess: 'allowed', events: [
          { place: 'iphone', timestamp: '2026-01-01T01:00:00Z', latitude: 35.681, longitude: 139.767,
            resolvedPlace: { name: '登録済み地点', source: 'registered' } },
        ],
      },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(App);
    try {
      await flushPromises();
      expect(wrapper.get('tbody').text()).toContain('登録済み地点');
      const places = tools.find(tool => tool.name === 'presence_history_places');
      expect(places.execute().rows[0].place).toBe('登録済み地点');
      await wrapper.get('tbody button').trigger('click');
      await wrapper.get('form input').setValue('別の名前');
      await wrapper.get('form').trigger('submit');
      await flushPromises();
      const registerCall = fetchMock.mock.calls.find(([, options]) => options?.body?.includes('presence_owner_register_place'));
      expect(JSON.parse(registerCall[1].body)).toEqual({
        action: 'presence_owner_register_place', share_token: 'dummy-share', name: '別の名前',
        latitude: 35.681, longitude: 139.767,
      });
    } finally {
      wrapper.unmount();
      delete document.modelContext;
    }
  });

  it('does not show registration for an older owner login until reauthenticated', async () => {
    setOwner();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ events: [], placesAccess: 'reauthenticate' }) })));
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.find('form').exists()).toBe(false);
    expect(wrapper.text()).toContain('Googleで再ログイン');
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
    expect(wrapper.find('form').exists()).toBe(false);
    expect(wrapper.find('[aria-label="サインアウト"]').exists()).toBe(false);
    expect(location.hash).toBe('');
    expect(sessionStorage.getItem(SHARE_TOKEN_STORAGE_KEY)).toBe('dummy-share');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(new URL(url).search).toBe('');
    expect(options.method).toBe('POST');
    expect(options.cache).toBe('no-store');
    expect(JSON.parse(options.body)).toEqual({ action: 'presence_owner_events', share_token: 'dummy-share', resolvePlaces: true });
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
      await wrapper.get('main .error + button').trigger('click');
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


describe('private history registration API client', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());
  const point = { name: 'park', latitude: 0, longitude: 0 };

  it('fails closed without owner history permission and a saved owner token', async () => {
    const store = usePresenceStore();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    for (const [mode, access] of [['share', ''], ['owner', ''], ['owner', 'allowed']]) {
      store.authMode = mode;
      store.historyPlacesAccess = access;
      expect(await store.registerHistoryPlace(point)).toBe('unavailable');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns known API errors, drops stale successful responses and clears rejected sessions', async () => {
    const store = usePresenceStore();
    const setOwner = () => {
      store.authMode = 'owner';
      store.historyPlacesAccess = 'allowed';
      localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, 'mock-token');
    };
    const respond = (body) => ({ ok: true, json: async () => body });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond({ code: 'duplicate_name' }))
      .mockResolvedValueOnce(respond(null))
      .mockResolvedValueOnce(respond({ status: 403 }))
      .mockRejectedValueOnce(new Error('network'))
      .mockImplementationOnce(async () => {
        localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, 'new-token');
        return respond({ ok: true });
      })
      .mockImplementationOnce(async () => {
        store.authMode = 'none';
        return respond({ ok: true });
      });
    vi.stubGlobal('fetch', fetchMock);
    setOwner();
    expect(await store.registerHistoryPlace(point)).toBe('duplicate_name');
    expect(await store.registerHistoryPlace(point)).toBe('unavailable');
    expect(await store.registerHistoryPlace(point)).toBe('unavailable');
    expect(store.authMode).toBe('none');
    setOwner();
    expect(await store.registerHistoryPlace(point)).toBe('unavailable');
    expect(await store.registerHistoryPlace(point)).toBe('unavailable');
    expect(await store.registerHistoryPlace(point)).toBe('unavailable');
  });
});
