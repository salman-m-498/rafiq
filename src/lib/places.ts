// FILE: src/lib/places.ts
// Finds Masjids near a place using OpenStreetMap (free, no key): Nominatim turns a place name into coordinates,
// then Overpass lists mosques within 15 km.

// A Masjid as shown to the user. lat/lon are kept so MasjidBoard Live times can be matched to it.
export type Masjid = {
  name: string;
  /** Street address from OSM tags, when present. */
  address: string;
  /** Straight-line distance from the searched region centre, in km. */
  distanceKm: number | null;
  /** Link to the feature on openstreetmap.org. */
  mapsUrl: string | null;
  /** Coordinates, used to match the masjid against MasjidBoard Live. */
  lat?: number;
  lon?: number;
};

// Address of the Nominatim geocoder (can be overridden to self-host).
const NOMINATIM_URL = (process.env.NOMINATIM_URL ?? "https://nominatim.openstreetmap.org").replace(
  /\/$/,
  "",
);

// Public Overpass instances are unevenly loaded; the first healthy one answers.
const DEFAULT_OVERPASS_URLS = [
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];
// Use the servers from OVERPASS_URLS if set, otherwise the defaults.
const OVERPASS_URLS = process.env.OVERPASS_URLS
  ? process.env.OVERPASS_URLS.split(",")
      .map((u) => u.trim())
      .filter(Boolean)
  : DEFAULT_OVERPASS_URLS;

// OpenStreetMap's rules require identifying yourself. Set OSM_USER_AGENT to include your contact email.
const USER_AGENT =
  process.env.OSM_USER_AGENT ?? "rafiq-phase1/0.1 (local masjid lookup)";

// Search within 15 km; give up on a slow server after 20 s; cache results for 10 minutes.
const SEARCH_RADIUS_M = 15_000;
const OVERPASS_TIMEOUT_MS = 20_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
// Nominatim asks for at most one request per second.
const MIN_NOMINATIM_INTERVAL_MS = 1_100;

// Coordinates of a place.
export type GeocodeResult = { lat: number; lon: number };

// Shape of one result from Overpass (a mosque tagged on the map).
type OverpassElement = {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
};

// Short-term memory of results so repeat questions don't hit OpenStreetMap again.
const cache = new Map<string, { expires: number; masjids: Masjid[] }>();
const geocodeCache = new Map<string, { expires: number; value: GeocodeResult | null }>();
// When we last called Nominatim, to enforce the one-per-second rule.
let lastGeocodeAt = 0;

// Wait helper.
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Straight-line distance in kilometres between two latitude/longitude points (great-circle formula).
export function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Resolve a free-text region like "Johannesburg, South Africa" to coordinates.
 * Successful (and empty) lookups are cached for 10 minutes to stay within
 * Nominatim's usage policy.
 */
export async function geocodeRegion(region: string): Promise<GeocodeResult | null> {
  const key = region.trim().toLowerCase();
  const cached = geocodeCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;

  const value = await geocodeUncached(region);
  geocodeCache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}

// The real Nominatim call: waits if needed to respect the rate limit, then asks for the single best match.
async function geocodeUncached(region: string): Promise<GeocodeResult | null> {
  const wait = MIN_NOMINATIM_INTERVAL_MS - (Date.now() - lastGeocodeAt);
  if (wait > 0) await sleep(wait);
  lastGeocodeAt = Date.now();

  const url = new URL(`${NOMINATIM_URL}/search`);
  url.searchParams.set("q", region);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");

  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  // Nominatim says it's busy or has blocked us: report it clearly.
  if (res.status === 429 || res.status === 403) {
    throw new Error("OpenStreetMap geocoding is busy or blocked; try again in a minute.");
  }
  if (!res.ok) throw new Error(`OpenStreetMap geocoding failed (${res.status})`);

  const rows = (await res.json()) as { lat: string; lon: string; display_name?: string }[];
  const first = rows[0];
  if (!first) return null;
  const lat = Number(first.lat);
  const lon = Number(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

// Asks Overpass for places of worship (muslim) and mosque buildings within the radius, then tries each server until one answers.
async function searchMosques(lat: number, lon: number): Promise<Masjid[]> {
  const query = `[out:json][timeout:25];
(
  nwr["amenity"="place_of_worship"]["religion"="muslim"](around:${SEARCH_RADIUS_M},${lat},${lon});
  nwr["building"="mosque"](around:${SEARCH_RADIUS_M},${lat},${lon});
);
out center tags 50;`;

  const body = new URLSearchParams({ data: query }).toString();
  let lastError: Error = new Error("OpenStreetMap masjid search is unavailable.");

  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": USER_AGENT,
          Accept: "application/json",
        },
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(OVERPASS_TIMEOUT_MS),
      });
      if (!res.ok) {
        lastError = new Error(`OpenStreetMap masjid search failed (${res.status})`);
        continue;
      }

      const json = (await res.json()) as { elements?: OverpassElement[] };
      if (!Array.isArray(json.elements)) {
        lastError = new Error("OpenStreetMap masjid search returned an unexpected response.");
        continue;
      }

      return toMasjids(json.elements, lat, lon);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError;
}

// Converts raw map data into Masjid records: de-duplicates, builds an address from the tags, measures distance, and sorts nearest first.
function toMasjids(elements: OverpassElement[], lat: number, lon: number): Masjid[] {
  const seen = new Set<string>();
  const found: { masjid: Masjid; distance: number }[] = [];

  for (const el of elements) {
    const key = `${el.type}/${el.id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const tags = el.tags ?? {};
    const name = tags.name ?? tags["name:en"] ?? "Unnamed masjid";
    const elLat = el.lat ?? el.center?.lat;
    const elLon = el.lon ?? el.center?.lon;
    const distance =
      elLat != null && elLon != null ? haversineKm(lat, lon, elLat, elLon) : Infinity;

    const address = [
      tags["addr:housenumber"],
      tags["addr:street"],
      tags["addr:suburb"] ?? tags["addr:city"],
    ]
      .filter(Boolean)
      .join(", ");

    found.push({
      masjid: {
        name,
        address: address || tags["addr:full"] || "",
        distanceKm: Number.isFinite(distance) ? Math.round(distance * 10) / 10 : null,
        mapsUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
        ...(elLat != null && elLon != null ? { lat: elLat, lon: elLon } : {}),
      },
      distance,
    });
  }

  found.sort((a, b) => a.distance - b.distance);
  return found.map((f) => f.masjid);
}

/**
 * Find Masjids near a free-text region using OpenStreetMap:
 * Nominatim geocodes the region, Overpass finds places of worship within 15 km.
 * Results are cached in memory for 10 minutes to stay within Nominatim's usage policy.
 */
export async function findMasjids(region: string, limit = 5): Promise<Masjid[]> {
  const cacheKey = region.trim().toLowerCase();
  const cached = cache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.masjids.slice(0, limit);

  const centre = await geocodeRegion(region);
  if (!centre) throw new Error(`Could not locate "${region}" on OpenStreetMap.`);

  const masjids = await searchMosques(centre.lat, centre.lon);
  cache.set(cacheKey, { expires: Date.now() + CACHE_TTL_MS, masjids });
  return masjids.slice(0, limit);
}
