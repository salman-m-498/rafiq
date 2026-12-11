// FILE: src/lib/prayer.ts
// Calculated salaah times from the free Aladhan service (aladhan.com) for any region the user types.

// The five daily prayers (Sunrise is shown too, but isn't a prayer).
export const PRAYERS = ["Fajr", "Dhuhr", "Asr", "Maghrib", "Isha"] as const;
// One of the five prayer names.
export type PrayerName = (typeof PRAYERS)[number];

// Everything we return for one day: region, timezone, date, Hijri date, calculation method, the six times, and which prayer is next.
export type PrayerDay = {
  region: string;
  timezone: string;
  date: string; // DD-MM-YYYY, in the region's timezone
  hijri: string | null;
  method: string | null;
  timings: Record<"Fajr" | "Sunrise" | "Dhuhr" | "Asr" | "Maghrib" | "Isha", string>;
  next: { name: PrayerName; time: string; tomorrow: boolean };
};

// What the date and clock read in a given timezone right now (used to find "today" and "the next prayer").
function localParts(timeZone: string, now = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.day}-${p.month}-${p.year}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

// "05:12" -> minutes since midnight, so times can be compared.
const toMinutes = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

// Aladhan can return values like "05:12 (SAST)"; keep only HH:MM.
const clean = (t: string) => t.slice(0, 5);

// The part of Aladhan's reply we use.
type AladhanResponse = {
  code: number;
  data?: {
    timings: Record<string, string>;
    date?: { hijri?: { day: string; month: { en: string }; year: string } };
    meta?: { timezone: string; method?: { name: string } };
  };
};

/**
 * Fetch today's prayer times for a free-text region such as "Johannesburg, South Africa".
 * Returns null when the region can't be resolved. `knownTimezone` lets us ask for the
 * correct local date; the first lookup for a new region omits the date.
 */
export async function getPrayerDay(
  region: string,
  knownTimezone?: string | null,
  /** DD-MM-YYYY. Defaults to today in the region's timezone. */
  forDate?: string,
): Promise<PrayerDay | null> {
  // Which date to ask for: a specific one if given, otherwise today in the region's timezone (or let Aladhan decide on the first lookup).
  const datePart = forDate ? `/${forDate}` : knownTimezone ? `/${localParts(knownTimezone).date}` : "";
  // Aladhan resolves the address to coordinates and picks a calculation method for that area itself.
  const url = `https://api.aladhan.com/v1/timingsByAddress${datePart}?address=${encodeURIComponent(region)}`;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) return null;
  const json = (await res.json()) as AladhanResponse;
  // Anything other than a clean answer with a timezone means "couldn't resolve that place".
  if (json.code !== 200 || !json.data?.meta?.timezone) return null;

  const t = json.data.timings;
  const timezone = json.data.meta.timezone;
  // Keep the six times as plain HH:MM.
  const timings = {
    Fajr: clean(t.Fajr),
    Sunrise: clean(t.Sunrise),
    Dhuhr: clean(t.Dhuhr),
    Asr: clean(t.Asr),
    Maghrib: clean(t.Maghrib),
    Isha: clean(t.Isha),
  };

  const { date, minutes } = localParts(timezone);
  // Work out the next prayer: the first one later than the current local time, otherwise tomorrow's Fajr.
  let next: PrayerDay["next"] = { name: "Fajr", time: timings.Fajr, tomorrow: true };
  for (const name of PRAYERS) {
    if (toMinutes(timings[name]) > minutes) {
      next = { name, time: timings[name], tomorrow: false };
      break;
    }
  }

  // Assemble the answer, including a readable Hijri date like "29 Jumada al-Awwal 1448 AH".
  const h = json.data.date?.hijri;
  return {
    region,
    timezone,
    date,
    hijri: h ? `${h.day} ${h.month.en} ${h.year} AH` : null,
    method: json.data.meta.method?.name ?? null,
    timings,
    next,
  };
}
