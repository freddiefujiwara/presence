import { test, expect } from "@playwright/test";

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
