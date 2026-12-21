import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

describe("presence store in a staging build", () => {
  beforeEach(() => {
    vi.resetModules();
    setActivePinia(createPinia());
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("fails closed without VITE_GAS_ENDPOINT and scopes storage keys", async () => {
    vi.stubEnv("VITE_STAGING", "1");
    vi.stubEnv("VITE_GAS_ENDPOINT", "");
    const mod = await import("../../src/stores/presence");
    expect(mod.PRESENCE_API_URL).toBe("");
    expect(mod.ENDPOINT_ERROR).toContain("VITE_GAS_ENDPOINT");
    expect(mod.SESSION_TOKEN_STORAGE_KEY).toBe("presence-session-token:staging");
    expect(mod.SESSION_EXPIRES_STORAGE_KEY).toBe(
      "presence-session-expires-at:staging",
    );
    expect(mod.SHARE_TOKEN_STORAGE_KEY).toBe("presence-share-token:staging");

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const store = mod.usePresenceStore();
    expect(store.endpointError).toContain("VITE_GAS_ENDPOINT");
    await expect(store.listEvents()).resolves.toBeNull();
    // Signing in reports the configuration error instead of calling
    // the production API.
    await expect(store.exchangeSession("dummy-credential")).resolves.toBe(
      false,
    );
    expect(store.loginError).toContain("VITE_GAS_ENDPOINT");
    expect(fetchMock).not.toHaveBeenCalled();
    // Signing out also stays off the network.
    localStorage.setItem(mod.SESSION_TOKEN_STORAGE_KEY, "dummy-session");
    await store.logout();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses VITE_GAS_ENDPOINT when the staging build sets it", async () => {
    vi.stubEnv("VITE_STAGING", "1");
    vi.stubEnv("VITE_GAS_ENDPOINT", "https://example.com/staging/exec");
    const mod = await import("../../src/stores/presence");
    expect(mod.PRESENCE_API_URL).toBe("https://example.com/staging/exec");
    expect(mod.ENDPOINT_ERROR).toBe("");
  });
});
