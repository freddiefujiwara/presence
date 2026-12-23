import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import EventsList from "../../src/components/EventsList.vue";
import { usePresenceStore } from "@/stores/presence";

// Unit tests for EventsList with a reactive fake store and mocked
// WebMCP / address-lookup modules, so every branch (races, aborts,
// timeouts, auth loss) can be driven deterministically. All data is
// dummy data with dummy coordinates.
const mocks = vi.hoisted(() => ({
  store: null,
  lookupPlace: vi.fn(),
  clearLookupCache: vi.fn(),
  registerHistoryTools: vi.fn(),
  history: null,
  toolControllers: [],
}));

vi.mock("@/stores/presence", async () => {
  const { computed, reactive } = await import("vue");
  return {
    usePresenceStore: () => {
      if (!mocks.store) {
        const store = reactive({
          authMode: "owner",
          endpointError: "",
          listEvents: vi.fn(async () => []),
          registerHistoryPlace: vi.fn(async () => "saved"),
        });
        store.isAuthenticated = computed(() => store.authMode !== "none");
        mocks.store = store;
      }
      return mocks.store;
    },
  };
});

vi.mock("@/domain/resultMap", () => ({
  clearLookupCache: mocks.clearLookupCache,
  // Mirror of the real coarseMapPoint contract.
  coarseMapPoint: (latitude, longitude) => {
    if (
      [latitude, longitude].some(
        (value) =>
          !["number", "string"].includes(typeof value) ||
          !String(value).trim(),
      )
    )
      return null;
    const lat = Number(latitude);
    const lon = Number(longitude);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    )
      return null;
    const point = { lat: lat.toFixed(3), lon: lon.toFixed(3) };
    return Number(point.lat) || Number(point.lon) ? point : null;
  },
  lookupPlace: mocks.lookupPlace,
}));

vi.mock("@/webmcp", () => ({
  registerHistoryTools: mocks.registerHistoryTools,
}));

