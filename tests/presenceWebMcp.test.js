import { describe, expect, it, vi } from "vitest";
import { presenceTools, registerHistoryTools, registerPresenceTools } from "../src/webmcp.js";

const fields = {
  from: "sender@example.test",
  to: "recipient@example.test",
  subject: "Presence-Location: <new request>",
  body: "Dummy request: send one email and record one approximate location.",
};

function harness({ auth = true, open = false, confirm = true } = {}) {
  const store = {
    isAuthenticated: auth,
    endpointError: "",
    gasBusy: false,
    draft: null,
    sendGeneration: 0,
    phase: "ready",
    code: "",
    locationText: "",
    detailText: "",
    reception: {
      active: open, expiresAt: open ? new Date(Date.now() + 60000).toISOString() : "",
      remainingSec: open ? 60 : 0, durationMinutes: 15,
    },
  };
  store.openReception = vi.fn(async () => {
    store.reception.active = true;
    store.reception.expiresAt = new Date(Date.now() + 60000).toISOString();
    store.reception.remainingSec = 60;
  });
  store.closeReception = vi.fn(async () => { store.reception.active = false; });
  store.requestDraft = vi.fn(async () => { store.draft = { ...fields }; });
  store.cancelDraft = vi.fn(() => { store.draft = null; });
  store.sendDraft = vi.fn(async () => {
    store.draft = null;
    store.sendGeneration += 1;
    store.phase = "waiting";
    store.gasBusy = true;
  });
  const scope = { confirm: vi.fn(() => confirm), crypto: { randomUUID: () => "test-draft" } };
  const list = presenceTools(store, scope);
  return {
    store, scope, list,
    call: (name, input, context) => list.find((tool) => tool.name === "presence_" + name).execute(input, context),
  };
}

