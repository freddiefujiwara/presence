import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// main.js runs on import: it optionally shows the staging banner and
// mounts the app into #app. Each case re-imports it with fresh modules
// and a fresh #app element, signed out so no API call is made.
describe("main", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(null, "", "/presence/");
    delete window.google;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete window.google;
    document.body.innerHTML = "";
    document
      .querySelectorAll('script[src="https://accounts.google.com/gsi/client"]')
      .forEach((el) => el.remove());
  });

  it("mounts the app without a staging banner in a production build", async () => {
    vi.stubEnv("BASE_URL", "/presence/");
    vi.stubEnv("VITE_STAGING", "");
    await import("../src/main.js");
    const app = document.getElementById("app");
    expect(app.querySelector("h1").textContent).toBe("Presence");
    expect(app.textContent).toContain("Googleログインが必要です");
    expect(document.body.textContent).not.toContain("STAGING");
  });

  it("shows the staging banner and mounts the app in a staging build", async () => {
    vi.stubEnv("BASE_URL", "/presence/staging/");
    vi.stubEnv("VITE_STAGING", "1");
    vi.stubEnv("VITE_GAS_ENDPOINT", "https://example.com/staging/exec");
    window.history.replaceState(null, "", "/presence/staging/");
    await import("../src/main.js");
    expect(document.body.textContent).toContain("STAGING");
    const production = [...document.querySelectorAll("a")].find(
      (a) => a.textContent === "本番",
    );
    expect(production.getAttribute("href")).toBe("/presence/");
    const app = document.getElementById("app");
    expect(app.querySelector("h1").textContent).toBe("Presence");
    expect(app.textContent).toContain("Googleログインが必要です");
  });
});
