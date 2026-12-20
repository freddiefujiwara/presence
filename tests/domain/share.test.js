import { describe, expect, it } from "vitest";
import {
  buildShareUrl,
  formatShareExpiry,
  formatShareRemaining,
  parseShareToken,
  shareSecondsLeft,
} from "../../src/domain/share";

describe("parseShareToken", () => {
  it("extracts the token from a share fragment", () => {
    expect(parseShareToken("#share=dummy-token")).toBe("dummy-token");
  });

  it("extracts the token when other parameters are present", () => {
    expect(parseShareToken("#foo=1&share=dummy%20token&bar=2")).toBe(
      "dummy token",
    );
  });

  it("accepts a fragment without the leading #", () => {
    expect(parseShareToken("share=dummy")).toBe("dummy");
  });

  it("returns an empty string for empty or missing input", () => {
    expect(parseShareToken("")).toBe("");
    expect(parseShareToken("#")).toBe("");
    expect(parseShareToken(null)).toBe("");
    expect(parseShareToken(undefined)).toBe("");
    expect(parseShareToken(42)).toBe("");
  });

  it("returns an empty string when no share parameter exists", () => {
    expect(parseShareToken("#overview")).toBe("");
    expect(parseShareToken("#shared=dummy")).toBe("");
    expect(parseShareToken("#=dummy")).toBe("");
  });

  it("returns an empty string for a truncated percent escape", () => {
    expect(parseShareToken("#share=%E3%81")).toBe("");
  });
});

describe("buildShareUrl", () => {
  it("appends the share fragment", () => {
    expect(buildShareUrl("https://example.com/presence/", "dummy")).toBe(
      "https://example.com/presence/#share=dummy",
    );
  });

  it("encodes special characters in the token", () => {
    expect(buildShareUrl("https://example.com/presence/", "a b")).toBe(
      "https://example.com/presence/#share=a%20b",
    );
  });

  it("returns the base URL when there is no token", () => {
    expect(buildShareUrl("https://example.com/presence/", "")).toBe(
      "https://example.com/presence/",
    );
  });
});

describe("shareSecondsLeft", () => {
  it("computes the remaining seconds", () => {
    const now = Date.parse("2026-10-31T00:00:00.000Z");
    expect(shareSecondsLeft("2026-10-31T00:30:00.000Z", now)).toBe(1800);
  });

  it("rounds partial seconds up", () => {
    const now = Date.parse("2026-10-31T00:00:00.500Z");
    expect(shareSecondsLeft("2026-10-31T00:30:00.000Z", now)).toBe(1800);
  });

  it("clamps expired sessions to zero", () => {
    const now = Date.parse("2026-10-31T01:00:00.000Z");
    expect(shareSecondsLeft("2026-10-31T00:30:00.000Z", now)).toBe(0);
  });

  it("returns null for an invalid date or now", () => {
    expect(shareSecondsLeft("not-a-date", 0)).toBeNull();
    expect(shareSecondsLeft("", 0)).toBeNull();
    expect(shareSecondsLeft("2026-10-31T00:30:00.000Z", NaN)).toBeNull();
  });
});

describe("formatShareRemaining", () => {
  it("formats minutes", () => {
    expect(formatShareRemaining(1800)).toBe("残り約30分");
    expect(formatShareRemaining(61)).toBe("残り約2分");
    expect(formatShareRemaining(60)).toBe("残り約1分");
  });

  it("formats hours and days", () => {
    expect(formatShareRemaining(3600)).toBe("残り約1時間");
    expect(formatShareRemaining(5 * 3600)).toBe("残り約5時間");
    expect(formatShareRemaining(86400)).toBe("残り約1日");
    expect(formatShareRemaining(30 * 86400)).toBe("残り約30日");
  });

  it("formats under a minute", () => {
    expect(formatShareRemaining(59)).toBe("残り約1分未満");
    expect(formatShareRemaining(1)).toBe("残り約1分未満");
  });

  it("formats expired and unknown", () => {
    expect(formatShareRemaining(0)).toBe("期限切れ");
    expect(formatShareRemaining(-5)).toBe("期限切れ");
    expect(formatShareRemaining(null)).toBe("");
    expect(formatShareRemaining(undefined)).toBe("");
  });
});

describe("formatShareExpiry", () => {
  it("formats as YYYYMMDD HH:MM in local time", () => {
    const iso = new Date(2026, 11, 2, 7, 53).toISOString();
    expect(formatShareExpiry(iso)).toBe("20261202 07:53");
  });

  it("returns an empty string for an invalid date", () => {
    expect(formatShareExpiry("not-a-date")).toBe("");
    expect(formatShareExpiry("")).toBe("");
  });
});
