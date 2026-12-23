import { test, expect } from "@playwright/test";

// Do not load external sign-in scripts for these unauthenticated previews.
test.beforeEach(async ({ page, baseURL }) => {
  const appOrigin = new URL(baseURL).origin;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === appOrigin ? route.continue() : route.abort(),
  );
});

// Staging gate: the staging preview must open without a login and show
// the staging banner plus the login gate (or at least the title). No
// API call is made before sign-in, so nothing here can touch the
// production backend.
test("presence staging page loads and shows the login gate", async ({
  page,
}) => {
  const resp = await page.goto("/presence/staging/");
  expect(resp.status()).toBe(200);
  await expect(page.getByText("STAGING")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Presence", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Googleログインが必要です")).toBeVisible();
});

test("presence history remains behind the login gate without a session", async ({ page }) => {
  const resp = await page.goto("/presence/staging/list");
  expect(resp.status()).toBe(200);
  await expect(page.getByRole("link", { name: "受付に戻る" })).toHaveAttribute("href", "/presence/staging/");
  await expect(page.getByText("Googleログインが必要です")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});

// Intercept all cross-origin requests. No real link, Google sign-in,
// location, reception action or production API is used for this check.
test("a valid magic link can use history without link management controls", async ({ page, baseURL }) => {
  const appOrigin = new URL(baseURL).origin;
  const apiCalls = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === appOrigin) return route.continue();
    if (request.method() !== "POST") return route.abort();
    const body = request.postDataJSON();
    apiCalls.push({ body, search: new URL(request.url()).search });
    const json = body.action === "presence_reception_status"
      ? { code: "closed", active: false }
      : { placesAccess: "allowed", events: [{ timestamp: "2026-01-01T01:00:00Z", person: "synthetic", place: "example", action: "arrive", latitude: 1, longitude: 2 }] };
    return route.fulfill({ json, headers: { "Access-Control-Allow-Origin": appOrigin } });
  });

  await page.goto("/presence/staging/#share=synthetic-share");
  // A share session cannot start repeat measuring, so the duration
  // buttons open reception only and say so.
  await expect(page.getByRole("button", { name: "15分受付を開く", exact: true })).toBeEnabled();
  await expect(page.getByText("共有リンクでは定期計測は開始できません").first()).toBeVisible();
  const history = page.getByRole("navigation").getByRole("link", { name: "イベント履歴" });
  await expect(history).toBeVisible();
  await expect(page.getByRole("heading", { name: "マジックリンク" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /サインアウト|ログアウト/ })).toHaveCount(0);
  await expect(page).toHaveURL(/\/presence\/staging\/$/);
  await history.click();
  await expect(page.getByRole("table")).toContainText("synthetic");
  await expect(page.getByRole("heading", { name: "よく行く地点を登録" })).toBeVisible();
  await expect(page.getByRole("button", { name: "受付を開く" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "マジックリンク" })).toHaveCount(0);
  expect(apiCalls).toEqual([
    { body: { action: "presence_reception_status", share_token: "synthetic-share" }, search: "" },
    { body: { action: "presence_owner_events", share_token: "synthetic-share", resolvePlaces: true }, search: "" },
  ]);
});

for (const authMode of ["Google", "magic link"]) {
  test(`${authMode} can review a place registration before saving`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((mode) => {
      if (mode === "Google") {
        localStorage.setItem("presence-session-token:staging", "synthetic-owner");
        localStorage.setItem("presence-session-expires-at:staging", "2999-01-01T00:00:00Z");
      } else {
        sessionStorage.setItem("presence-share-token:staging", "synthetic-share");
      }
      window.historyTools = {};
      Object.defineProperty(document, "modelContext", { value: {
        registerTool: (tool) => { window.historyTools[tool.name] = tool; },
      } });
    }, authMode);
    const appOrigin = new URL(baseURL).origin;
    const calls = [];
    let saved = false;
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin === appOrigin) return route.continue();
      if (request.method() !== "POST") return route.abort();
      const body = request.postDataJSON();
      calls.push(body);
      const events = [{ timestamp: "2026-01-01T01:00:00Z", person: "synthetic", place: "iphone",
        action: "location", latitude: 1, longitude: 2,
        resolvedPlace: saved ? { name: "図書館", source: "registered" } : { name: "一丁目", source: "gsi" } }];
      const json = body.action === "presence_owner_register_place"
        ? (saved = true, { ok: true }) : { events, placesAccess: "allowed" };
      return route.fulfill({ json, headers: { "Access-Control-Allow-Origin": appOrigin } });
    });
    await page.goto("/presence/staging/list");
    if (authMode === "Google") {
      const signOut = page.getByRole("button", { name: "サインアウト" });
      await expect(signOut).toBeVisible();
      await expect(signOut).toHaveText("⎋");
    } else {
      await expect(page.getByRole("button", { name: /サインアウト|ログアウト/ })).toHaveCount(0);
    }
    await expect(page.getByRole("heading", { name: "よく行く地点を登録" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Google Maps" })).toHaveAttribute("href",
      "https://www.google.com/maps/search/?api=1&query=1%2C2");
    await expect(page.getByText("一丁目 (町字名)")).toBeVisible();
    await expect.poll(() => page.evaluate(() => Boolean(window.historyTools.presence_prepare_place_registration))).toBe(true);
    await page.evaluate(() => window.historyTools.presence_prepare_place_registration.execute({ row: 1, name: "図書館" }));
    await expect(page.getByLabel("地点名")).toHaveValue("図書館");
    await expect(page.getByLabel("緯度")).toHaveValue("1");
    expect(calls).toHaveLength(1);
    await page.getByRole("button", { name: "登録する" }).click();
    await expect(page.getByRole("table")).toContainText("図書館");
    expect(calls.map(({ action }) => action)).toEqual([
      "presence_owner_events", "presence_owner_register_place", "presence_owner_events",
    ]);
    const key = authMode === "Google" ? "session_token" : "share_token";
    const token = authMode === "Google" ? "synthetic-owner" : "synthetic-share";
    expect(calls[0]).toEqual({ action: "presence_owner_events", [key]: token, resolvePlaces: true });
    expect(calls[1]).toEqual({ action: "presence_owner_register_place", [key]: token,
      name: "図書館", latitude: 1, longitude: 2 });
  });
}

