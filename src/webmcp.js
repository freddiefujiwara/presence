// Presence WebMCP shares the existing Pinia flow. It has no access to stored tokens
// and never registers outside the authenticated Presence view.
const emptySchema = { type: "object", properties: {}, additionalProperties: false };
const draftSchema = {
  type: "object",
  properties: { draftId: { type: "string", description: "ID returned by presence_prepare." } },
  required: ["draftId"],
  additionalProperties: false,
};
const error = (code) => ({ ok: false, code });
const available = (store) => store.isAuthenticated && !store.endpointError;
const receptionOpen = (store, now) =>
  store.reception.active && Date.parse(store.reception.expiresAt) > now();
const status = (store) => ({
  ok: true,
  phase: store.phase,
  code: store.code,
  receptionActive: store.reception.active,
  remainingSec: store.reception.remainingSec,
  repeat: store.reception.repeat === true,
  repeatCode: store.reception.repeatCode ?? "",
  stopUnconfirmed: store.stopUnconfirmed === true,
  message: store.reception.message || store.statusText,
});
const cleanDraft = ({ from, to, subject, body }) => ({ from, to, subject, body });
const equalDraft = (a, b) => a && b &&
  ["from", "to", "subject", "body"].every((key) => a[key] === b[key]);

// Observe the existing store poll. This does not issue another API call.
function waitForResultChange(store, shouldWait, waitMs, signal) {
  if (!waitMs || !shouldWait() || typeof store.$subscribe !== "function") return;

  return new Promise((resolve) => {
    let stop;
    const done = () => {
      clearTimeout(timer);
      stop?.();
      signal?.removeEventListener?.("abort", done);
      resolve();
    };
    const timer = setTimeout(done, waitMs);
    stop = store.$subscribe(() => {
      if (!shouldWait()) done();
    });
    signal?.addEventListener?.("abort", done, { once: true });
    if (signal?.aborted || !shouldWait()) done();
  });
}

export function presenceTools(store, scope = globalThis, isCurrent = () => true) {
  let review = null;
  let started = null;
  const now = () => Date.now();

  function tool(name, description, inputSchema, impl, annotations = {}) {
    return {
      name, description, inputSchema,
      annotations: { readOnlyHint: false, ...annotations },
      async execute(input = {}, context) {
        if (!isCurrent() || !available(store)) return error("not_signed_in");
        // Some implementations currently pass the signal alone, others an options bag.
        const signal = context?.signal ?? context;
        if (signal?.aborted) return error("cancelled");
        try {
          return await impl(input, signal);
        } catch {
          // Never serialize a store exception with possibly sensitive details.
          return error("unavailable");
        }
      },
    };
  }
  const readOnly = { readOnlyHint: true };
  const consequential = { consequentialHint: true };

  return [
    tool("presence_status", "Read current reception and request state, without coordinates.",
      emptySchema, () => status(store), readOnly),
    tool("presence_open", "Open reception for 15, 30, 60, 120 or 240 minutes only on explicit request. Does not send mail or acquire location.",
      {
        type: "object",
        properties: { minutes: { type: "integer", enum: [15, 30, 60, 120, 240] } },
        required: ["minutes"],
        additionalProperties: false,
      },
      async ({ minutes }) => {
        if (![15, 30, 60, 120, 240].includes(minutes)) return error("invalid_duration");
        if (store.gasBusy || store.draft || store.phase === "checking") return error("busy");
        if (receptionOpen(store, now)) return error("already_open");
        store.reception.durationMinutes = minutes;
        await store.openReception();
        if (!isCurrent() || !available(store)) return error("not_signed_in");
        return receptionOpen(store, now) ? status(store) : error(store.reception.code || "unavailable");
      }, consequential),
    tool("presence_close", "Close reception on explicit request. Does not send mail.",
      emptySchema, async () => {
        if (store.gasBusy || store.draft) return error("busy");
        if (started?.generation === store.sendGeneration) await started.done;
        if (!isCurrent() || !available(store)) return error("not_signed_in");
        if (store.gasBusy || store.draft) return error("busy");
        await store.closeReception();
        if (!isCurrent() || !available(store)) return error("not_signed_in");
        return store.reception.active ? error(store.reception.code || "not_closed") : status(store);
      }, consequential),
    tool("presence_prepare", "Prepare and display the exact mail draft for one explicit approximate-location request. Does not send.",
      emptySchema, async () => {
        if (store.gasBusy || store.draft || store.locationText) return error("busy");
        if (!receptionOpen(store, now)) return error("not_armed");
        await store.requestDraft();
        if (!isCurrent() || !available(store)) return error("not_signed_in");
        if (!store.draft) return error(store.code || "unavailable");
        const fields = cleanDraft(store.draft);
        review = {
          id: scope.crypto.randomUUID(), source: store.draft, fields,
          expiresAt: now() + 90_000,
        };
        return { ok: true, draftId: review.id, draft: cleanDraft(fields), confirmationRequired: true };
      }, { untrustedContentHint: true }),
    tool("presence_send", "Send exactly one reviewed mail and start one approximate-location request only after explicit user approval. Requires the matching draft ID and native browser confirmation. Never retries.",
      draftSchema, ({ draftId }, signal) => {
        if (store.gasBusy) return error("busy");
        const selected = review;
        if (!selected || draftId !== selected.id || store.draft !== selected.source ||
            !equalDraft(store.draft, selected.fields) || now() >= selected.expiresAt) {
          return error("stale_draft");
        }
        if (!receptionOpen(store, now)) return error("not_armed");
        if (typeof scope.confirm !== "function") return error("confirmation_unavailable");

        // The ID binds the payload but is not evidence of user approval.
        // Browser-native confirmation is fail-closed and shows the exact draft.
        // Ignore all caller-supplied approval fields.
        if (!scope.confirm([
          "この内容で1通送信し、概略位置を1回依頼しますか？",
          `差出人: ${selected.fields.from}`,
          `宛先: ${selected.fields.to}`,
          `件名: ${selected.fields.subject}`,
          "",
          selected.fields.body,
        ].join("\n"))) {
          if (review === selected && store.draft === selected.source) {
            review = null;
            store.cancelDraft();
          }
          return error("declined");
        }

        if (signal?.aborted) return error("cancelled");
        if (!isCurrent() || !available(store)) return error("not_signed_in");
        if (!receptionOpen(store, now)) return error("not_armed");
        if (store.gasBusy || store.draft !== selected.source ||
            !equalDraft(store.draft, selected.fields) || now() >= selected.expiresAt) {
          return error("stale_draft");
        }
        // Clear the handle before starting network activity. The store's busy
        // state, generation and existing server request guard prevent duplicates.
        review = null;
        const generation = store.sendGeneration + 1;
        const pending = store.sendDraft();
        if (store.sendGeneration !== generation) {
          void pending.catch(() => {});
          return error("unavailable");
        }
        started = { id: draftId, generation, failed: false };
        const active = started;
        active.done = pending.catch(() => { active.failed = true; });
        return { ok: true, draftId, phase: "sending" };
      }, consequential),
    tool("presence_result", "Read the current result of the matching request, with approximate coordinates and time only while the page displays it. Never starts or resends a request.",
      {
        ...draftSchema,
        properties: {
          ...draftSchema.properties,
          waitMs: {
            type: "integer", minimum: 0, maximum: 45000,
            description: "Optional bounded wait for existing polling; default 0 ms.",
          },
        },
      },
      async ({ draftId, waitMs = 0 }, signal) => {
        if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 45000) return error("invalid_wait");
        const match = () => started?.id === draftId && started.generation === store.sendGeneration;
        if (!match()) return error("unknown_request");
        await waitForResultChange(store,
          () => isCurrent() && available(store) && match() && !started.failed &&
            (store.phase === "sending" || store.phase === "waiting"),
          waitMs, signal);
        if (signal?.aborted) return error("cancelled");
        if (!isCurrent() || !available(store)) return error("not_signed_in");
        if (!match()) return error("unknown_request");
        if (started.failed) return error("unavailable");
        if (store.phase === "received" && store.locationText) {
          return { ...status(store), location: store.locationText, capturedAt: store.detailText };
        }
        if (store.phase === "sending" || store.phase === "waiting") return status(store);
        return error(store.code || "result_no_longer_visible");
      }, readOnly),
  ];
}

