// FILE: src/lib/time.ts
// Time-zone maths with no extra libraries. Converts between a user's local clock time and UTC, handles daylight
// saving, and works out when repeating reminders fire next.

// Timezone helpers without dependencies. The model deals in local wall-clock strings
// ("2026-12-10T14:30"); we convert to UTC here so it never has to do timezone maths.

// A calendar date and clock time split into numbers.
type Parts = { y: number; mo: number; d: number; h: number; mi: number; s: number };

// What the wall clock reads in timezone `tz` at the moment `ms` (milliseconds since 1970 UTC).
function partsIn(ms: number, tz: string): Parts {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

// How far ahead of UTC the timezone is at that moment (handles daylight saving).
function offsetMs(ms: number, tz: string): number {
  const p = partsIn(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

// Pattern for local times written as 2026-12-10T14:30 (seconds optional).
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Accepts "YYYY-MM-DDTHH:mm" (interpreted in `tz`) or a full ISO string with Z / offset.
 * Returns epoch ms, or null if it can't be parsed.
 */
export function parseWhen(input: string, tz: string): number | null {
  // Try the local format first; if it isn't one, accept a full ISO time with an explicit Z or +02:00 offset.
  const s = input.trim();
  const m = LOCAL_RE.exec(s);
  if (!m) {
    if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return null;
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : t;
  }
  // Treat the local time as if it were UTC, then subtract the zone's offset. Done twice so daylight-saving boundaries come out right.
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
  const guess = naive - offsetMs(naive, tz);
  return naive - offsetMs(guess, tz);
}

// Breaks a moment into the user's local date, time, weekday and minutes-since-midnight.
export function localParts(ms: number, tz: string) {
  const p = partsIn(ms, tz);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
  const time = `${pad(p.h)}:${pad(p.mi)}`;
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long" }).format(
    new Date(ms),
  );
  return { date, time, weekday, iso: `${date}T${time}`, minutes: p.h * 60 + p.mi };
}

/** "Thursday 10 Dec, 14:30" */
export function formatLocal(ms: number, tz: string): string {
  const l = localParts(ms, tz);
  const d = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    day: "numeric",
    month: "short",
  }).format(new Date(ms));
  return `${l.weekday} ${d}, ${l.time}`;
}

/** Start of the given local date (YYYY-MM-DD) as epoch ms. */
export function startOfLocalDay(date: string, tz: string): number {
  return parseWhen(`${date}T00:00`, tz)!;
}

/** Same wall-clock time, `days` later (handles DST correctly). */
export function addLocalDays(ms: number, days: number, tz: string): number {
  const l = localParts(ms, tz);
  const [y, mo, d] = l.date.split("-").map(Number);
  const moved = new Date(Date.UTC(y, mo - 1, d + days));
  const date = moved.toISOString().slice(0, 10);
  return parseWhen(`${date}T${l.time}`, tz)!;
}

// When a repeating reminder should fire next: tomorrow, next week, or the next weekday (skipping Saturday and Sunday).
export function nextOccurrence(
  dueMs: number,
  recur: "daily" | "weekdays" | "weekly",
  tz: string,
): number {
  if (recur === "weekly") return addLocalDays(dueMs, 7, tz);
  let next = addLocalDays(dueMs, 1, tz);
  if (recur === "weekdays") {
    while (["Saturday", "Sunday"].includes(localParts(next, tz).weekday)) {
      next = addLocalDays(next, 1, tz);
    }
  }
  return next;
}