for (const duration of [null, 15, 30, 60, 120, 240]) {
  test(`one press requests location once (reception: ${duration ?? "open"})`, async ({ page, baseURL }) => {
    const appOrigin = new URL(baseURL).origin;
    const starts = [];
    const ensures = [];
    let active = duration === null;
    // Already-open reception is reception-only, so a manual
    // request can start; ensuring with a duration starts repeat
    // measuring on GAS instead.
    const open = { code: "open", active: true, expiresAt: "2999-01-01T00:00:00Z", repeat: false, repeatCode: "off" };
    const openRepeat = { ...open, repeat: true, repeatCode: "waiting" };
    const draft = { from: "sender@example.invalid", to: "iphone@example.invalid",
      subject: "Synthetic location request", body: "Synthetic one-shot test." };
    let releaseStart;
    const gate = new Promise(resolve => { releaseStart = resolve; });
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin === appOrigin) return route.continue();
      if (request.method() !== "POST") return route.abort();
      const body = request.postDataJSON();
      let json;
      switch (body.action) {
        case "presence_reception_status":
          json = active ? open : { code: "closed", active: false, remainingSec: 0 };
          break;
        case "presence_reception_ensure":
          ensures.push(body);
          active = true;
          json = openRepeat;
          break;
        case "presence_owner_draft": json = { code: "draft", ...draft }; break;
        case "presence_owner_start":
          starts.push(body);
          await gate;
          json = { code: "waiting", requestId: "synthetic-id", expiresAt: open.expiresAt };
          break;
        case "presence_owner_result":
          json = { code: "received", latitude: "35.681", longitude: "139.767", capturedAt: "2026-01-01T01:00:00Z" };
          break;
        default: return route.abort();
      }
      return route.fulfill({ json, headers: { "Access-Control-Allow-Origin": appOrigin } });
    });
    if (duration === null) {
      await page.goto("/presence/staging/#share=synthetic-share");
    } else {
      // Repeat measuring is owner-only: sign in as the owner.
      await page.addInitScript(() => {
        localStorage.setItem("presence-session-token:staging", "synthetic-owner");
        localStorage.setItem("presence-session-expires-at:staging", "2999-01-01T00:00:00Z");
      });
      await page.goto("/presence/staging/");
    }
    const readyButton = page.getByRole("button", { name: "現在地を取得", exact: true });
    const button = duration === null ? readyButton : page.getByRole("button", {
      name: `${duration < 60 ? `${duration}分` : `${duration / 60}時間`}開いて3分ごとに計測`, exact: true,
    });
    await expect(button).toBeEnabled();
    await expect(page.getByText(/起動メールを1通送ります。/)).toBeVisible();
    expect(starts).toHaveLength(0);
    try {
      await button.evaluate(el => { el.click(); el.click(); });
      if (duration === null) {
        await expect.poll(() => starts.length).toBe(1);
      } else {
        // GAS sends the first measurement too; the browser only
        // opens reception with repeat consent and never starts.
        await expect.poll(() => ensures.length).toBe(1);
        await expect(page.getByText("3分ごとに計測中です")).toBeVisible();
        expect(starts).toHaveLength(0);
      }
      await expect(readyButton).toBeDisabled();
      expect(ensures).toEqual(duration === null ? [] : [
        { action: "presence_reception_ensure", durationMinutes: duration, repeat: true, session_token: "synthetic-owner" },
      ]);
      await expect(page.getByRole("dialog")).not.toBeVisible();
      if (duration === null) {
        expect(starts[0]).toEqual({ action: "presence_owner_start", share_token: "synthetic-share", approved: draft });
      }
    } finally {
      releaseStart();
    }
    if (duration === null) {
      await expect(page.getByText("概略位置をシートに記録しました")).toBeVisible();
      expect(starts).toHaveLength(1);
    }
  });
}
