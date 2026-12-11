// FILE: src/lib/masjidboard.ts
// Real athan and jamaah times that masjids publish on MasjidBoard Live, plus matching them to masjids found on
// OpenStreetMap. (Different from prayer.ts, which gives CALCULATED times for a region.)

import { geocodeRegion, haversineKm, type Masjid } from "./places";

/**
 * MasjidBoard Live integration.
 *
 * Many masaajid publish their actual athan (adhan) and jamaah times on
 * MasjidBoard Live. Their site exposes two endpoints (both without CORS
 * headers, which is fine because this module only runs server-side):
 *
 *  - `findmasjid/functions.php` with the form body `map=map` returns the full
 *    directory (~700 masaajid) as an array of tuples:
 *      [name, lat, lng, nextTime, nextSalah, town, ladies, mblNumber, coords, boardId]
 *  - `boards/api/board.php?id=<boardId>` returns that masjid's current board:
 *    fajrAthan/fajrJamaah … eshaAthan/eshaJamaah, jumuah slots, and metadata.
 *
 * Data is cached in memory: the directory for 24h, individual boards for 6h.
 * Board times are what the masjid itself publishes, so they can differ from
 * the calculated (Aladhan) times used for the region panel.
 */

// Where to fetch the list of all MasjidBoard masjids, and a single masjid's board (overridable by environment variables).
const DIRECTORY_URL =
  process.env.MASJIDBOARD_DIRECTORY_URL ??
  "https://masjidboardlive.com/findmasjid/functions.php";
const BOARD_URL =
  process.env.MASJIDBOARD_BOARD_URL ?? "https://masjidboardlive.com/boards/api/board.php";

// Cache lifetimes: the directory for 24 hours, each board for 6 hours, and a 15-second limit per request.
const DIRECTORY_TTL_MS = 24 * 60 * 60 * 1000;
const BOARD_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
// Identifies Rafiq to MasjidBoard (set OSM_USER_AGENT to include your contact).
const USER_AGENT = process.env.OSM_USER_AGENT ?? "rafiq-phase1/0.1 (local masjid lookup)";

/** A masjid as listed in the MasjidBoard directory. */
export type MasjidDirectoryEntry = {
  name: string;
  town: string;
  lat: number;
  lng: number;
  boardId: string;
  /** MasjidBoard's next-salah name, e.g. "Esha"; "Expired" marks dormant boards. */
  nextSalah: string;
  nextTime: string;
  ladies: boolean;
};

export type SalaahPair = { athan: string; jamaah: string };
export type SalaahKey = "Fajr" | "Dhuhr" | "Asr" | "Maghrib" | "Isha";

/** A masjid's real published times for today. */
export type MasjidBoardTimes = {
  boardId: string;
  name: string;
  town: string;
  lastUpdated: string;
  salaah: Record<SalaahKey, SalaahPair>;
  jumuah: string[];
};

export type MasjidTimesResult = MasjidBoardTimes & {
  /** Distance from the searched region, when a region was supplied. */
  distanceKm: number | null;
};

export type MasjidWithSalaah = Masjid & { salaah?: MasjidBoardTimes };

// The raw JSON of one masjid's board, before we clean it.
type RawBoard = {
  ok?: boolean;
  data?: Record<string, unknown> & {
    meta?: Record<string, unknown>;
  };
};

// In-memory cache kept on globalThis so it survives development hot reloads.
const store = globalThis as unknown as {
  rafiqMbDirectory?: { at: number; value: Promise<MasjidDirectoryEntry[]> };
  rafiqMbBoards?: Map<string, { at: number; times: MasjidBoardTimes | null }>;
};

// Turns HTML codes like &amp; and &quot; back into normal characters.
function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}

