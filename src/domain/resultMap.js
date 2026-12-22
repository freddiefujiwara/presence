const GSI_REVERSE = "https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress";
const GSI_MUNICIPALITIES = "https://maps.gsi.go.jp/js/muni.js";
const GOOGLE_MAPS = "https://www.google.com/maps/search/";

export function coarseMapPoint(latitude, longitude) {
  if ([latitude, longitude].some((value) =>
    !["number", "string"].includes(typeof value) || !String(value).trim(),
  )) return null;
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
      Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const point = { lat: lat.toFixed(3), lon: lon.toFixed(3) };
  return Number(point.lat) || Number(point.lon) ? point : null;
}

export function googleMapsUrl({ lat, lon }) {
  return `${GOOGLE_MAPS}?${new URLSearchParams({ api: "1", query: `${lat},${lon}` })}`;
}

function municipalityName(source, code) {
  // This data is distributed in a JavaScript file. Parse the known
  // record format as text instead of executing third-party code.
  const key = String(Number(code));
  for (const match of source.matchAll(/^GSI\.MUNI_ARRAY\["(\d{4,5})"\]\s*=\s*'([^'\r\n]+)';/gm)) {
    if (match[1] !== key) continue;
    const [, prefecture, , municipality] = match[2].split(",");
    return [prefecture, municipality].filter(Boolean).join("").replace(/\u3000/g, "");
  }
  return "";
}

const addressCache = new Map();
let municipalitiesCache = null;

export function clearLookupCache() {
  addressCache.clear();
  municipalitiesCache = null;
}

async function fetchMunicipalities(fetcher) {
  try {
    const response = await fetcher(GSI_MUNICIPALITIES, { credentials: "omit", referrerPolicy: "no-referrer" });
    return response.ok ? await response.text() : "";
  } catch {
    return "";
  }
}

function municipalities(fetcher) {
  municipalitiesCache ??= fetchMunicipalities(fetcher).then((text) => {
    if (!text) municipalitiesCache = null;
    return text;
  });
  return municipalitiesCache;
}

export async function lookupPlace({ lat, lon }, signal, fetcher = fetch) {
  const key = `${lat},${lon}`;
  if (addressCache.has(key)) return addressCache.get(key);
  const params = new URLSearchParams({ lat, lon });
  const options = { signal, credentials: "omit", referrerPolicy: "no-referrer" };
  const [reverse, catalog] = await Promise.all([
    fetcher(`${GSI_REVERSE}?${params}`, options),
    municipalities(fetcher),
  ]);
  if (!reverse.ok) return "";
  const { results } = await reverse.json() ?? {};
  const code = String(results?.muniCd ?? "");
  if (!/^\d{4,5}$/.test(code)) return "";
  const area = typeof results.lv01Nm === "string" ? results.lv01Nm.trim().slice(0, 100) : "";
  const address = municipalityName(catalog, code) + area;
  if (address) addressCache.set(key, address);
  return address;
}
