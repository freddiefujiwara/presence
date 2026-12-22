import { beforeEach, expect, it, vi } from "vitest";
import { clearLookupCache, coarseMapPoint, lookupPlace } from "../../src/domain/resultMap";

beforeEach(() => clearLookupCache());

const sample = { lat: "43.060", lon: "141.350" };
const muni = `GSI.MUNI_ARRAY["1100"] = '1,北海道,1100,札幌市';
GSI.MUNI_ARRAY["1101"] = '1,北海道,1101,札幌市　中央区';`;
const catalog = { ok: true, text: async () => muni };
const reverse = (json) => ({ ok: true, json: async () => json });
const reply = (a, b) => lookupPlace(sample, undefined, vi.fn().mockResolvedValueOnce(a).mockResolvedValueOnce(b));

it("validates finite coordinates and permits the equator outside the origin", () => {
  expect(coarseMapPoint(Infinity, 139)).toBeNull();
  expect(coarseMapPoint(1, "NaN")).toBeNull();
  expect(coarseMapPoint(1, 180.001)).toBeNull();
  expect(coarseMapPoint(0, 1)).toEqual({ lat: "0.000", lon: "1.000" });
});
it("accepts padded municipality codes and a municipality-only result", async () => {
  expect(await reply(reverse({ results: { muniCd: "01101" } }), catalog)).toBe("北海道札幌市中央区");
});
it("falls back to the district when municipality data is unavailable", async () => {
  const info = reverse({ results: { muniCd: "99999", lv01Nm: "地区" } });
  expect(await reply(info, catalog)).toBe("地区");
  clearLookupCache();
  expect(await reply(info, { ok: false })).toBe("地区");
  clearLookupCache();
  expect(await reply(info, { ok: true, text: async () => { throw new Error(); } })).toBe("地区");
});
it("ignores replies outside coverage or with malformed codes", async () => {
  expect(await reply(reverse(null), catalog)).toBe("");
  expect(await reply(reverse({ results: { muniCd: "invalid" } }), catalog)).toBe("");
});

it("caches the address and municipality catalog per coarse point", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(reverse({ results: { muniCd: "1101", lv01Nm: "大通" } }))
    .mockResolvedValueOnce(catalog);
  expect(await lookupPlace(sample, undefined, fetcher)).toBe("北海道札幌市中央区大通");
  expect(await lookupPlace(sample, undefined, fetcher)).toBe("北海道札幌市中央区大通");
  expect(fetcher).toHaveBeenCalledTimes(2);
  const other = vi.fn().mockResolvedValueOnce(reverse({ results: { muniCd: "1101", lv01Nm: "北一条" } }));
  expect(await lookupPlace({ lat: "43.061", lon: "141.350" }, undefined, other)).toBe("北海道札幌市中央区北一条");
  expect(other).toHaveBeenCalledTimes(1);
});
it("retries the municipality catalog after a failed fetch", async () => {
  const failing = vi.fn()
    .mockResolvedValueOnce(reverse({ results: { muniCd: "1101", lv01Nm: "大通" } }))
    .mockRejectedValueOnce(new Error());
  expect(await lookupPlace(sample, undefined, failing)).toBe("大通");
  clearLookupCache();
  expect(await reply(reverse({ results: { muniCd: "1101", lv01Nm: "大通" } }), catalog))
    .toBe("北海道札幌市中央区大通");
});
