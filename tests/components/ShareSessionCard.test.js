import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import ShareSessionCard from "../../src/components/ShareSessionCard.vue";
import { usePresenceStore } from "../../src/stores/presence";

describe("ShareSessionCard", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete document.execCommand;
  });

  function mountIssued(store, overrides = {}) {
    store.issuedShare = {
      token: "dummy-share",
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000).toISOString(),
      ...overrides,
    };
    return mount(ShareSessionCard);
  }

  function buttonByText(wrapper, text) {
    return wrapper.findAll("button").find((b) => b.text().includes(text));
  }

  it("issues a magic link and shows it with its expiry", async () => {
    const store = usePresenceStore();
    vi.spyOn(store, "issueShare").mockImplementation(async () => {
      store.issuedShare = {
        token: "dummy-share",
        expiresAt: new Date(
          Date.now() + 30 * 86400 * 1000 - 3600 * 1000,
        ).toISOString(),
      };
      return store.issuedShare;
    });
    const wrapper = mount(ShareSessionCard);
    expect(wrapper.text()).toContain("マジックリンク");
    const issue = wrapper
      .findAll("button")
      .find((b) => b.text().includes("1か月間有効なURLを発行"));
    await issue.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("残り約30日");
    expect(wrapper.text()).toContain("まで有効");
    const input = wrapper.get("input.share-url-input");
    expect(input.element.value).toContain("#share=dummy-share");
  });

  it("copies the issued URL", async () => {
    const store = usePresenceStore();
    store.issuedShare = {
      token: "dummy-share",
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000).toISOString(),
    };
    const writeText = vi.fn().mockResolvedValue();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const wrapper = mount(ShareSessionCard);
    const copy = wrapper
      .findAll("button")
      .find((b) => b.text() === "URLをコピー");
    await copy.trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("#share=dummy-share"),
    );
    expect(wrapper.text()).toContain("コピーしました");
  });

  it("revokes the issued link", async () => {
    const store = usePresenceStore();
    store.issuedShare = {
      token: "dummy-share",
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000).toISOString(),
    };
    vi.spyOn(store, "revokeShare").mockImplementation(async () => {
      store.issuedShare = null;
    });
    const wrapper = mount(ShareSessionCard);
    const revoke = wrapper
      .findAll("button")
      .find((b) => b.text().includes("今すぐ無効化する"));
    await revoke.trigger("click");
    await flushPromises();
    expect(wrapper.find("input.share-url-input").exists()).toBe(false);
  });

  it("shows an error when issuing fails", async () => {
    const store = usePresenceStore();
    vi.spyOn(store, "issueShare").mockRejectedValue(
      new Error("発行に失敗しました"),
    );
    const wrapper = mount(ShareSessionCard);
    const issue = wrapper
      .findAll("button")
      .find((b) => b.text().includes("1か月間有効なURLを発行"));
    await issue.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("発行に失敗しました");
  });
  it("disables issuing while another GAS call is in flight", () => {
    const store = usePresenceStore();
    store.phase = "waiting";
    const wrapper = mount(ShareSessionCard);
    const issue = wrapper
      .findAll("button")
      .find((b) => b.text().includes("1か月間有効なURLを発行"));
    expect(issue.attributes("disabled")).toBeDefined();
  });

  it("has no URL or expiry before a link is issued and copy is a no-op", async () => {
    const writeText = vi.fn().mockResolvedValue();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const wrapper = mount(ShareSessionCard);
    // These values are not rendered without an issued link, so read the
    // setup bindings directly to verify the empty state and the guard.
    const setup = wrapper.vm.$.setupState;
    expect(setup.shareUrl).toBe("");
    expect(setup.secondsLeft).toBeNull();
    expect(setup.expiresLabel).toBe("");
    await setup.copyUrl();
    expect(writeText).not.toHaveBeenCalled();
    expect(wrapper.text()).not.toContain("コピーできませんでした");
  });

  it("falls back to a generic message when issuing fails without one", async () => {
    const store = usePresenceStore();
    vi.spyOn(store, "issueShare").mockRejectedValue({});
    const wrapper = mount(ShareSessionCard);
    await buttonByText(wrapper, "1か月間有効なURLを発行").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("発行に失敗しました");
  });

  it("shows revoke errors, with and without a message", async () => {
    const store = usePresenceStore();
    const revokeShare = vi
      .spyOn(store, "revokeShare")
      .mockRejectedValueOnce(new Error("無効化できませんでした"))
      .mockRejectedValueOnce(null);
    const wrapper = mountIssued(store);
    await buttonByText(wrapper, "今すぐ無効化する").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("無効化できませんでした");
    await buttonByText(wrapper, "今すぐ無効化する").trigger("click");
    await flushPromises();
    expect(revokeShare).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain("無効化に失敗しました");
    expect(wrapper.find("input.share-url-input").exists()).toBe(true);
  });

  it("shows busy labels while reissuing and revoking", async () => {
    const store = usePresenceStore();
    let finishIssue;
    let finishRevoke;
    vi.spyOn(store, "issueShare").mockImplementation(
      () => new Promise((resolve) => { finishIssue = resolve; }),
    );
    vi.spyOn(store, "revokeShare").mockImplementation(
      () => new Promise((resolve) => { finishRevoke = resolve; }),
    );
    const wrapper = mountIssued(store);
    const reissue = buttonByText(wrapper, "新しいURLを発行し直す");
    reissue.element.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("サーバーと通信しています…");
    expect(wrapper.text()).toContain("発行中…");
    finishIssue();
    await flushPromises();
    const revoke = buttonByText(wrapper, "今すぐ無効化する");
    revoke.element.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("無効化中…");
    finishRevoke();
    await flushPromises();
    expect(wrapper.text()).not.toContain("無効化中…");
  });

  it("hides the URL once the issued link has expired", () => {
    const store = usePresenceStore();
    const wrapper = mountIssued(store, {
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    expect(wrapper.text()).toContain("期限切れ");
    expect(wrapper.find("input.share-url-input").exists()).toBe(false);
    expect(buttonByText(wrapper, "新しいURLを発行し直す")).toBeDefined();
    expect(buttonByText(wrapper, "今すぐ無効化する")).toBeDefined();
  });

  it("selects the URL when the input receives focus", async () => {
    const store = usePresenceStore();
    const wrapper = mountIssued(store);
    const input = wrapper.get("input.share-url-input");
    const select = vi.spyOn(input.element, "select");
    await input.trigger("focus");
    expect(select).toHaveBeenCalled();
  });

  it("copies via execCommand when the clipboard API fails", async () => {
    const store = usePresenceStore();
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    document.execCommand = vi.fn(() => true);
    const wrapper = mountIssued(store);
    const input = wrapper.get("input.share-url-input");
    const focus = vi.spyOn(input.element, "focus");
    const select = vi.spyOn(input.element, "select");
    await buttonByText(wrapper, "URLをコピー").trigger("click");
    await flushPromises();
    expect(focus).toHaveBeenCalled();
    expect(select).toHaveBeenCalled();
    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(wrapper.text()).toContain("コピーしました");
    expect(wrapper.text()).not.toContain("コピーできませんでした");
  });

  it.each([
    ["returns false", () => false],
    ["throws", () => { throw new Error("unsupported"); }],
  ])("reports a copy failure when execCommand %s", async (_label, impl) => {
    const store = usePresenceStore();
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    document.execCommand = vi.fn(impl);
    const wrapper = mountIssued(store);
    await buttonByText(wrapper, "URLをコピー").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain(
      "コピーできませんでした。URLを長押ししてコピーしてください。",
    );
    expect(wrapper.text()).not.toContain("コピーしました");
  });

  it("reports a copy failure when the input disappears mid-copy", async () => {
    const store = usePresenceStore();
    let rejectClipboard;
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(
          () => new Promise((_resolve, reject) => { rejectClipboard = reject; }),
        ),
      },
    });
    document.execCommand = vi.fn(() => true);
    const wrapper = mountIssued(store);
    buttonByText(wrapper, "URLをコピー").element.click();
    // Expiring the link removes the input (same token, so the URL is
    // unchanged) before the clipboard promise settles.
    store.issuedShare = {
      token: "dummy-share",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    };
    await wrapper.vm.$nextTick();
    expect(wrapper.find("input.share-url-input").exists()).toBe(false);
    rejectClipboard(new Error("denied"));
    await flushPromises();
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("コピーできませんでした");
  });

  it.each([
    ["a different token is issued", (store) => {
      store.issuedShare = {
        token: "dummy-other",
        expiresAt: new Date(Date.now() + 30 * 86400 * 1000).toISOString(),
      };
    }],
    ["the link is revoked", (store) => { store.issuedShare = null; }],
  ])("ignores a copy result when %s mid-copy", async (_label, change) => {
    const store = usePresenceStore();
    let resolveClipboard;
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(
          () => new Promise((resolve) => { resolveClipboard = resolve; }),
        ),
      },
    });
    const wrapper = mountIssued(store);
    buttonByText(wrapper, "URLをコピー").element.click();
    change(store);
    await wrapper.vm.$nextTick();
    resolveClipboard();
    await flushPromises();
    expect(wrapper.text()).not.toContain("コピーしました");
    expect(wrapper.text()).not.toContain("コピーできませんでした");
  });

  it("refreshes the remaining label on a timer and stops it on unmount", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T00:00:00.000Z"));
    const store = usePresenceStore();
    const wrapper = mountIssued(store, {
      expiresAt: new Date(Date.now() + 61 * 1000).toISOString(),
    });
    expect(wrapper.text()).toContain("残り約2分");
    await vi.advanceTimersByTimeAsync(20000);
    expect(wrapper.text()).toContain("残り約1分未満");
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    wrapper.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("unmounts cleanly when no timer was started", () => {
    vi.spyOn(globalThis, "setInterval").mockReturnValue(0);
    const clearInterval = vi.spyOn(globalThis, "clearInterval");
    const wrapper = mount(ShareSessionCard);
    wrapper.unmount();
    expect(clearInterval).not.toHaveBeenCalled();
  });
});
