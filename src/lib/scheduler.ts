// FILE: src/lib/scheduler.ts
// The background clock. Every 30 seconds it sends due reminders, salaah alerts and morning briefs.
// Started by src/instrumentation.ts; also callable from /api/cron/tick.

import { chat } from "./agent";
import {
  claimBrief, claimPrayerAlert, claimReminder, dueReminders, retryReminderLater, usersWithAlerts,
} from "./data";
import { notify } from "./notify";
import { getPrayerDay, PRAYERS, type PrayerDay } from "./prayer";
import { getOrCreateUser } from "./store";
import { formatLocal, localParts, nextOccurrence, parseWhen } from "./time";
import { addReminder } from "./data";

// How often the scheduler wakes up (30 seconds).
const TICK_MS = 30_000;
// Global flags so hot reloads in development don't start a second scheduler or run two passes at once.
const g = globalThis as unknown as { rafiqScheduler?: NodeJS.Timeout; rafiqTicking?: boolean };

// Prayer times per user per local date (so we hit Aladhan once a day, not every tick).
const dayCache = new Map<string, PrayerDay>();

// Send every reminder that is due.
async function sendReminders(now: number) {
  for (const r of dueReminders(now)) {
    // Claim it first so two overlapping passes can't both send it.
    if (!claimReminder(r.id)) continue;
    const user = await getOrCreateUser(r.user_id);
    // Send the reminder to the user's chat; a failure counts as not delivered instead of crashing the loop.
    const delivered = await notify(r.user_id, `⏰ Reminder: ${r.text}`).catch((err) => {
      console.error("Reminder send failed", r.id, err);
      return false;
    });
    if (!delivered) {
      // Delivery failed: try again in 2 minutes.
      retryReminderLater(r, 2 * 60_000);
      continue;
    }
    // Repeating reminder: schedule the next occurrence (skipping any missed during downtime).
    if (r.recur) {
      const tz = user.timezone ?? "UTC";
      let next = nextOccurrence(r.due_at, r.recur, tz);
      while (next <= now) next = nextOccurrence(next, r.recur, tz); // catch up after downtime
      addReminder(r.user_id, r.text, next, r.recur);
    }
  }
}

// Send "Maghrib in 10 min" style alerts to users who turned them on.
async function sendPrayerAlerts(now: number) {
  for (const u of usersWithAlerts()) {
    if (!u.prayer_alert_minutes) continue;
    const local = localParts(now, u.timezone);
    // Cache key: this user on this local date.
    const key = `${u.id}|${local.date}`;
    let day = dayCache.get(key);
    if (!day) {
      const [y, m, d] = local.date.split("-");
      day = (await getPrayerDay(u.region, u.timezone, `${d}-${m}-${y}`).catch(() => null)) ?? undefined;
      if (!day) continue;
      dayCache.set(key, day);
      if (dayCache.size > 500) dayCache.clear();
    }
    // For each prayer, work out when it starts and the earliest moment its alert should go out.
    for (const name of PRAYERS) {
      const at = parseWhen(`${local.date}T${day.timings[name]}`, u.timezone);
      if (at === null) continue;
      const alertFrom = at - u.prayer_alert_minutes * 60_000;
      // Inside the alert window and not yet sent today: send it (claimPrayerAlert prevents duplicates).
      if (now >= alertFrom && now < at && claimPrayerAlert(u.id, local.date, name)) {
        const mins = Math.max(1, Math.round((at - now) / 60_000));
        await notify(u.id, `🕌 ${name} is in ${mins} min (${day.timings[name]}).`).catch((err) =>
          console.error("Prayer alert failed", err),
        );
      }
    }
  }
}

// Send the morning brief to users at the time they chose.
async function sendBriefs(now: number) {
  for (const u of usersWithAlerts()) {
    if (!u.morning_brief) continue;
    const local = localParts(now, u.timezone);
    // Today's brief time in the user's own timezone.
    const due = parseWhen(`${local.date}T${u.morning_brief}`, u.timezone);
    // Only within 90 minutes after the chosen time, so a late restart doesn't send a stale "morning" brief.
    if (due === null || now < due || now > due + 90 * 60_000) continue;
    if (!claimBrief(u.id, local.date)) continue;
    try {
      const user = await getOrCreateUser(u.id);
      // Ask the assistant to build the brief by calling its day_overview tool. `internal: true` stops this instruction showing up as something the user said.
      const text = await chat(
        user,
        "[Scheduled morning brief] Call day_overview for today and send the user a short, friendly brief: events with times, reminders, salaah times, and anything urgent in unread email. Max ~10 lines.",
        { internal: true },
      );
      // chat() already saved the reply to history; only push it to the user's channel here.
      const { sendProactive } = await import("./whatsapp");
      if (u.id.startsWith("wa:")) await sendProactive(u.id.slice(3), text);
      console.log(`Morning brief sent to ${u.id} (${formatLocal(now, u.timezone)})`);
    } catch (err) {
      console.error("Morning brief failed", u.id, err);
    }
  }
}

/** One pass over everything that might be due. Safe to call repeatedly. */
export async function tick() {
  // If the previous pass is still running, skip this one rather than overlap.
  if (g.rafiqTicking) return;
  g.rafiqTicking = true;
  const now = Date.now();
  try {
    await sendReminders(now);
    await sendPrayerAlerts(now);
    await sendBriefs(now);
  } catch (err) {
    console.error("Scheduler tick failed", err);
  } finally {
    g.rafiqTicking = false;
  }
}

// Starts the 30-second timer (once). `unref` lets the process exit normally even though the timer exists.
export function startScheduler() {
  if (g.rafiqScheduler) return; // already running (dev hot-reload)
  g.rafiqScheduler = setInterval(() => void tick(), TICK_MS);
  g.rafiqScheduler.unref?.();
  console.log("Rafiq scheduler started (reminders, salaah alerts, morning brief).");
}
