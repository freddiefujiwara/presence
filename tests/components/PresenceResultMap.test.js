import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { usePresenceStore } from "../../src/stores/presence";
import PresenceCard from "../../src/components/PresenceCard.vue";
import PresenceResultMap from "../../src/components/PresenceResultMap.vue";
import { clearLookupCache, coarseMapPoint } from "../../src/domain/resultMap";

const POINT = { lat: "35.681", lon: "139.767" }; // Public landmark fixture.
const area = { results: { muniCd: "13101", lv01Nm: "丸の内一丁目" } };
const muni = `GSI.MUNI_ARRAY["13101"] = '13,東京都,13101,千代田区';`;
const reverse = { ok: true, json: async () => area };
const catalog = { ok: true, text: async () => muni };

describe("Presence result map", () => {
  beforeEach(() => clearLookupCache());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("rounds valid points and rejects invalid input", () => {
    expect(coarseMapPoint("35.681234", 139.76738)).toEqual(POINT);
    expect(coarseMapPoint("", 139)).toBeNull();
    expect(coarseMapPoint(null, 139)).toBeNull();
    expect(coarseMapPoint(91, 139)).toBeNull();
    expect(coarseMapPoint(0, 0)).toBeNull();
  });

  it("shows the link immediately and labels the displayed point with GSI data", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reverse)
      .mockResolvedValueOnce(catalog);
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mount(PresenceResultMap, { props: { point: POINT } });
    const map = wrapper.get('a[href*="google.com"]');
    expect(new URL(map.attributes("href")).searchParams.get("query")).toBe("35.681,139.767");
    expect(map.attributes("rel")).toBe("noopener noreferrer");
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[url, options]] = fetcher.mock.calls;
    expect(new URL(url).searchParams.toString()).toBe("lat=35.681&lon=139.767");
    expect(options).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    await flushPromises();
    expect(wrapper.text()).toContain("東京都千代田区丸の内一丁目付近");
    wrapper.unmount();
    expect(options.signal.aborted).toBe(true);
  });

  it("shows the enrichment only while the Presence card has a current result", async () => {
    setActivePinia(createPinia());
    const store = usePresenceStore();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reverse)
      .mockResolvedValueOnce(catalog);
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mount(PresenceCard);
    expect(wrapper.text()).not.toContain("Google マップで開く");
    expect(fetcher).not.toHaveBeenCalled();
    store.$patch({ locationPoint: POINT, locationText: "概略座標のテスト" });
    await flushPromises();
    expect(wrapper.text()).toContain("丸の内一丁目付近");
    expect(wrapper.get('a[href*="google.com"]').exists()).toBe(true);
    store.clearLocation();
    await flushPromises();
    expect(wrapper.text()).not.toContain("丸の内一丁目付近");
    expect(wrapper.text()).not.toContain("Google マップで開く");
    wrapper.unmount();
  });

  it("keeps the link on lookup failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const wrapper = mount(PresenceResultMap, { props: { point: POINT } });
    await flushPromises();
    expect(wrapper.text()).not.toContain("地名の目安");
    expect(wrapper.text()).toContain("Google マップで開く");
    wrapper.unmount();
  });

  it("does not display a stale label when a result is replaced", async () => {
    let deliverOld;
    vi.stubGlobal("fetch", vi.fn()
      .mockReturnValueOnce(new Promise((resolve) => { deliverOld = resolve; }))
      .mockResolvedValueOnce(catalog)
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce(catalog));
    const wrapper = mount(PresenceResultMap, { props: { point: POINT } });
    await wrapper.setProps({ point: { lat: "34.700", lon: "135.500" } });
    deliverOld(reverse);
    await flushPromises();
    expect(wrapper.text()).not.toContain("地名の目安");
    expect(wrapper.get('a[href*="google.com"]').attributes("href")).toContain("34.700");
    wrapper.unmount();
  });

  it("aborts the lookup when it takes too long", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mount(PresenceResultMap, { props: { point: POINT } });
    const [[, options]] = fetcher.mock.calls;
    expect(options.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(3500);
    expect(options.signal.aborted).toBe(true);
    expect(wrapper.text()).toContain("Google マップで開く");
    wrapper.unmount();
  });

  it("aborts the pending lookup on unmount via watch cleanup", () => {
    const fetcher = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mount(PresenceResultMap, { props: { point: POINT } });
    const [[, options]] = fetcher.mock.calls;
    expect(options.signal.aborted).toBe(false);
    wrapper.unmount();
    expect(options.signal.aborted).toBe(true);
  });
});