describe("Presence WebMCP", () => {
  it("fails closed without an authenticated Presence view, across reads and writes", async () => {
    const { list, store } = harness({ auth: false });
    for (const tool of list) expect(await tool.execute()).toEqual({ ok: false, code: "not_signed_in" });
    expect(store.openReception).not.toHaveBeenCalled();
    expect(store.sendDraft).not.toHaveBeenCalled();
  });

  it("opens an allowed duration without a draft or send; closing changes reception only", async () => {
    const { call, store } = harness();
    expect((await call("open", { minutes: 45 })).code).toBe("invalid_duration");
    expect((await call("open", { minutes: 15 })).receptionActive).toBe(true);
    expect((await call("open", { minutes: 120 })).code).toBe("already_open");
    expect(store.openReception).toHaveBeenCalledTimes(1);
    expect(store.requestDraft).not.toHaveBeenCalled();
    expect(store.sendDraft).not.toHaveBeenCalled();
    expect((await call("close")).receptionActive).toBe(false);
    expect(store.closeReception).toHaveBeenCalledTimes(1);
  });

  it("reports the GAS-confirmed repeat state in status", async () => {
    const { call, store } = harness({ open: true });
    store.reception.repeat = true;
    store.reception.repeatCode = "repeat_halted";
    store.stopUnconfirmed = true;
    expect(await call("status")).toMatchObject({
      receptionActive: true,
      repeat: true,
      repeatCode: "repeat_halted",
      stopUnconfirmed: true,
    });
  });

  it("does not prepare when reception is closed", async () => {
    const { call, store } = harness();
    expect((await call("prepare")).code).toBe("not_armed");
    expect(store.requestDraft).not.toHaveBeenCalled();
  });

  it("binds one send to an exact draft, confirms once and returns only the matching visible result", async () => {
    const { call, scope, store } = harness({ open: true });
    const { draftId, draft } = await call("prepare");
    expect(draft).toEqual(fields);
    expect(store.sendDraft).not.toHaveBeenCalled();
    expect((await call("send", { draftId: "wrong" })).code).toBe("stale_draft");
    expect(scope.confirm).not.toHaveBeenCalled();
    expect((await call("send", { draftId })).phase).toBe("sending");
    expect(scope.confirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(fields.body));
    await call("send", { draftId });
    expect(store.sendDraft).toHaveBeenCalledTimes(1);

    expect((await call("result", { draftId })).phase).toBe("waiting");
    store.phase = "received";
    store.locationText = "Synthetic location";
    store.detailText = "Synthetic timestamp";
    expect(await call("status")).not.toHaveProperty("location");
    expect((await call("result", { draftId: "wrong" })).code).toBe("unknown_request");
    expect(await call("result", { draftId })).toMatchObject({ location: "Synthetic location", capturedAt: "Synthetic timestamp" });
    store.locationText = "";
    expect((await call("result", { draftId })).code).toBe("result_no_longer_visible");
    store.sendGeneration += 1;
    expect((await call("result", { draftId })).code).toBe("unknown_request");
  });

  it("rejects draft swaps and content mutations, even between confirmation and send", async () => {
    const { call, scope, store } = harness({ open: true });
    const { draftId } = await call("prepare");
    scope.confirm.mockImplementationOnce(() => {
      store.draft = { ...fields, to: "wrong@example.test" };
      return true;
    });
    expect((await call("send", { draftId })).code).toBe("stale_draft");
    expect(store.sendDraft).not.toHaveBeenCalled();
  });

  it("does not trust a caller claiming approval and does not send if native confirmation is absent, declined or cancelled", async () => {
    const { call, scope, store } = harness({ open: true, confirm: false });
    const { draftId } = await call("prepare");
    expect((await call("send", { draftId }, { signal: AbortSignal.abort() })).code).toBe("cancelled");
    expect((await call("send", { draftId, approved: true })).code).toBe("declined");
    expect(store.cancelDraft).toHaveBeenCalledTimes(1);
    const next = await call("prepare");
    scope.confirm = undefined;
    expect((await call("send", { draftId: next.draftId })).code).toBe("confirmation_unavailable");
    expect(store.sendDraft).not.toHaveBeenCalled();
  });

  it("does not send if the reception expires during confirmation", async () => {
    const { call, scope, store } = harness({ open: true });
    const { draftId } = await call("prepare");
    scope.confirm.mockImplementationOnce(() => {
      store.reception.expiresAt = new Date(Date.now() - 1000).toISOString();
      return true;
    });
    expect((await call("send", { draftId })).code).toBe("not_armed");
    expect(store.sendDraft).not.toHaveBeenCalled();
  });

  it("can await the existing store result without sending or adding requests", async () => {
    const { call, store } = harness({ open: true });
    const { draftId } = await call("prepare");
    await call("send", { draftId });
    const unsubscribe = vi.fn();
    let notify;
    store.$subscribe = vi.fn((fn) => {
      notify = fn;
      return unsubscribe;
    });
    const result = call("result", { draftId, waitMs: 1000 });
    expect(store.$subscribe).toHaveBeenCalledTimes(1);
    store.phase = "received";
    store.locationText = "Synthetic location";
    notify();
    expect(await result).toMatchObject({ location: "Synthetic location" });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(store.sendDraft).toHaveBeenCalledTimes(1);
  });

  it("registers and unregisters without requiring WebMCP support or cross-origin exposure", async () => {
    const { store, scope } = harness();
    expect(registerPresenceTools(store, {})).toBeNull();
    const registerTool = vi.fn();
    const controller = registerPresenceTools(store, { ...scope, document: { modelContext: { registerTool } } });
    expect(registerTool).toHaveBeenCalledTimes(6);
    const [first, options] = registerTool.mock.calls[0];
    expect(options).toEqual({ signal: controller.signal });
    controller.abort();
    expect((await first.execute()).code).toBe("not_signed_in");
  });
});

