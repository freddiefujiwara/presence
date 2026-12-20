import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import PresenceCard from "../../src/components/PresenceCard.vue";
import { usePresenceStore } from "../../src/stores/presence";

const DRAFT = {
  from: "owner@example.com",
  to: "recipient@example.com",
  subject: "Presence-Location: dummy",
  body: "dummy body",
};

describe("PresenceCard", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    sessionStorage.clear();
    // jsdom does not implement the dialog element's modal methods.
    HTMLDialogElement.prototype.showModal = vi.fn(function () {
      this.open = true;
    });
    HTMLDialogElement.prototype.close = vi.fn(function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    });
  });

  it("shows the checking state with a disabled button", () => {
    const wrapper = mount(PresenceCard);
    expect(wrapper.text()).toContain("本人専用 · 位置共有1回");
    expect(wrapper.text()).toContain("準備を確認中です");
    const button = wrapper.get("button.presence-request");
    expect(button.text()).toBe("取得を依頼");
    expect(button.attributes("disabled")).toBeDefined();
  });

  it("opens the draft dialog and sends on confirmation", async () => {
    const store = usePresenceStore();
    store.phase = "ready";
    store.statusText = "1回だけ依頼できます";
    const sendDraft = vi.spyOn(store, "sendDraft").mockResolvedValue();
    const wrapper = mount(PresenceCard);
    store.draft = { ...DRAFT };
    await wrapper.vm.$nextTick();
    const dialog = wrapper.get("dialog");
    expect(dialog.element.open).toBe(true);
    expect(dialog.text()).toContain("メールの下書き");
    expect(dialog.text()).toContain("宛先: recipient@example.com");
    const send = dialog
      .findAll("button")
      .find((b) => b.text() === "この内容で1通送信");
    await send.trigger("click");
    expect(sendDraft).toHaveBeenCalled();
  });

  it("cancels the draft from the dialog", async () => {
    const store = usePresenceStore();
    const wrapper = mount(PresenceCard);
    store.draft = { ...DRAFT };
    await wrapper.vm.$nextTick();
    const cancel = wrapper
      .get("dialog")
      .findAll("button")
      .find((b) => b.text() === "キャンセル");
    await cancel.trigger("click");
    expect(store.draft).toBeNull();
    await wrapper.vm.$nextTick();
    expect(wrapper.get("dialog").element.open).toBe(false);
  });

  it("shows the location and a clear button", async () => {
    const store = usePresenceStore();
    store.phase = "received";
    store.statusText = "概略位置をシートに記録しました";
    store.locationText = "緯度 35.123° ／ 経度 139.123°";
    const wrapper = mount(PresenceCard);
    expect(wrapper.text()).toContain("緯度 35.123° ／ 経度 139.123°");
    const button = wrapper.get("button.presence-request");
    expect(button.text()).toBe("表示を消す");
    await button.trigger("click");
    expect(store.locationText).toBe("");
    expect(store.code).toBe("not_armed");
  });

  it("clears the location on pagehide and unmount", () => {
    const store = usePresenceStore();
    store.locationText = "緯度 35.123° ／ 経度 139.123°";
    const wrapper = mount(PresenceCard);
    window.dispatchEvent(new Event("pagehide"));
    expect(store.locationText).toBe("");
    store.locationText = "緯度 35.123° ／ 経度 139.123°";
    wrapper.unmount();
    expect(store.locationText).toBe("");
  });
});
