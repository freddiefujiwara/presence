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
test("an existing magic-link session can open read-only history", async ({ page, baseURL }) => {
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
      : { events: [{ timestamp: "2026-01-01T01:00:00Z", person: "synthetic", place: "example", action: "arrive", latitude: 1, longitude: 2 }] };
    return route.fulfill({ json, headers: { "Access-Control-Allow-Origin": appOrigin } });
  });

  await page.goto("/presence/staging/#share=synthetic-share");
  const history = page.getByRole("navigation").getByRole("link", { name: "イベント履歴" });
  await expect(history).toBeVisible();
  await expect(page).toHaveURL(/\/presence\/staging\/$/);
  await history.click();
  await expect(page.getByRole("table")).toContainText("synthetic");
  await expect(page.getByRole("button", { name: "受付を開く" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "マジックリンク" })).toHaveCount(0);
  expect(apiCalls).toEqual([
    { body: { action: "presence_reception_status", share_token: "synthetic-share" }, search: "" },
    { body: { action: "presence_owner_events", share_token: "synthetic-share" }, search: "" },
  ]);
});