const ev = (over = {}) => ({
  timestamp: "2026-01-01T01:00:00Z",
  person: "dummy-person",
  place: "dummy-place",
  action: "location",
  latitude: 10.1234,
  longitude: 20.5678,
  ...over,
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const wrappers = [];

function setup({
  authMode = "owner",
  endpointError = "",
  events = [],
  listImpl,
  registerImpl,
  lookupImpl,
} = {}) {
  const store = usePresenceStore();
  store.authMode = authMode;
  store.endpointError = endpointError;
  store.listEvents.mockImplementation(listImpl ?? (async () => events));
  store.registerHistoryPlace.mockImplementation(
    registerImpl ?? (async () => "saved"),
  );
  if (lookupImpl) mocks.lookupPlace.mockImplementation(lookupImpl);
  const wrapper = mount(EventsList, { attachTo: document.body });
  wrappers.push(wrapper);
  return { store, wrapper };
}

function resetMocks() {
  mocks.store = null;
  mocks.history = null;
  mocks.toolControllers = [];
  mocks.lookupPlace.mockReset().mockResolvedValue("ダミー町");
  mocks.clearLookupCache.mockClear();
  mocks.registerHistoryTools
    .mockReset()
    .mockImplementation((store, history) => {
      mocks.history = history;
      const controller = { abort: vi.fn() };
      mocks.toolControllers.push(controller);
      return controller;
    });
  document.body.innerHTML = "";
}

const rows = (wrapper) => wrapper.findAll("tbody tr");
const cells = (row) => row.findAll("td").map((cell) => cell.text());
const inputs = (wrapper) => wrapper.findAll("form input");

async function fillForm(wrapper, { name = "ダミー地点", lat = "10", lon = "20" } = {}) {
  const [nameInput, latInput, lonInput] = inputs(wrapper);
  await nameInput.setValue(name);
  await latInput.setValue(lat);
  await lonInput.setValue(lon);
}

async function submitForm(wrapper) {
  await wrapper.get("form").trigger("submit");
  await flushPromises();
}

// Microtask-only flush for fake-timer tests (flushPromises waits on a
// real macrotask).
async function microTick() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await nextTick();
}

describe("EventsList", () => {
  beforeEach(resetMocks);

  afterEach(() => {
    for (const wrapper of wrappers.splice(0)) {
      try {
        wrapper.unmount();
      } catch {
        // Already unmounted inside the test.
      }
    }
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("renders rows, map links, addresses and place labels for every row shape", async () => {
    const events = [
      ev(), // valid point, address looked up
      ev({ place: "", latitude: undefined, longitude: undefined, timestamp: "recorded time" }),
      ev({ place: "lat-out", latitude: 91, longitude: 20 }),
      ev({ place: "lon-out", latitude: 10, longitude: 181 }),
      ev({ place: "lat-string", latitude: "10", longitude: 20 }),
      ev({ place: "lon-string", latitude: 10, longitude: "x" }),
      ev({ place: "lat-nan", latitude: NaN, longitude: 20 }),
      ev({ latitude: 11, longitude: 21, resolvedPlace: { name: "ダミー一丁目", source: "gsi" } }),
      ev({
        latitude: 12,
        longitude: 22,
        coordinateSource: "preset",
        resolvedPlace: { name: "登録ダミー", source: "registered" },
      }),
      ev({ place: "fallback", latitude: 13, longitude: 23, resolvedPlace: { source: "registered" } }),
      ev({ place: "fallback2", latitude: 14, longitude: 24, resolvedPlace: { name: "", source: "other" } }),
      ev({ place: "zero", latitude: 0, longitude: 0 }),
      ev({ place: "edge", latitude: 90, longitude: 180 }),
      ev({ place: "nulls", latitude: null, longitude: null, timestamp: undefined }),
    ];
    const { wrapper } = setup({ events });
    await flushPromises();

    const all = rows(wrapper);
    expect(all).toHaveLength(events.length);
    // Valid row: formatted timestamp, looked-up address, map link.
    expect(cells(all[0])[0]).toBe("2026/01/01 10:00:00");
    expect(cells(all[0])[2]).toBe("dummy-place");
    expect(cells(all[0])[3]).toBe("ダミー町");
    expect(cells(all[0]).slice(5, 7)).toEqual(["10.1234", "20.5678"]);
    expect(all[0].get("a").attributes("href")).toBe(
      "https://www.google.com/maps/search/?api=1&query=10.1234%2C20.5678",
    );
    // Missing everything: dashes, raw invalid timestamp.
    expect(cells(all[1])[0]).toBe("recorded time");
    expect(cells(all[1]).slice(2, 4)).toEqual(["-", "-"]);
    expect(cells(all[1]).slice(5)).toEqual(["-", "-", "-"]);
    // Out-of-range / non-numeric coordinates get no map link.
    for (const index of [2, 3, 4, 5, 6, 13]) {
      expect(all[index].find("a").exists()).toBe(false);
      expect(cells(all[index])[7]).toBe("-");
    }
    expect(cells(all[2])[3]).toBe("-"); // coarse point is null
    expect(cells(all[4])[3]).toBe("ダミー町"); // string latitude still coarse-mappable
    expect(cells(all[6])[5]).toBe("NaN");
    // GSI-resolved row: label and address come from the resolved place,
    // and no lookup is made for its point.
    expect(cells(all[7])[2]).toBe("ダミー一丁目 (町字名)");
    expect(cells(all[7])[3]).toBe("ダミー一丁目");
    const lookedUp = mocks.lookupPlace.mock.calls.map(([point]) => point);
    expect(lookedUp).toContainEqual({ lat: "10.123", lon: "20.568" });
    expect(lookedUp).not.toContainEqual({ lat: "11.000", lon: "21.000" });
    expect(lookedUp).not.toContainEqual({ lat: "0.000", lon: "0.000" });
    // Registered / preset / fallback labels.
    expect(cells(all[8])[2]).toBe("登録ダミー (基準点)");
    expect(cells(all[8])[3]).toBe("ダミー町");
    expect(cells(all[9])[2]).toBe("fallback");
    expect(cells(all[10])[2]).toBe("fallback2");
    // Zero and boundary coordinates still get map links.
    expect(cells(all[11]).slice(5, 7)).toEqual(["0", "0"]);
    expect(cells(all[11])[3]).toBe("-");
    expect(all[11].get("a").attributes("href")).toContain("query=0%2C0");
    expect(all[12].get("a").attributes("href")).toContain("query=90%2C180");
    expect(cells(all[13])[0]).toBe("");
    expect(cells(all[13]).slice(5, 7)).toEqual(["-", "-"]);
    // The GSI attribution note shows because some row has a lookup point.
    expect(wrapper.text()).toContain("丸めた概略座標を");

    // History list mirrors the visible rows.
    const list = mocks.history.list();
    expect(list.ok).toBe(true);
    expect(list.rows[0]).toEqual({
      row: 1,
      place: "dummy-place",
      source: null,
      hasMap: true,
    });
    expect(list.rows[2]).toEqual({
      row: 3,
      place: "lat-out",
      source: null,
      hasMap: false,
    });
    expect(list.rows[7]).toEqual({
      row: 8,
      place: "ダミー一丁目",
      source: "gsi",
      hasMap: true,
    });

    // "この地点を使う" fills the form from the looked-up address and
    // focuses the name input.
    await all[0].get("button").trigger("click");
    await flushPromises();
    expect(inputs(wrapper).map((input) => input.element.value)).toEqual([
      "ダミー町",
      "10.1234",
      "20.5678",
    ]);
    expect(document.activeElement).toBe(inputs(wrapper)[0].element);
    // GSI row: the resolved name is used as the label.
    await all[7].get("button").trigger("click");
    await flushPromises();
    expect(inputs(wrapper)[0].element.value).toBe("ダミー一丁目");
    // Zero row: no address, so the name is left blank.
    await all[11].get("button").trigger("click");
    await flushPromises();
    expect(inputs(wrapper).map((input) => input.element.value)).toEqual([
      "",
      "0",
      "0",
    ]);

    // History prepare/focus on a row without a point.
    await expect(mocks.history.prepare(3, "名前")).resolves.toEqual({
      ok: false,
      code: "no_point",
    });
    expect(mocks.history.focusMap(3)).toEqual({ ok: false, code: "no_point" });
    expect(mocks.history.focusMap(1)).toEqual({ ok: true });
    expect(document.activeElement).toBe(all[0].get("a").element);
  });

  it("hides management UI and lookups while signed out, then syncs tools on auth changes", async () => {
    const { store, wrapper } = setup({
      authMode: "none",
      events: [ev(), ev({ place: "no-coords", latitude: undefined, longitude: undefined })],
    });
    await flushPromises();
    expect(wrapper.find("form").exists()).toBe(false);
    expect(wrapper.findAll("tbody button")).toHaveLength(0);
    expect(rows(wrapper)[0].find("a").exists()).toBe(true);
    expect(cells(rows(wrapper)[0])[3]).toBe("-");
    expect(wrapper.text()).not.toContain("丸めた概略座標を");
    expect(mocks.lookupPlace).not.toHaveBeenCalled();
    expect(mocks.registerHistoryTools).not.toHaveBeenCalled();
    expect(mocks.history).toBeNull();

    // Signing in registers the history tools and shows the form; the
    // address lookup is not re-run, so preparing leaves the name blank.
    store.authMode = "owner";
    await nextTick();
    expect(mocks.registerHistoryTools).toHaveBeenCalledTimes(1);
    expect(wrapper.find("form").exists()).toBe(true);
    await rows(wrapper)[0].get("button").trigger("click");
    await flushPromises();
    expect(inputs(wrapper).map((input) => input.element.value)).toEqual([
      "",
      "10.1234",
      "20.5678",
    ]);

    // Owner -> share keeps management enabled: lookups are cleared by
    // the authMode watch but tools are not re-registered.
    mocks.clearLookupCache.mockClear();
    store.authMode = "share";
    await nextTick();
    expect(mocks.clearLookupCache).toHaveBeenCalled();
    expect(mocks.registerHistoryTools).toHaveBeenCalledTimes(1);
    expect(wrapper.find("form").exists()).toBe(true);

    // Signing out aborts the tools and hides the form; signing back in
    // re-registers (previous handle was nulled).
    store.authMode = "none";
    await nextTick();
    expect(mocks.toolControllers[0].abort).toHaveBeenCalledTimes(1);
    expect(wrapper.find("form").exists()).toBe(false);
    store.authMode = "owner";
    await nextTick();
    expect(mocks.registerHistoryTools).toHaveBeenCalledTimes(2);
    expect(wrapper.find("form").exists()).toBe(true);
  });

  it("does not register history tools while the endpoint is misconfigured", async () => {
    const { store, wrapper } = setup({
      endpointError: "dummy endpoint error",
      events: [ev()],
    });
    await flushPromises();
    expect(wrapper.find("form").exists()).toBe(true);
    expect(mocks.registerHistoryTools).not.toHaveBeenCalled();

    store.endpointError = "";
    store.authMode = "none";
    await nextTick();
    store.authMode = "owner";
    await nextTick();
    expect(mocks.registerHistoryTools).toHaveBeenCalledTimes(1);
  });

  it("shows loading, failure with retry, then the empty state", async () => {
    const pending = deferred();
    const { store, wrapper } = setup({ listImpl: () => pending.promise });
    await nextTick();
    expect(wrapper.text()).toContain("読み込み中…");
    expect(wrapper.get("section").attributes("aria-busy")).toBe("true");
    expect(mocks.history.list()).toEqual({ ok: false, code: "not_loaded" });
    await expect(mocks.history.prepare(1, "名前")).resolves.toEqual({
      ok: false,
      code: "no_point",
    });
    expect(mocks.history.focusMap(1)).toEqual({ ok: false, code: "no_point" });

    pending.resolve(null);
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain(
      "イベント履歴を取得できませんでした。",
    );
    expect(wrapper.text()).not.toContain("丸めた概略座標を");
    expect(mocks.history.list()).toEqual({ ok: false, code: "not_loaded" });

    store.listEvents.mockImplementationOnce(async () => []);
    const retry = wrapper
      .findAll("button")
      .find((button) => button.text() === "再試行");
    await retry.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("イベントはまだありません。");
    expect(mocks.history.list()).toEqual({ ok: true, rows: [] });
  });

  it("caps the history list at 50 rows and validates prepare/focus arguments", async () => {
    const events = Array.from({ length: 51 }, (_, i) => ev({ place: `p${i}` }));
    const { wrapper } = setup({ events });
    await flushPromises();
    // All rows share one coarse point: a single lookup.
    expect(mocks.lookupPlace).toHaveBeenCalledTimes(1);

    const list = mocks.history.list();
    expect(list.rows).toHaveLength(50);
    expect(list.rows[49]).toEqual({
      row: 50,
      place: "p49",
      source: null,
      hasMap: true,
    });

    for (const label of [undefined, null, 42, "   ", "x".repeat(41)]) {
      await expect(mocks.history.prepare(1, label)).resolves.toEqual({
        ok: false,
        code: "invalid_name",
      });
    }
    for (const row of [0, -1, 1.5, "1", 999]) {
      await expect(mocks.history.prepare(row, "名前")).resolves.toEqual({
        ok: false,
        code: "no_point",
      });
      expect(mocks.history.focusMap(row)).toEqual({
        ok: false,
        code: "no_point",
      });
    }
    expect(mocks.history.focusMap(1)).toEqual({ ok: true });
    expect(document.activeElement).toBe(rows(wrapper)[0].get("a").element);

    await expect(mocks.history.prepare(2, "  ダミー名  ")).resolves.toEqual({
      ok: true,
      confirmationRequired: true,
    });
    expect(inputs(wrapper).map((input) => input.element.value)).toEqual([
      "ダミー名",
      "10.1234",
      "20.5678",
    ]);
    expect(document.activeElement).toBe(inputs(wrapper)[0].element);
  });

  it("validates empty coordinates and reports each save status", async () => {
    let loads = 0;
    const { store, wrapper } = setup({
      listImpl: async () =>
        ++loads === 1 ? [ev()] : [ev({ place: "after-save" })],
    });
    await flushPromises();

    // Latitude empty, then longitude empty, then both empty.
    await fillForm(wrapper, { lat: "", lon: "20" });
    await submitForm(wrapper);
    expect(wrapper.get('form p[role="alert"]').text()).toContain(
      "地点名と緯度・経度を確認してください。",
    );
    await fillForm(wrapper, { lat: "10", lon: "" });
    await submitForm(wrapper);
    expect(wrapper.get('form p[role="alert"]').text()).toContain(
      "地点名と緯度・経度を確認してください。",
    );
    await fillForm(wrapper, { lat: "", lon: "" });
    await submitForm(wrapper);
    expect(store.registerHistoryPlace).not.toHaveBeenCalled();

    // Known non-saved status keeps the fields and shows its message.
    store.registerHistoryPlace.mockResolvedValueOnce("duplicate_name");
    await fillForm(wrapper, { name: "  ダミー地点  ", lat: "10", lon: "20" });
    await submitForm(wrapper);
    expect(store.registerHistoryPlace).toHaveBeenCalledWith({
      name: "ダミー地点",
      latitude: 10,
      longitude: 20,
    });
    expect(wrapper.get('form p[role="alert"]').text()).toContain(
      "同じ名前の地点が別の座標で登録済みです。",
    );
    expect(inputs(wrapper)[0].element.value).toBe("  ダミー地点  ");

    // Unknown status falls back to the unavailable message.
    store.registerHistoryPlace.mockResolvedValueOnce("mystery");
    await submitForm(wrapper);
    expect(wrapper.get('form p[role="alert"]').text()).toContain(
      "地点を登録できませんでした。",
    );

    // Preparing a point clears the previous status.
    await rows(wrapper)[0].get("button").trigger("click");
    await flushPromises();
    expect(wrapper.find("form p[role]").exists()).toBe(false);

    // Saved: fields cleared, status role, and the list reloads.
    store.registerHistoryPlace.mockResolvedValueOnce("place_limit");
    await submitForm(wrapper);
    expect(wrapper.get('form p[role="alert"]').text()).toContain(
      "登録できる地点は40件までです。",
    );
    await submitForm(wrapper); // base mock returns "saved"
    expect(wrapper.get('form p[role="status"]').text()).toContain(
      "地点を登録しました。",
    );
    expect(inputs(wrapper).map((input) => input.element.value)).toEqual([
      "",
      "",
      "",
    ]);
    expect(store.listEvents).toHaveBeenCalledTimes(2);
    expect(cells(rows(wrapper)[0])[2]).toBe("after-save");
  });

  it("blocks duplicate saves and prepares while a save is in flight", async () => {
    const pending = deferred();
    const { store, wrapper } = setup({
      events: [ev()],
      registerImpl: () => pending.promise,
    });
    await flushPromises();
    await fillForm(wrapper);
    await wrapper.get("form").trigger("submit");
    await nextTick();
    for (const input of inputs(wrapper)) {
      expect(input.attributes("disabled")).toBeDefined();
    }
    expect(
      wrapper.get('form button[type="submit"]').attributes("disabled"),
    ).toBeDefined();
    expect(rows(wrapper)[0].get("button").attributes("disabled")).toBeDefined();

    // A second submit and a history prepare are both refused.
    wrapper
      .get("form")
      .element.dispatchEvent(new Event("submit", { cancelable: true }));
    await expect(mocks.history.prepare(1, "名前")).resolves.toEqual({
      ok: false,
      code: "no_point",
    });
    expect(store.registerHistoryPlace).toHaveBeenCalledTimes(1);

    pending.resolve("busy");
    await flushPromises();
    expect(wrapper.get('form p[role="alert"]').text()).toContain(
      "処理中です。少し待ってからやり直してください。",
    );
  });

  it("refuses saves and prepares after signing out", async () => {
    const { store, wrapper } = setup({ events: [ev()] });
    await flushPromises();
    await fillForm(wrapper);
    const form = wrapper.get("form").element;
    const history = mocks.history;
    store.authMode = "none";
    // Dispatch before the re-render removes the form.
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushPromises();
    expect(store.registerHistoryPlace).not.toHaveBeenCalled();
    await expect(history.prepare(1, "名前")).resolves.toEqual({
      ok: false,
      code: "no_point",
    });
  });

  it("drops the save result when auth is lost during registration", async () => {
    let storeRef;
    const { store, wrapper } = setup({
      events: [ev()],
      registerImpl: async () => {
        storeRef.authMode = "none";
        return "saved";
      },
    });
    storeRef = store;
    await flushPromises();
    await fillForm(wrapper);
    await submitForm(wrapper);
    expect(wrapper.find("form").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("地点を登録しました。");
    expect(store.listEvents).toHaveBeenCalledTimes(1);
  });

  it("shows the loading address, deduplicates points and handles empty results", async () => {
    const pending = [];
    const { wrapper } = setup({
      events: [
        ev(),
        ev({ place: "same-point", latitude: 10.12349, longitude: 20.56781 }),
        ev({ place: "second", latitude: 11, longitude: 21 }),
      ],
      lookupImpl: (point, signal) => {
        const d = deferred();
        pending.push({ point, signal, ...d });
        return d.promise;
      },
    });
    await flushPromises();
    expect(pending).toHaveLength(2);
    expect(cells(rows(wrapper)[0])[3]).toBe("確認中…");
    expect(cells(rows(wrapper)[2])[3]).toBe("確認中…");

    pending[0].resolve("ダミー町");
    pending[1].resolve("");
    await flushPromises();
    expect(cells(rows(wrapper)[0])[3]).toBe("ダミー町");
    expect(cells(rows(wrapper)[1])[3]).toBe("ダミー町");
    expect(cells(rows(wrapper)[2])[3]).toBe("-");
  });

  it("shows a dash when the address lookup fails", async () => {
    const { wrapper } = setup({
      events: [ev()],
      lookupImpl: async () => {
        throw new Error("dummy lookup failure");
      },
    });
    await flushPromises();
    expect(cells(rows(wrapper)[0])[3]).toBe("-");
  });

  it("runs at most four address lookups at once", async () => {
    const pending = [];
    const events = [10, 11, 12, 13, 14, 15].map((lat) =>
      ev({ place: `p${lat}`, latitude: lat, longitude: 20 }),
    );
    const { wrapper } = setup({
      events,
      lookupImpl: (point, signal) => {
        const d = deferred();
        pending.push({ point, signal, ...d });
        return d.promise;
      },
    });
    await flushPromises();
    expect(pending.map((call) => call.point.lat)).toEqual([
      "10.000",
      "11.000",
      "12.000",
      "13.000",
    ]);
    pending[0].resolve("町10");
    await flushPromises();
    expect(pending).toHaveLength(5);
    expect(pending[4].point.lat).toBe("14.000");
    pending[1].resolve("町11");
    await flushPromises();
    expect(pending).toHaveLength(6);
    for (const call of pending.slice(2)) call.resolve(`町${call.point.lat}`);
    await flushPromises();
    expect(cells(rows(wrapper)[0])[3]).toBe("町10");
    expect(cells(rows(wrapper)[5])[3]).toBe("町15.000");
  });

  it("skips cached points and ignores stale lookup results after a reload", async () => {
    const pending = [];
    const events = [10, 11, 12, 13, 14, 15].map((lat) =>
      ev({ place: `p${lat}`, latitude: lat, longitude: 20 }),
    );
    const { wrapper } = setup({
      events,
      lookupImpl: (point, signal) => {
        const d = deferred();
        pending.push({ point, signal, ...d });
        return d.promise;
      },
    });
    await flushPromises();
    expect(pending).toHaveLength(4); // queue holds 14, 15

    // Saving reloads the list: old lookups are aborted and replaced.
    await fillForm(wrapper);
    await submitForm(wrapper);
    expect(pending).toHaveLength(8);
    expect(pending.slice(0, 4).every((call) => call.signal.aborted)).toBe(true);

    // The new workers finish every point, including the queued ones.
    for (const call of pending.slice(4, 8)) call.resolve(`新町${call.point.lat}`);
    await flushPromises();
    expect(pending).toHaveLength(10);
    pending[8].resolve("新町14.000");
    pending[9].resolve("新町15.000");
    await flushPromises();

    // Stale workers now resolve: their results are ignored and the
    // queued points are skipped because the names are already cached.
    for (const call of pending.slice(0, 4)) call.resolve("古い町");
    await flushPromises();
    expect(pending).toHaveLength(10);
    expect(wrapper.text()).not.toContain("古い町");
    expect(cells(rows(wrapper)[4])[3]).toBe("新町14.000");
    expect(cells(rows(wrapper)[5])[3]).toBe("新町15.000");
  });

  it("skips points another worker is fetching and ignores stale failures", async () => {
    const pending = [];
    const events = [10, 11, 12, 13, 14].map((lat) =>
      ev({ place: `p${lat}`, latitude: lat, longitude: 20 }),
    );
    const { wrapper } = setup({
      events,
      lookupImpl: (point, signal) => {
        const d = deferred();
        pending.push({ point, signal, ...d });
        return d.promise;
      },
    });
    await flushPromises();
    expect(pending).toHaveLength(4); // queue holds 14

    await fillForm(wrapper);
    await submitForm(wrapper);
    expect(pending).toHaveLength(8);

    // One new worker finishes and picks up the queued point.
    pending[4].resolve("新町10.000");
    await flushPromises();
    expect(pending).toHaveLength(9);
    expect(pending[8].point.lat).toBe("14.000");

    // A stale worker fails, then reaches the queued point and skips it
    // because the new worker already holds its controller.
    pending[0].reject(new Error("stale failure"));
    await flushPromises();
    expect(pending).toHaveLength(9);

    for (const call of pending.slice(5)) call.resolve(`新町${call.point.lat}`);
    for (const call of pending.slice(1, 4)) call.resolve("古い町");
    await flushPromises();
    expect(wrapper.text()).not.toContain("古い町");
    expect(cells(rows(wrapper)[4])[3]).toBe("新町14.000");
  });

  it("aborts a lookup after the timeout and discards its late result", async () => {
    vi.useFakeTimers();
    const pending = deferred();
    let signal;
    const { wrapper } = setup({
      events: [ev()],
      lookupImpl: (point, lookupSignal) => {
        signal = lookupSignal;
        return pending.promise;
      },
    });
    await microTick();
    expect(cells(rows(wrapper)[0])[3]).toBe("確認中…");
    vi.advanceTimersByTime(3499);
    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    pending.resolve("遅い町");
    await microTick();
    expect(cells(rows(wrapper)[0])[3]).toBe("-");
    expect(wrapper.text()).not.toContain("遅い町");
  });

  it("clears the lookup timer when the lookup finishes in time", async () => {
    vi.useFakeTimers();
    const pending = deferred();
    let signal;
    const { wrapper } = setup({
      events: [ev()],
      lookupImpl: (point, lookupSignal) => {
        signal = lookupSignal;
        return pending.promise;
      },
    });
    await microTick();
    pending.resolve("ダミー町");
    await microTick();
    expect(cells(rows(wrapper)[0])[3]).toBe("ダミー町");
    vi.advanceTimersByTime(10000);
    expect(signal.aborted).toBe(false);
  });

  it("clears in-flight lookups when the auth mode changes", async () => {
    const pending = deferred();
    let signal;
    const { store, wrapper } = setup({
      events: [ev()],
      lookupImpl: (point, lookupSignal) => {
        signal = lookupSignal;
        return pending.promise;
      },
    });
    await flushPromises();
    expect(cells(rows(wrapper)[0])[3]).toBe("確認中…");

    store.authMode = "share";
    await nextTick();
    expect(signal.aborted).toBe(true);
    expect(mocks.clearLookupCache).toHaveBeenCalled();
    expect(cells(rows(wrapper)[0])[3]).toBe("-");

    pending.resolve("ダミー町");
    await flushPromises();
    expect(cells(rows(wrapper)[0])[3]).toBe("-");
  });

  it("ignores a stale list response that resolves after a newer load", async () => {
    const first = deferred();
    let loads = 0;
    const { wrapper } = setup({
      listImpl: () =>
        ++loads === 1
          ? first.promise
          : Promise.resolve([ev({ place: "second-load" })]),
    });
    await nextTick();
    expect(wrapper.text()).toContain("読み込み中…");

    // Saving a place triggers the second load while the first is pending.
    await fillForm(wrapper);
    await submitForm(wrapper);
    expect(cells(rows(wrapper)[0])[2]).toBe("second-load");

    first.resolve([ev({ place: "first-load" })]);
    await flushPromises();
    expect(cells(rows(wrapper)[0])[2]).toBe("second-load");
  });

  it("hides history on pagehide, reloads only on persisted pageshow, and unregisters on unmount", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload, href: "http://localhost/presence/list" });
    const pending = deferred();
    let signal;
    const { wrapper } = setup({
      events: [ev()],
      lookupImpl: (point, lookupSignal) => {
        signal = lookupSignal;
        return pending.promise;
      },
    });
    await flushPromises();
    await fillForm(wrapper);
    expect(rows(wrapper)).toHaveLength(1);

    window.dispatchEvent(new Event("pagehide"));
    await nextTick();
    expect(wrapper.text()).toContain("読み込み中…");
    expect(wrapper.find("table").exists()).toBe(false);
    expect(inputs(wrapper).map((input) => input.element.value)).toEqual([
      "",
      "",
      "",
    ]);
    expect(signal.aborted).toBe(true);
    expect(mocks.toolControllers[0].abort).toHaveBeenCalledTimes(1);
    expect(mocks.clearLookupCache).toHaveBeenCalled();

    pending.resolve("ダミー町");
    await flushPromises();
    expect(wrapper.find("table").exists()).toBe(false);

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(reload).not.toHaveBeenCalled();
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(reload).toHaveBeenCalledTimes(1);

    wrapper.unmount();
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("discards a list response that arrives after pagehide", async () => {
    const pending = deferred();
    const { wrapper } = setup({ listImpl: () => pending.promise });
    await nextTick();
    window.dispatchEvent(new Event("pagehide"));
    pending.resolve([ev()]);
    await flushPromises();
    expect(wrapper.text()).toContain("読み込み中…");
    expect(wrapper.find("table").exists()).toBe(false);
    expect(mocks.history.list()).toEqual({ ok: false, code: "not_loaded" });
  });

  it("drops map links for rows removed by a reload", async () => {
    let loads = 0;
    const { wrapper } = setup({
      listImpl: async () =>
        ++loads === 1
          ? [ev({ place: "one" }), ev({ place: "two", latitude: 11, longitude: 21 })]
          : [ev({ place: "only" })],
    });
    await flushPromises();
    expect(mocks.history.focusMap(2)).toEqual({ ok: true });

    await fillForm(wrapper);
    await submitForm(wrapper);
    expect(rows(wrapper)).toHaveLength(1);
    expect(mocks.history.focusMap(2)).toEqual({ ok: false, code: "no_point" });
    expect(mocks.history.focusMap(1)).toEqual({ ok: true });
    expect(document.activeElement).toBe(rows(wrapper)[0].get("a").element);
  });
});
