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
  });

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

});
