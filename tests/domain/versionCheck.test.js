import { describe, expect, it, vi } from "vitest";
import {
  appRootUrl,
  buildReloadUrl,
  currentEntryScriptName,
  deployedEntryScriptName,
  detectNewVersion,
  extractEntryScriptName,
  versionStatus,
} from "../../src/domain/versionCheck";

function docWithScripts(srcs) {
  return {
    querySelectorAll: () => srcs.map((src) => ({ src })),
  };
}

describe("versionCheck", () => {
  it("extracts the entry script name from HTML", () => {
    expect(
      extractEntryScriptName(
        '<script type="module" src="/presence/assets/index-AbC_123.js"></script>',
      ),
    ).toBe("index-AbC_123.js");
    expect(extractEntryScriptName("<html></html>")).toBeNull();
    expect(extractEntryScriptName(null)).toBeNull();
    expect(extractEntryScriptName(42)).toBeNull();
  });

  it("finds the current entry script and app root", () => {
    const doc = docWithScripts([
      "https://example.com/other.js",
      "https://example.com/presence/assets/index-aaa.js",
    ]);
    expect(currentEntryScriptName(doc)).toBe("index-aaa.js");
    expect(appRootUrl(doc)).toBe("https://example.com/presence/");
  });

  it("returns null when no entry script is present", () => {
    expect(currentEntryScriptName(docWithScripts([]))).toBeNull();
    expect(appRootUrl(docWithScripts(["https://example.com/x.js"]))).toBeNull();
    expect(currentEntryScriptName({})).toBeNull();
    expect(currentEntryScriptName(docWithScripts([""]))).toBeNull();
    expect(appRootUrl(null)).toBeNull();
  });

  it("reads the deployed entry name without cache", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      text: async () => '<script src="/presence/assets/index-bbb.js">',
    }));
    await expect(
      deployedEntryScriptName("https://example.com/presence/", fetchImpl),
    ).resolves.toBe("index-bbb.js");
    expect(fetchImpl).toHaveBeenCalledWith("https://example.com/presence/", {
      cache: "no-store",
    });
  });

  it("treats fetch problems as unknown", async () => {
    await expect(deployedEntryScriptName(null)).resolves.toBeNull();
    await expect(
      deployedEntryScriptName("https://example.invalid/"),
    ).resolves.toBeNull();
    await expect(
      deployedEntryScriptName("https://example.com/", async () => ({
        ok: false,
        text: async () => "",
      })),
    ).resolves.toBeNull();
    await expect(
      deployedEntryScriptName("https://example.com/", async () => null),
    ).resolves.toBeNull();
    await expect(
      deployedEntryScriptName("https://example.com/", async () => {
        throw new Error("offline");
      }),
    ).resolves.toBeNull();
  });

  it("compares current and deployed versions", () => {
    expect(versionStatus("index-a.js", "index-a.js")).toBe("current");
    expect(versionStatus("index-a.js", "index-b.js")).toBe("update");
    expect(versionStatus(null, "index-b.js")).toBe("unknown");
    expect(versionStatus("index-a.js", null)).toBe("unknown");
  });

  it("detects a new version only when it is certain", async () => {
    const doc = docWithScripts([
      "https://example.com/presence/assets/index-aaa.js",
    ]);
    const newer = async () => ({
      ok: true,
      text: async () => '<script src="/presence/assets/index-bbb.js">',
    });
    const same = async () => ({
      ok: true,
      text: async () => '<script src="/presence/assets/index-aaa.js">',
    });
    await expect(detectNewVersion({ doc, fetchImpl: newer })).resolves.toBe(
      true,
    );
    await expect(detectNewVersion({ doc, fetchImpl: same })).resolves.toBe(
      false,
    );
    await expect(
      detectNewVersion({ doc: docWithScripts([]), fetchImpl: newer }),
    ).resolves.toBe(false);
  });

  it("defaults to the real document and location", async () => {
    expect(currentEntryScriptName()).toBeNull();
    expect(appRootUrl()).toBeNull();
    await expect(detectNewVersion()).resolves.toBe(false);
    expect(buildReloadUrl()).toContain("?v=");
  });

  it("builds a cache-busting reload URL keeping the hash", () => {
    expect(
      buildReloadUrl({ pathname: "/presence/", hash: "#share=dummy" }, 123),
    ).toBe("/presence/?v=123#share=dummy");
    expect(buildReloadUrl({ pathname: "/presence/", hash: "" }, 456)).toBe(
      "/presence/?v=456",
    );
  });
});
