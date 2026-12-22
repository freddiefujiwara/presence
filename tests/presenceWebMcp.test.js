import { describe, expect, it, vi } from "vitest";
import { presenceTools, registerPresenceTools } from "../src/webmcp.js";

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