/** Turn a directory name into display text (it may contain `<br>`). */
function displayName(value: unknown): string {
  if (typeof value !== "string") return "";
  return decodeEntities(value.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** Normalize a board time to 24h `HH:MM`; empty string when unset/invalid. */
function cleanTime(value: unknown): string {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!raw || raw === "~~~~" || raw === "&nbsp;" || raw === "-") return "";

  const match = raw.match(/^(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?)?$/i);
  if (!match) return "";

  let hours = Number(match[1]);
  const minutes = match[2];
  const meridiem = match[3]?.toLowerCase();
  if (meridiem) {
    if (meridiem === "p" && hours < 12) hours += 12;
    if (meridiem === "a" && hours === 12) hours = 0;
  }
  if (!Number.isFinite(hours) || hours > 23) return "";
  return `${String(hours).padStart(2, "0")}:${minutes}`;
}

// Converts one row of MasjidBoard's directory (a positional array) into a clean named record. Returns null for incomplete rows.
function parseDirectoryEntry(raw: unknown): MasjidDirectoryEntry | null {
  if (!Array.isArray(raw)) return null;
  const name = displayName(raw[0]);
  const lat = Number(raw[1]);
  const lng = Number(raw[2]);
  const boardId = typeof raw[9] === "string" ? raw[9].trim() : "";
  if (!name || !boardId || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  return {
    name,
    town: displayName(raw[5]),
    lat,
    lng,
    boardId,
    nextSalah: displayName(raw[4]),
    nextTime: cleanTime(raw[3]),
    ladies: displayName(raw[6]).toLowerCase() === "yes",
  };
}

// Downloads the full directory (about 700 masjids) from MasjidBoard.
async function fetchDirectory(): Promise<MasjidDirectoryEntry[]> {
  const res = await fetch(DIRECTORY_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    body: "map=map",
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`MasjidBoard directory failed (${res.status}).`);

  const payload = (await res.json()) as unknown;
  if (!Array.isArray(payload)) {
    throw new Error("MasjidBoard directory returned an unexpected response.");
  }
  return payload
    .map(parseDirectoryEntry)
    .filter((entry): entry is MasjidDirectoryEntry => entry !== null);
}

/** Full MasjidBoard directory, cached for 24h (in-flight requests are shared). */
export async function getMasjidDirectory(): Promise<MasjidDirectoryEntry[]> {
  const cached = store.rafiqMbDirectory;
  if (cached && Date.now() - cached.at < DIRECTORY_TTL_MS) return cached.value;

  const value = fetchDirectory();
  store.rafiqMbDirectory = { at: Date.now(), value };
  try {
    return await value;
  } catch (err) {
    if (store.rafiqMbDirectory?.value === value) store.rafiqMbDirectory = undefined;
    throw err;
  }
}

// Converts a raw board into athan and jamaah times for the five prayers plus Jumu'ah. Returns null if the board has no times at all.
function parseBoardTimes(boardId: string, raw: RawBoard): MasjidBoardTimes | null {
  const d = raw?.data;
  if (!d) return null;

  const pair = (athanKey: string, jamaahKey: string): SalaahPair => ({
    athan: cleanTime(d[athanKey]),
    jamaah: cleanTime(d[jamaahKey]),
  });

  const salaah: Record<SalaahKey, SalaahPair> = {
    Fajr: pair("fajrAthan", "fajrJamaah"),
    Dhuhr: pair("dhuhrAthan", "dhuhrJamaah"),
    Asr: pair("asrAthan", "asrJamaah"),
    Maghrib: pair("maghribAthan", "maghribJamaah"),
    Isha: pair("eshaAthan", "eshaJamaah"),
  };

  const jumuah = [d.jumuahTime1, d.jumuahTime2, d.jumuahTime3]
    .map(cleanTime)
    .filter((time, index, all) => time !== "" && all.indexOf(time) === index);

  const hasTimes =
    Object.values(salaah).some((p) => p.athan || p.jamaah) || jumuah.length > 0;
  if (!hasTimes) return null;

  const meta = d.meta ?? {};
  const name =
    displayName(meta.masjid) ||
    displayName(meta.masjid_name_2) ||
    displayName(meta.masjid_name_1) ||
    boardId;
  const town = displayName(meta.city);

  return {
    boardId,
    name,
    town,
    lastUpdated: typeof d.last_updated === "string" ? d.last_updated.trim() : "",
    salaah,
    jumuah,
  };
}

// Downloads one masjid's board. A 404 means the board doesn't exist.
async function fetchBoardTimes(boardId: string): Promise<MasjidBoardTimes | null> {
  const res = await fetch(`${BOARD_URL}?id=${encodeURIComponent(boardId)}`, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  // Unknown board ids return 404 { ok: false, error: "not_found" }.
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`MasjidBoard times failed (${res.status}).`);

  const raw = (await res.json()) as RawBoard;
  if (raw?.ok === false) return null;
  return parseBoardTimes(boardId, raw);
}

/** A single masjid's published times, cached for 6h. */
export async function getMasjidTimes(boardId: string): Promise<MasjidBoardTimes | null> {
  const id = boardId.trim();
  if (!id) return null;

  const cache = (store.rafiqMbBoards ??= new Map());
  const cached = cache.get(id);
  if (cached && Date.now() - cached.at < BOARD_TTL_MS) return cached.times;

  let times: MasjidBoardTimes | null = null;
  try {
    times = await fetchBoardTimes(id);
  } catch (err) {
    // Don't cache transport failures; the caller may be able to retry.
    console.warn(`MasjidBoard board ${id} unavailable`, err);
    return null;
  }
  cache.set(id, { at: Date.now(), times });
  return times;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

// Words ignored when comparing masjid names ("masjid", "musjid", "the"...), so "Masjid Quba" matches "Quba Musjid".
const GENERIC_WORDS = new Set([
  "masjid",
  "musjid",
  "masjied",
  "masjidul",
  "jaamia",
  "jamia",
  "jumma",
  "jumuah",
  "musallah",
  "musalla",
  "markaz",
  "madrasah",
  "madrassa",
  "islamic",
  "centre",
  "center",
  "the",
  "and",
  "of",
  "for",
]);

/** Lowercase, strip punctuation/parentheticals/generic words for comparison. */
function cleanName(value: string): string {
  return decodeEntities(value)
    .toLowerCase()
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word && !GENERIC_WORDS.has(word))
    .join(" ")
    .trim();
}

// The meaningful words of a name (3+ letters) as a set, for overlap scoring.
function words(value: string): Set<string> {
  return new Set(
    cleanName(value)
      .split(" ")
      .filter((word) => word.length >= 3),
  );
}

// MasjidBoard marks abandoned boards "Expired"; those are skipped.
function isExpired(entry: MasjidDirectoryEntry): boolean {
  return entry.nextSalah.toLowerCase() === "expired";
}

/** Masjids in the directory whose name or town matches the query, best first. */
export async function searchMasjids(
  query: string,
  limit = 10,
): Promise<MasjidDirectoryEntry[]> {
  const q = cleanName(query);
  if (!q) return [];

  const directory = await getMasjidDirectory();
  const qWords = words(q);
  const scored: { entry: MasjidDirectoryEntry; score: number }[] = [];

  for (const entry of directory) {
    if (isExpired(entry)) continue;

    const name = cleanName(entry.name);
    const town = cleanName(entry.town);
    let score = 0;

    if (name === q) score = 100;
    else if (name.includes(q) && q.length >= 4) score = 85;
    else if (q.includes(name) && name.length >= 4) score = 80;
    else {
      const nameWords = words(entry.name);
      const shared = [...qWords].filter((word) => nameWords.has(word)).length;
      if (shared > 0) score = Math.min(75, 35 + shared * 10);
    }

    if (town === q) score = Math.max(score, 90);
    else if (qWords.size > 0 && [...qWords].every((word) => town.includes(word))) {
      score = Math.max(score, 55);
    }

    if (score > 0) scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
  return scored.slice(0, limit).map((item) => item.entry);
}

/** Masjids within `radiusKm` of a coordinate, nearest first. */
export async function masjidsNear(
  lat: number,
  lon: number,
  radiusKm = 15,
  limit = 10,
): Promise<MasjidDirectoryEntry[]> {
  const directory = await getMasjidDirectory();
  const found: { entry: MasjidDirectoryEntry; distance: number }[] = [];

  for (const entry of directory) {
    if (isExpired(entry)) continue;
    const distance = haversineKm(lat, lon, entry.lat, entry.lng);
    if (distance <= radiusKm) found.push({ entry, distance });
  }

  found.sort((a, b) => a.distance - b.distance);
  return found.slice(0, limit).map((item) => item.entry);
}

export type FindMasjidTimesOptions = {
  /** Masjid name as the user said it, e.g. "Masjid Quba". */
  masjid?: string;
  /** Free-text area to search around, e.g. "Laudium, South Africa". */
  region?: string;
  limit?: number;
};

/**
 * Resolve a named masjid (and/or an area) to real published times.
 * With a name, matches the directory and — when a region is supplied —
 * keeps only matches within 50 km of that region's centre.
 * With only a region, returns the nearest masaajid that publish times.
 */
export async function findMasjidTimes(
  options: FindMasjidTimesOptions,
): Promise<MasjidTimesResult[]> {
  const limit = Math.min(Math.max(options.limit ?? 5, 1), 10);
  const masjid = options.masjid?.trim();
  const region = options.region?.trim();
  if (!masjid && !region) return [];

  const centre = region ? await geocodeRegion(region).catch(() => null) : null;

  let candidates: MasjidDirectoryEntry[];
  if (masjid) {
    candidates = await searchMasjids(masjid, 30);
    if (centre) {
      candidates = candidates
        .map((entry) => ({
          entry,
          distance: haversineKm(centre.lat, centre.lon, entry.lat, entry.lng),
        }))
        .filter((item) => item.distance <= 50)
        .sort((a, b) => a.distance - b.distance)
        .map((item) => item.entry);
    }
  } else if (centre) {
    candidates = await masjidsNear(centre.lat, centre.lon, 20, limit * 3);
  } else {
    return [];
  }

  const picked = candidates.slice(0, limit * 2);
  const results = await Promise.all(
    picked.map(async (entry) => {
      const times = await getMasjidTimes(entry.boardId);
      if (!times) return null;
      const distanceKm = centre
        ? Math.round(
            haversineKm(centre.lat, centre.lon, entry.lat, entry.lng) * 10,
          ) / 10
        : null;
      return { ...times, town: times.town || entry.town, distanceKm };
    }),
  );

  return results.filter((item): item is MasjidTimesResult => item !== null).slice(0, limit);
}

/**
 * Attach MasjidBoard times to OpenStreetMap masjids when there is a confident
 * name/town match within 2 km. Unmatched masjids are returned unchanged, so
 * OSM results are never mislabelled with another masjid's times.
 */
export async function attachMasjidTimes(
  masjids: Masjid[],
  region: string,
): Promise<MasjidWithSalaah[]> {
  // The geocode is only used to keep the directory warm; matching relies on
  // each masjid's own coordinates below.
  await geocodeRegion(region).catch(() => null);

  let directory: MasjidDirectoryEntry[];
  try {
    directory = await getMasjidDirectory();
  } catch {
    return masjids;
  }

  return Promise.all(
    masjids.map(async (masjid) => {
      if (masjid.lat == null || masjid.lon == null) return masjid;
      const match = bestEntryMatch(masjid, directory);
      if (!match) return masjid;
      const times = await getMasjidTimes(match.boardId);
      return times ? { ...masjid, salaah: times } : masjid;
    }),
  );
}

// Finds the directory entry that is the SAME masjid as an OpenStreetMap one: must be within 2 km and have a strongly matching name (score 80+). A wrong match would show another masjid's times, so it refuses weak matches.
function bestEntryMatch(
  masjid: Masjid,
  directory: MasjidDirectoryEntry[],
): MasjidDirectoryEntry | null {
  if (masjid.lat == null || masjid.lon == null) return null;
  const q = cleanName(masjid.name);
  if (!q) return null;

  let best: { entry: MasjidDirectoryEntry; score: number; distance: number } | null = null;

  for (const entry of directory) {
    if (isExpired(entry)) continue;
    const distance = haversineKm(masjid.lat, masjid.lon, entry.lat, entry.lng);
    if (distance > 2) continue;

    const name = cleanName(entry.name);
    const town = cleanName(entry.town);
    let score = 0;

    if (name === q) score = 100;
    else if (name.includes(q) && q.length >= 4) score = 85;
    else if (q.includes(name) && name.length >= 4) score = 80;
    else if (town === q) score = 85;

    if (score < 80) continue;
    if (!best || score > best.score || (score === best.score && distance < best.distance)) {
      best = { entry, score, distance };
    }
  }

  return best?.entry ?? null;
}