const callFrom = (list) => (name, input, context) =>
  list.find((tool) => tool.name === "presence_" + name).execute(input, context);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Presence WebMCP coverage of error and edge branches", () => {
  it("uses default scope/isCurrent, status fallbacks, endpoint errors and maps exceptions to unavailable", async () => {
    const { store } = harness({ open: true });
    store.reception.message = "Dummy message";
    store.reception.repeatCode = null;
    store.statusText = "Dummy fallback";
    const list = presenceTools(store);
    expect(await callFrom(list)("status")).toMatchObject({
      message: "Dummy message", repeatCode: "", repeat: false, stopUnconfirmed: false,
    });
    store.reception.message = "";
    expect((await callFrom(list)("status")).message).toBe("Dummy fallback");
    expect(registerPresenceTools(store)).toBeNull();
    expect(registerHistoryTools(store, { list: vi.fn(), prepare: vi.fn(), focusMap: vi.fn() })).toBeNull();

    const h = harness();
    h.store.endpointError = "dummy endpoint error";
    expect(await h.call("status")).toEqual({ ok: false, code: "not_signed_in" });
    h.store.endpointError = "";
    const notCurrent = callFrom(presenceTools(h.store, h.scope, () => false));
    expect(await notCurrent("status")).toEqual({ ok: false, code: "not_signed_in" });
    // Bare signal (not an options bag), already aborted.
    expect(await h.call("status", {}, AbortSignal.abort())).toEqual({ ok: false, code: "cancelled" });
    h.store.openReception.mockRejectedValueOnce(new Error("dummy failure"));
    expect(await h.call("open", { minutes: 15 })).toEqual({ ok: false, code: "unavailable" });

    const h2 = harness({ open: true });
    const { draftId } = await h2.call("prepare");
    h2.scope.confirm.mockImplementationOnce(() => { throw new Error("dummy confirm failure"); });
    expect(await h2.call("send", { draftId })).toEqual({ ok: false, code: "unavailable" });
    expect(h2.store.sendDraft).not.toHaveBeenCalled();
  });

  it("open: busy variants, failure codes, auth/isCurrent loss, expired reception can reopen", async () => {
    for (const setup of [
      (s) => { s.gasBusy = true; },
      (s) => { s.draft = { ...fields }; },
      (s) => { s.phase = "checking"; },
    ]) {
      const h = harness();
      setup(h.store);
      expect(await h.call("open", { minutes: 15 })).toEqual({ ok: false, code: "busy" });
      expect(h.store.openReception).not.toHaveBeenCalled();
    }
    const failed = harness();
    failed.store.openReception.mockImplementation(async () => {});
    failed.store.reception.code = "open_failed_dummy";
    expect(await failed.call("open", { minutes: 15 })).toEqual({ ok: false, code: "open_failed_dummy" });
    failed.store.reception.code = "";
    expect(await failed.call("open", { minutes: 15 })).toEqual({ ok: false, code: "unavailable" });

    const authLoss = harness();
    authLoss.store.openReception.mockImplementation(async () => { authLoss.store.isAuthenticated = false; });
    expect(await authLoss.call("open", { minutes: 15 })).toEqual({ ok: false, code: "not_signed_in" });

    const h = harness();
    let current = true;
    const call = callFrom(presenceTools(h.store, h.scope, () => current));
    h.store.openReception.mockImplementation(async () => { current = false; });
    expect(await call("open", { minutes: 15 })).toEqual({ ok: false, code: "not_signed_in" });

    const expired = harness({ open: true });
    expired.store.reception.expiresAt = new Date(Date.now() - 1000).toISOString();
    expect((await expired.call("open", { minutes: 30 })).receptionActive).toBe(true);
  });

  it("close: busy variants, still-active codes, auth/isCurrent loss during close", async () => {
    for (const setup of [
      (s) => { s.gasBusy = true; },
      (s) => { s.draft = { ...fields }; },
    ]) {
      const h = harness({ open: true });
      setup(h.store);
      expect(await h.call("close")).toEqual({ ok: false, code: "busy" });
      expect(h.store.closeReception).not.toHaveBeenCalled();
    }
    const still = harness({ open: true });
    still.store.closeReception.mockImplementation(async () => {});
    still.store.reception.code = "close_failed_dummy";
    expect(await still.call("close")).toEqual({ ok: false, code: "close_failed_dummy" });
    still.store.reception.code = "";
    expect(await still.call("close")).toEqual({ ok: false, code: "not_closed" });

    const authLoss = harness({ open: true });
    authLoss.store.closeReception.mockImplementation(async () => { authLoss.store.isAuthenticated = false; });
    expect(await authLoss.call("close")).toEqual({ ok: false, code: "not_signed_in" });

    const h = harness({ open: true });
    let current = true;
    const call = callFrom(presenceTools(h.store, h.scope, () => current));
    h.store.closeReception.mockImplementation(async () => { current = false; });
    expect(await call("close")).toEqual({ ok: false, code: "not_signed_in" });
  });

  it("close waits for the started send, then rechecks auth and busy state", async () => {
    // Completed send: close proceeds after awaiting it.
    const done = harness({ open: true });
    const { draftId } = await done.call("prepare");
    await done.call("send", { draftId });
    done.store.gasBusy = false;
    expect((await done.call("close")).receptionActive).toBe(false);
    // Generation moved on: close does not wait for the old send.
    const moved = harness({ open: true });
    const movedId = (await moved.call("prepare")).draftId;
    await moved.call("send", { draftId: movedId });
    moved.store.gasBusy = false;
    moved.store.sendGeneration += 1;
    expect((await moved.call("close")).receptionActive).toBe(false);
    // Failed send: close still proceeds.
    const failed = harness({ open: true });
    failed.store.sendDraft = vi.fn(() => {
      failed.store.sendGeneration += 1;
      failed.store.draft = null;
      return Promise.reject(new Error("dummy send failure"));
    });
    const failedId = (await failed.call("prepare")).draftId;
    expect((await failed.call("send", { draftId: failedId })).phase).toBe("sending");
    await tick();
    expect((await failed.call("close")).receptionActive).toBe(false);

    // Pending send: state changes while close waits.
    const variants = [
      { mutate: (h) => { h.store.gasBusy = true; }, code: "busy" },
      { mutate: (h) => { h.store.draft = { ...fields }; }, code: "busy" },
      { mutate: (h) => { h.store.isAuthenticated = false; }, code: "not_signed_in" },
    ];
    for (const { mutate, code } of variants) {
      const h = harness({ open: true });
      let resolveSend;
      h.store.sendDraft = vi.fn(() => {
        h.store.sendGeneration += 1;
        h.store.draft = null;
        h.store.phase = "waiting";
        return new Promise((resolve) => { resolveSend = resolve; });
      });
      const id = (await h.call("prepare")).draftId;
      await h.call("send", { draftId: id });
      const closing = h.call("close");
      mutate(h);
      resolveSend();
      expect(await closing).toEqual({ ok: false, code });
      expect(h.store.closeReception).not.toHaveBeenCalled();
    }
    // isCurrent flips while close waits.
    const h = harness({ open: true });
    let current = true;
    const call = callFrom(presenceTools(h.store, h.scope, () => current));
    let resolveSend;
    h.store.sendDraft = vi.fn(() => {
      h.store.sendGeneration += 1;
      h.store.draft = null;
      return new Promise((resolve) => { resolveSend = resolve; });
    });
    const id = (await call("prepare")).draftId;
    await call("send", { draftId: id });
    const closing = call("close");
    current = false;
    resolveSend();
    expect(await closing).toEqual({ ok: false, code: "not_signed_in" });
    expect(h.store.closeReception).not.toHaveBeenCalled();
  });

  it("prepare: busy variants, missing-draft codes, auth/isCurrent loss during request", async () => {
    for (const setup of [
      (s) => { s.gasBusy = true; },
      (s) => { s.draft = { ...fields }; },
      (s) => { s.locationText = "Synthetic location"; },
    ]) {
      const h = harness({ open: true });
      setup(h.store);
      expect(await h.call("prepare")).toEqual({ ok: false, code: "busy" });
      expect(h.store.requestDraft).not.toHaveBeenCalled();
    }
    const missing = harness({ open: true });
    missing.store.requestDraft.mockImplementation(async () => {});
    missing.store.code = "draft_failed_dummy";
    expect(await missing.call("prepare")).toEqual({ ok: false, code: "draft_failed_dummy" });
    missing.store.code = "";
    expect(await missing.call("prepare")).toEqual({ ok: false, code: "unavailable" });

    const authLoss = harness({ open: true });
    authLoss.store.requestDraft.mockImplementation(async () => {
      authLoss.store.draft = { ...fields };
      authLoss.store.isAuthenticated = false;
    });
    expect(await authLoss.call("prepare")).toEqual({ ok: false, code: "not_signed_in" });

    const h = harness({ open: true });
    let current = true;
    const call = callFrom(presenceTools(h.store, h.scope, () => current));
    h.store.requestDraft.mockImplementation(async () => {
      h.store.draft = { ...fields };
      current = false;
    });
    expect(await call("prepare")).toEqual({ ok: false, code: "not_signed_in" });
  });

  it("send: stale variants and not_armed before confirmation", async () => {
    const none = harness({ open: true });
    expect(await none.call("send", { draftId: "test-draft" })).toEqual({ ok: false, code: "stale_draft" });

    const removed = harness({ open: true });
    const removedId = (await removed.call("prepare")).draftId;
    removed.store.draft = null;
    expect(await removed.call("send", { draftId: removedId })).toEqual({ ok: false, code: "stale_draft" });

    const mutated = harness({ open: true });
    const mutatedId = (await mutated.call("prepare")).draftId;
    mutated.store.draft.body = "Dummy mutated body";
    expect(await mutated.call("send", { draftId: mutatedId })).toEqual({ ok: false, code: "stale_draft" });

    const disarmed = harness({ open: true });
    const disarmedId = (await disarmed.call("prepare")).draftId;
    disarmed.store.reception.active = false;
    expect(await disarmed.call("send", { draftId: disarmedId })).toEqual({ ok: false, code: "not_armed" });
    expect(disarmed.scope.confirm).not.toHaveBeenCalled();

    // Review expires (90s) while reception stays open.
    const h = harness({ open: true });
    const base = Date.now();
    h.store.reception.expiresAt = new Date(base + 600_000).toISOString();
    const spy = vi.spyOn(Date, "now").mockReturnValue(base);
    try {
      const id = (await h.call("prepare")).draftId;
      spy.mockReturnValue(base + 91_000);
      expect(await h.call("send", { draftId: id })).toEqual({ ok: false, code: "stale_draft" });
    } finally {
      spy.mockRestore();
    }
    expect(h.store.sendDraft).not.toHaveBeenCalled();
  });

  it("send: declined with changed draft, cancelled/auth/isCurrent/busy/expiry after confirmation", async () => {
    const declined = harness({ open: true });
    const declinedId = (await declined.call("prepare")).draftId;
    declined.scope.confirm.mockImplementationOnce(() => {
      declined.store.draft = { ...fields };
      return false;
    });
    expect(await declined.call("send", { draftId: declinedId })).toEqual({ ok: false, code: "declined" });
    expect(declined.store.cancelDraft).not.toHaveBeenCalled();

    const cancelled = harness({ open: true });
    const cancelledId = (await cancelled.call("prepare")).draftId;
    const controller = new AbortController();
    cancelled.scope.confirm.mockImplementationOnce(() => { controller.abort(); return true; });
    expect(await cancelled.call("send", { draftId: cancelledId }, { signal: controller.signal }))
      .toEqual({ ok: false, code: "cancelled" });
    expect(cancelled.store.sendDraft).not.toHaveBeenCalled();

    const authLoss = harness({ open: true });
    const authId = (await authLoss.call("prepare")).draftId;
    authLoss.scope.confirm.mockImplementationOnce(() => { authLoss.store.isAuthenticated = false; return true; });
    expect(await authLoss.call("send", { draftId: authId })).toEqual({ ok: false, code: "not_signed_in" });

    const h = harness({ open: true });
    let current = true;
    const call = callFrom(presenceTools(h.store, h.scope, () => current));
    const id = (await call("prepare")).draftId;
    h.scope.confirm.mockImplementationOnce(() => { current = false; return true; });
    expect(await call("send", { draftId: id })).toEqual({ ok: false, code: "not_signed_in" });

    const busy = harness({ open: true });
    const busyId = (await busy.call("prepare")).draftId;
    busy.scope.confirm.mockImplementationOnce(() => { busy.store.gasBusy = true; return true; });
    expect(await busy.call("send", { draftId: busyId })).toEqual({ ok: false, code: "stale_draft" });
    expect(busy.store.sendDraft).not.toHaveBeenCalled();

    const expiring = harness({ open: true });
    const base = Date.now();
    expiring.store.reception.expiresAt = new Date(base + 600_000).toISOString();
    const spy = vi.spyOn(Date, "now").mockReturnValue(base);
    try {
      const expId = (await expiring.call("prepare")).draftId;
      expiring.scope.confirm.mockImplementationOnce(() => { spy.mockReturnValue(base + 91_000); return true; });
      expect(await expiring.call("send", { draftId: expId })).toEqual({ ok: false, code: "stale_draft" });
    } finally {
      spy.mockRestore();
    }
    expect(expiring.store.sendDraft).not.toHaveBeenCalled();
  });

  it("send: generation mismatch and failed send surface as unavailable", async () => {
    for (const makePending of [() => Promise.resolve(), () => Promise.reject(new Error("dummy mismatch failure"))]) {
      const h = harness({ open: true });
      h.store.sendDraft = vi.fn(() => { h.store.draft = null; return makePending(); });
      const id = (await h.call("prepare")).draftId;
      expect(await h.call("send", { draftId: id })).toEqual({ ok: false, code: "unavailable" });
      await tick();
    }
    const h = harness({ open: true });
    h.store.sendDraft = vi.fn(() => {
      h.store.sendGeneration += 1;
      h.store.draft = null;
      h.store.phase = "waiting";
      return Promise.reject(new Error("dummy send failure"));
    });
    const id = (await h.call("prepare")).draftId;
    expect((await h.call("send", { draftId: id })).phase).toBe("sending");
    await tick();
    h.store.$subscribe = vi.fn(() => vi.fn());
    expect(await h.call("result", { draftId: id, waitMs: 1000 })).toEqual({ ok: false, code: "unavailable" });
    expect(h.store.$subscribe).not.toHaveBeenCalled();
  });

  it("result: invalid waits, sending/other phases, early-return waits", async () => {
    const h = harness({ open: true });
    const id = (await h.call("prepare")).draftId;
    await h.call("send", { draftId: id });
    for (const waitMs of [-1, 45001, 1.5, "10", null]) {
      expect(await h.call("result", { draftId: id, waitMs })).toEqual({ ok: false, code: "invalid_wait" });
    }
    // No $subscribe on the store: wait returns early with current status.
    expect((await h.call("result", { draftId: id, waitMs: 1000 })).phase).toBe("waiting");
    h.store.phase = "sending";
    expect((await h.call("result", { draftId: id })).phase).toBe("sending");
    h.store.phase = "error";
    h.store.code = "result_failed_dummy";
    expect(await h.call("result", { draftId: id })).toEqual({ ok: false, code: "result_failed_dummy" });
    h.store.code = "";
    expect(await h.call("result", { draftId: id })).toEqual({ ok: false, code: "result_no_longer_visible" });
    // Already received: shouldWait is false, so no subscription happens.
    h.store.phase = "received";
    h.store.locationText = "Synthetic location";
    h.store.$subscribe = vi.fn(() => vi.fn());
    expect(await h.call("result", { draftId: id, waitMs: 1000 })).toMatchObject({ location: "Synthetic location" });
    expect(h.store.$subscribe).not.toHaveBeenCalled();
  });

  it("result wait: notify while waiting, timeout, signal without listeners", async () => {
    const h = harness({ open: true });
    const id = (await h.call("prepare")).draftId;
    await h.call("send", { draftId: id });
    const unsubscribe = vi.fn();
    let notify;
    h.store.$subscribe = vi.fn((fn) => { notify = fn; return unsubscribe; });
    const waiting = h.call("result", { draftId: id, waitMs: 1000 });
    notify(); // still waiting: keeps waiting
    h.store.phase = "received";
    h.store.locationText = "Synthetic location";
    notify();
    expect(await waiting).toMatchObject({ location: "Synthetic location" });
    expect(unsubscribe).toHaveBeenCalled();

    const timed = harness({ open: true });
    const timedId = (await timed.call("prepare")).draftId;
    await timed.call("send", { draftId: timedId });
    timed.store.$subscribe = vi.fn(() => undefined);
    expect((await timed.call("result", { draftId: timedId, waitMs: 5 })).phase).toBe("waiting");

    const fake = harness({ open: true });
    const fakeId = (await fake.call("prepare")).draftId;
    await fake.call("send", { draftId: fakeId });
    const fakeUnsubscribe = vi.fn();
    fake.store.$subscribe = vi.fn(() => fakeUnsubscribe);
    const fakeSignal = { aborted: false };
    expect((await fake.call("result", { draftId: fakeId, waitMs: 5 }, fakeSignal)).phase).toBe("waiting");
    expect(fakeUnsubscribe).toHaveBeenCalled();
  });

  it("result wait: abort during wait and state already changed at subscribe time", async () => {
    const h = harness({ open: true });
    const id = (await h.call("prepare")).draftId;
    await h.call("send", { draftId: id });
    const unsubscribe = vi.fn();
    h.store.$subscribe = vi.fn(() => unsubscribe);
    const controller = new AbortController();
    const waiting = h.call("result", { draftId: id, waitMs: 1000 }, { signal: controller.signal });
    controller.abort();
    expect(await waiting).toEqual({ ok: false, code: "cancelled" });
    expect(unsubscribe).toHaveBeenCalled();

    const abortedAtSubscribe = harness({ open: true });
    const abortedId = (await abortedAtSubscribe.call("prepare")).draftId;
    await abortedAtSubscribe.call("send", { draftId: abortedId });
    const controller2 = new AbortController();
    abortedAtSubscribe.store.$subscribe = vi.fn(() => { controller2.abort(); return vi.fn(); });
    expect(await abortedAtSubscribe.call("result", { draftId: abortedId, waitMs: 1000 }, controller2.signal))
      .toEqual({ ok: false, code: "cancelled" });

    const changed = harness({ open: true });
    const changedId = (await changed.call("prepare")).draftId;
    await changed.call("send", { draftId: changedId });
    changed.store.$subscribe = vi.fn(() => {
      changed.store.phase = "received";
      changed.store.locationText = "Synthetic location";
      return vi.fn();
    });
    expect(await changed.call("result", { draftId: changedId, waitMs: 1000 }))
      .toMatchObject({ location: "Synthetic location" });
  });

  it("result wait: auth/isCurrent loss, generation change and failure while waiting", async () => {
    const variants = [
      { mutate: (h) => { h.store.isAuthenticated = false; }, code: "not_signed_in" },
      { mutate: (h) => { h.store.sendGeneration += 1; }, code: "unknown_request" },
    ];
    for (const { mutate, code } of variants) {
      const h = harness({ open: true });
      const id = (await h.call("prepare")).draftId;
      await h.call("send", { draftId: id });
      let notify;
      h.store.$subscribe = vi.fn((fn) => { notify = fn; return vi.fn(); });
      const waiting = h.call("result", { draftId: id, waitMs: 1000 });
      mutate(h);
      notify();
      expect(await waiting).toEqual({ ok: false, code });
    }
    const h = harness({ open: true });
    let current = true;
    const call = callFrom(presenceTools(h.store, h.scope, () => current));
    const id = (await call("prepare")).draftId;
    await call("send", { draftId: id });
    let notify;
    h.store.$subscribe = vi.fn((fn) => { notify = fn; return vi.fn(); });
    const waiting = call("result", { draftId: id, waitMs: 1000 });
    current = false;
    notify();
    expect(await waiting).toEqual({ ok: false, code: "not_signed_in" });

    const failing = harness({ open: true });
    let rejectSend;
    failing.store.sendDraft = vi.fn(() => {
      failing.store.sendGeneration += 1;
      failing.store.draft = null;
      failing.store.phase = "waiting";
      return new Promise((resolve, reject) => { rejectSend = reject; });
    });
    const failingId = (await failing.call("prepare")).draftId;
    await failing.call("send", { draftId: failingId });
    let notifyFailing;
    failing.store.$subscribe = vi.fn((fn) => { notifyFailing = fn; return vi.fn(); });
    const waitingFailing = failing.call("result", { draftId: failingId, waitMs: 1000 });
    rejectSend(new Error("dummy send failure"));
    await tick();
    notifyFailing();
    expect(await waitingFailing).toEqual({ ok: false, code: "unavailable" });
  });

  it("history tools: execute, cancelled, not_signed_in variants and passthrough errors", async () => {
    const { store } = harness();
    const history = {
      list: vi.fn(() => ({ ok: true, places: [] })),
      prepare: vi.fn(() => ({ ok: true, prepared: true })),
      focusMap: vi.fn(() => ({ ok: true, focused: true })),
    };
    const registered = [];
    const registerTool = vi.fn((tool) => { registered.push(tool); });
    const controller = registerHistoryTools(store, history, { document: { modelContext: { registerTool } } });
    expect(controller).toBeInstanceOf(AbortController);
    expect(registered.map((tool) => tool.name)).toEqual([
      "presence_history_places", "presence_prepare_place_registration", "presence_focus_map_link",
    ]);
    expect(registered[0].annotations).toEqual({ readOnlyHint: true });
    expect(registered[1].annotations).toEqual({ readOnlyHint: false });
    expect(registered[0].execute()).toEqual({ ok: true, places: [] });
    expect(history.list).toHaveBeenCalledWith({});
    expect(registered[1].execute({ row: 2, name: "Dummy place" })).toEqual({ ok: true, prepared: true });
    expect(history.prepare).toHaveBeenCalledWith(2, "Dummy place");
    expect(registered[2].execute({ row: 3 })).toEqual({ ok: true, focused: true });
    expect(history.focusMap).toHaveBeenCalledWith(3);

    expect(registered[0].execute({}, { signal: AbortSignal.abort() })).toEqual({ ok: false, code: "cancelled" });
    expect(registered[0].execute({}, AbortSignal.abort())).toEqual({ ok: false, code: "cancelled" });
    store.isAuthenticated = false;
    expect(registered[0].execute()).toEqual({ ok: false, code: "not_signed_in" });
    store.isAuthenticated = true;
    store.endpointError = "dummy endpoint error";
    expect(registered[0].execute()).toEqual({ ok: false, code: "not_signed_in" });
    store.endpointError = "";
    history.list.mockImplementationOnce(() => { throw new Error("dummy history failure"); });
    expect(() => registered[0].execute()).toThrow("dummy history failure");
    controller.abort();
    expect(registered[0].execute()).toEqual({ ok: false, code: "not_signed_in" });
  });

  it("registration: navigator path, unusable contexts, sync throw and rejected registerTool", async () => {
    const { store, scope } = harness();
    const history = { list: vi.fn(), prepare: vi.fn(), focusMap: vi.fn() };
    // navigator.modelContext, with a document context that has no registerTool.
    const navRegister = vi.fn();
    const navController = registerHistoryTools(store, history, {
      document: { modelContext: {} },
      navigator: { modelContext: { registerTool: navRegister } },
    });
    expect(navController).toBeInstanceOf(AbortController);
    expect(navRegister).toHaveBeenCalledTimes(3);
    navController.abort();

    const presenceNavRegister = vi.fn();
    const presenceController = registerPresenceTools(store, {
      navigator: { modelContext: { registerTool: presenceNavRegister } },
    });
    expect(presenceController).toBeInstanceOf(AbortController);
    expect(presenceNavRegister).toHaveBeenCalledTimes(6);
    presenceController.abort();

    expect(registerHistoryTools(store, history, {})).toBeNull();
    expect(registerHistoryTools(store, history, { document: {}, navigator: {} })).toBeNull();
    expect(registerHistoryTools(store, history, {
      document: { modelContext: { registerTool: "not-a-function" } },
      navigator: { modelContext: null },
    })).toBeNull();

    // Synchronous throw on one tool does not stop the rest.
    let calls = 0;
    const throwing = vi.fn(() => {
      calls += 1;
      if (calls === 1) throw new Error("dummy register failure");
    });
    const throwController = registerPresenceTools(store, { ...scope, document: { modelContext: { registerTool: throwing } } });
    expect(throwController).toBeInstanceOf(AbortController);
    expect(throwing).toHaveBeenCalledTimes(6);
    throwController.abort();

    // Rejected and resolved registration promises are swallowed.
    const rejecting = vi.fn(() => Promise.reject(new Error("dummy async register failure")));
    const rejectController = registerHistoryTools(store, history, { document: { modelContext: { registerTool: rejecting } } });
    expect(rejectController).toBeInstanceOf(AbortController);
    await tick();
    rejectController.abort();
    const resolving = vi.fn(() => Promise.resolve());
    const resolveController = registerHistoryTools(store, history, { navigator: { modelContext: { registerTool: resolving } } });
    expect(resolveController).toBeInstanceOf(AbortController);
    await tick();
    resolveController.abort();
  });
});
