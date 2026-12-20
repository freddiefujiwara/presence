import { describe, expect, it } from "vitest";
import {
  isStagingBuild,
  productionUrl,
  showStagingBanner,
} from "../src/staging-banner.js";

describe("staging banner", () => {
  it("detects staging builds", () => {
    expect(isStagingBuild({ VITE_STAGING: "1" })).toBe(true);
    expect(isStagingBuild({})).toBe(false);
    expect(isStagingBuild(null)).toBe(false);
  });

  it("derives the production URL from the base", () => {
    expect(productionUrl({ BASE_URL: "/presence/staging/" })).toBe(
      "/presence/",
    );
    expect(productionUrl({ BASE_URL: "/presence/" })).toBe("/presence/");
    expect(productionUrl({})).toBe("/");
  });

  it("prepends a banner with staging links and a production link", () => {
    document.body.innerHTML = "<main>dummy</main>";
    const el = showStagingBanner(document);
    expect(document.body.firstChild).toBe(el);
    expect(el.textContent).toContain("STAGING");
    expect(el.textContent).toContain("本番");
    expect(el.querySelectorAll("a").length).toBeGreaterThan(1);
  });
});