export function registerPresenceTools(store, scope = globalThis) {
  return registerTools((isCurrent) => presenceTools(store, scope, isCurrent), scope);
}

export function registerHistoryTools(store, history, scope = globalThis) {
  return registerTools((isCurrent) => {
    const tool = (name, description, inputSchema, execute, readOnlyHint = false) => ({
      name, description, inputSchema, annotations: { readOnlyHint },
      execute(input = {}, context) {
        if (!isCurrent() || !store.isAuthenticated || store.historyPlacesAccess !== "allowed" || store.endpointError) return error("not_signed_in");
        if ((context?.signal ?? context)?.aborted) return error("cancelled");
        return execute(input);
      },
    });
    const row = { type: "integer", minimum: 1, description: "Row number from presence_history_places." };
    return [
      tool("presence_history_places", "Read up to 50 visible Presence history place labels and row numbers, without coordinates or new lookups.",
        emptySchema, history.list, true),
      tool("presence_prepare_place_registration", "Fill the private place registration form from a history row. Does not save; ask the owner to review and press the registration button.",
        { type: "object", properties: { row, name: { type: "string", maxLength: 40 } }, required: ["row", "name"], additionalProperties: false },
        ({ row: number, name }) => history.prepare(number, name)),
      tool("presence_focus_map_link", "Focus the Google Maps link for a history row. Does not load Google Maps or send coordinates; the owner can open the link.",
        { type: "object", properties: { row }, required: ["row"], additionalProperties: false },
        ({ row: number }) => history.focusMap(number)),
    ];
  }, scope);
}

function registerTools(getTools, scope) {
  const modelContext = [scope.document?.modelContext, scope.navigator?.modelContext]
    .find((candidate) => typeof candidate?.registerTool === "function");
  if (!modelContext) return null;
  const controller = new AbortController();
  for (const tool of getTools(() => !controller.signal.aborted)) {
    try {
      // Failure to register any optional tool must not break normal controls.
      Promise.resolve(modelContext.registerTool(tool, { signal: controller.signal })).catch(() => {});
    } catch {
      // Optional feature; older WebMCP implementations may reject a tool schema.
    }
  }
  return controller;
}
