import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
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

  afterEach(() => {
    usePresenceStore().stopReceptionTimer();
    vi.unstubAllGlobals();
  });

  it("shows the checking state with disabled buttons and 15 minutes selected", () => {
    const wrapper = mount(PresenceCard);
    expect(wrapper.text()).toContain("本人専用 · 概略位置（明示依頼の都度）");
    expect(wrapper.text()).toContain("準備を確認中です");
    expect(wrapper.text()).toContain(
      "受付を開くだけでは位置取得もメール送信もしません。",
    );
    const button = wrapper.get("button.presence-request");
    expect(button.text()).toBe("現在地を取得");
    expect(button.attributes("disabled")).toBeDefined();
    const open = wrapper.get("button.presence-reception-open");
    expect(open.text()).toBe("受付を開く");
    expect(open.attributes("disabled")).toBeDefined();
    const radios = wrapper.findAll('input[type="radio"]');
    expect(radios).toHaveLength(2);
    expect(radios[0].element.checked).toBe(true);
    expect(radios[1].element.checked).toBe(false);
    expect(wrapper.text()).toContain("15分");
    expect(wrapper.text()).toContain("2時間（外出時）");
  });

  it("shows why the request is unavailable while closed, with opening in place", async () => {
    const store = usePresenceStore();
    store.setCode("not_armed");
    const openReception = vi.spyOn(store, "openReception").mockResolvedValue();
    const wrapper = mount(PresenceCard);
    expect(wrapper.text()).toContain("受付を開いてください");
    expect(wrapper.text()).toContain(
      "受付が閉じているため、取得を依頼できません。先に受付を開いてください。",
    );
    const request = wrapper.get("button.presence-request");
    expect(request.attributes("disabled")).toBeDefined();
    const open = wrapper.get("button.presence-reception-open");
    expect(open.attributes("disabled")).toBeUndefined();
    // Choosing 2 hours updates the selected duration.
    await wrapper.findAll('input[type="radio"]')[1].setValue();
    expect(store.reception.durationMinutes).toBe(120);
    await open.trigger("click");
    expect(openReception).toHaveBeenCalledTimes(1);
  });

  it("opens reception in place and then enables the request", async () => {
    const store = usePresenceStore();
    store.setCode("not_armed");
    const fetchMock = vi.fn(async (_url, options) => ({
      ok: true,
      status: 200,
      json: async () => JSON.parse(options.body).action === "presence_owner_draft"
        ? { code: "draft", ...DRAFT }
        : { code: "open", active: true, expiresAt: "2999-01-01T00:00:00.000Z", remainingSec: 900 },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mount(PresenceCard);
    await wrapper.get("button.presence-reception-open").trigger("click");
    await flushPromises();
    // Read the exact preview on opening, but never start a request.
    expect(fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body).action)).toEqual([
      "presence_reception_open", "presence_reception_status", "presence_owner_draft",
    ]);
    expect(wrapper.text()).toContain("起動メールを1通送ります");
    expect(wrapper.text()).toContain("受付中・残り");
    expect(wrapper.find("button.presence-reception-close").exists()).toBe(true);
    expect(wrapper.find("button.presence-reception-open").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("受付が閉じているため");
    expect(
      wrapper.get("button.presence-request").attributes("disabled"),
    ).toBeUndefined();
  });

  it("shows the remaining time and stops reception at once", async () => {
    const store = usePresenceStore();
    store.phase = "ready";
    store.statusText = "受付中です";
    store.reception.active = true;
    store.reception.expiresAt = "2999-01-01T00:00:00.000Z";
    store.reception.remainingSec = 899;
    const closeReception = vi
      .spyOn(store, "closeReception")
      .mockResolvedValue();
    const wrapper = mount(PresenceCard);
    expect(wrapper.text()).toContain("受付中・残り 14分59秒");
    expect(wrapper.findAll('input[type="radio"]')).toHaveLength(0);
    const stop = wrapper.get("button.presence-reception-close");
    expect(stop.text()).toBe("今すぐ停止");
    await stop.trigger("click");
    expect(closeReception).toHaveBeenCalledTimes(1);
  });

  it("shows a reception error message while closed", () => {
    const store = usePresenceStore();
    store.setCode("disabled");
    store.reception.message = "位置取得は無効です";
    const wrapper = mount(PresenceCard);
    expect(wrapper.text()).toContain("位置取得は無効です");
    expect(wrapper.text()).not.toContain("受付が閉じているため");
  });

  it("opens the draft dialog and sends on confirmation", async () => {
    const store = usePresenceStore();
    store.phase = "ready";
    store.statusText = "受付中です";
    store.reception.active = true;
    store.reception.remainingSec = 900;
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
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ code: "closed", active: false, remainingSec: 0 }),
      })),
    );
    const store = usePresenceStore();
    store.phase = "received";
    store.statusText = "概略位置をシートに記録しました";
    store.locationText = "緯度 35.123° ／ 経度 139.123°";
    const wrapper = mount(PresenceCard);
    expect(wrapper.text()).toContain("緯度 35.123° ／ 経度 139.123°");
    const button = wrapper.get("button.presence-request");
    expect(button.text()).toBe("表示を消す");
    await button.trigger("click");
    await flushPromises();
    expect(store.locationText).toBe("");
    expect(store.code).toBe("not_armed");
    expect(wrapper.text()).toContain("受付が閉じているため");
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

  it("stops the reception countdown on unmount", () => {
    const store = usePresenceStore();
    store.reception.active = true;
    store.reception.expiresAt = "2999-01-01T00:00:00.000Z";
    store.startReceptionTimer();
    expect(store.receptionTimer).not.toBeNull();
    const wrapper = mount(PresenceCard);
    wrapper.unmount();
    expect(store.receptionTimer).toBeNull();
  });
  it("disables duration choices while reception is opening", () => {
    const store = usePresenceStore();
    store.setCode("not_armed");
    store.reception.busy = true;
    const wrapper = mount(PresenceCard);
    for (const radio of wrapper.findAll('input[type="radio"]')) {
      expect(radio.attributes("disabled")).toBeDefined();
    }
    expect(
      wrapper.get("button.presence-reception-open").attributes("disabled"),
    ).toBeDefined();
    expect(
      wrapper.get("button.presence-request").attributes("disabled"),
    ).toBeDefined();
  });

  it("disables stopping reception and the dialog while waiting", () => {
    const store = usePresenceStore();
    store.phase = "waiting";
    store.reception.active = true;
    store.reception.expiresAt = "2999-01-01T00:00:00.000Z";
    store.reception.remainingSec = 899;
    store.draft = { ...DRAFT };
    const wrapper = mount(PresenceCard);
    expect(
      wrapper.get("button.presence-reception-close").attributes("disabled"),
    ).toBeDefined();
    const dialogButtons = wrapper.findAll(".presence-dialog-actions button");
    expect(dialogButtons).toHaveLength(2);
    for (const button of dialogButtons) {
      expect(button.attributes("disabled")).toBeDefined();
    }
  });

  it("disables the request button while the draft is being prepared", () => {
    const store = usePresenceStore();
    store.phase = "ready";
    store.reception.active = true;
    store.reception.expiresAt = "2999-01-01T00:00:00.000Z";
    store.reception.remainingSec = 899;
    store.preparing = true;
    const wrapper = mount(PresenceCard);
    expect(
      wrapper.get("button.presence-request").attributes("disabled"),
    ).toBeDefined();
    expect(
      wrapper.get("button.presence-reception-close").attributes("disabled"),
    ).toBeDefined();
  });

});
