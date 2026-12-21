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
    expect(wrapper.find('[title="サインアウト"]').exists()).toBe(true);
  });

  it("hides the issuing card in share mode", async () => {
    mockDraftFetch();
    sessionStorage.setItem(SHARE_TOKEN_STORAGE_KEY, "dummy-share");
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain("一時アクセスリンクで表示中です。");
    expect(wrapper.text()).not.toContain("マジックリンク");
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
