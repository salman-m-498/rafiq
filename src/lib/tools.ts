// FILE: src/lib/tools.ts
// Every ability Rafiq has. Two halves:
//   1. DECLARATIONS: the menu of tools shown to the AI (name, what it does, what inputs it needs).
//   2. runTool(): the code that actually performs a tool when the AI asks for it.
// The same list serves the chat, WhatsApp and the phone line.

import { decidePending } from "./actions";
import { createEvent, deleteEvent, listEvents, type CalEvent } from "./calendar";
import {
  addFact, addReminder, saveToolContext, cancelReminder, createPending, deleteFact, getSettings,
  listReminders, saveSettings, type Recur,
} from "./data";
import { listEmails, readEmail } from "./mail";
import { notify } from "./notify";
import {
  buildConnectUrl, configuredProviders, getAccounts, isProvider, pickAccount, removeAccount,
} from "./oauth";
import { attachMasjidTimes, findMasjidTimes } from "./masjidboard";
import { findMasjids } from "./places";
import { getPrayerDay, PRAYERS } from "./prayer";
import { setUserRegion, type UserRow } from "./store";
import { addLocalDays, formatLocal, localParts, parseWhen, startOfLocalDay } from "./time";
import { travelLinks } from "./travel";
import type { Channel } from "./prompt";

// Who is asking (the user) and through which door (text chat or a live phone call).
export type ToolContext = { user: UserRow; channel: Channel };
// What every tool returns: some text/JSON for the AI, and a flag if it failed.
type Result = { content: string; isError?: boolean };

// Wraps a successful result.
const ok = (v: unknown): Result => ({ content: JSON.stringify(v) });
// Wraps an error message the AI can read and explain to the user.
const fail = (msg: string): Result => ({ content: msg, isError: true });

// Small helpers that describe each tool input (text, number, true/false, list) in the format Gemini expects.
const S = (description: string) => ({ type: "STRING", description });
const N = (description: string) => ({ type: "NUMBER", description });
const B = (description: string) => ({ type: "BOOLEAN", description });
const LIST = (description: string) => ({ type: "ARRAY", description, items: { type: "STRING" } });
const OBJ = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "OBJECT",
  properties,
  required,
});
// Shared description for the optional "which email account" input.
const ACCOUNT = S("'google' or 'microsoft'. Optional; defaults to the connected account.");
// Reminder to the AI: times are local wall-clock strings, never UTC maths.
const WHEN = "Local time in the user's timezone as YYYY-MM-DDTHH:mm";

// The menu of tools. Each entry: a name, a description the AI reads to decide when to use it, and its inputs.
const DECLARATIONS = [
  { name: "set_region", description: "Save the user's local region (city and country, e.g. 'Johannesburg, South Africa'). Call as soon as they tell you where they are or say they moved. Verifies it resolves to prayer times.", parameters: OBJ({ region: S("City/area and country.") }, ["region"]) },
  { name: "get_prayer_times", description: "Today's salaah times, the next prayer and the Hijri date for the saved region.", parameters: OBJ({}) },
  { name: "find_masjids", description: "Find Masjids near the saved region. Results include the masjid's real published athan and jamaah times when it keeps a MasjidBoard Live board.", parameters: OBJ({}) },
  { name: "find_masjid_times", description: "Get the actual athan and jamaah times a specific Masjid publishes on MasjidBoard Live, or the nearest mosques that publish times. Use when the user names a mosque or asks about real jamaah times, rather than the calculated regional times.", parameters: OBJ({ masjid: S("Masjid name as the user said it, e.g. 'Masjid Quba'. Omit to list nearby mosques that publish times."), region: S("City/suburb/town to narrow the search, e.g. 'Laudium, South Africa'. With a name, only masjids within 50 km match. Omitted with a name: matches anywhere. Omitted without a name: the saved region is used.") }) },
  { name: "connect_account", description: "Get a link the user taps to connect Gmail+Google Calendar ('google') or Outlook mail+calendar ('microsoft').", parameters: OBJ({ provider: S("'google' or 'microsoft'") }, ["provider"]) },
  { name: "disconnect_account", description: "Remove a connected account from Rafiq.", parameters: OBJ({ provider: S("'google' or 'microsoft'") }, ["provider"]) },
  { name: "list_emails", description: "List recent inbox emails (newest first), optionally unread only or matching a search.", parameters: OBJ({ query: S("Search text, e.g. 'from:sam invoice'. Optional."), unread_only: B("Only unread."), max: N("1-15, default 5."), account: ACCOUNT }) },
  { name: "read_email", description: "Read one email in full by id (from list_emails).", parameters: OBJ({ id: S("Email id."), account: ACCOUNT }, ["id"]) },
  { name: "compose_email", description: "Prepare an email (or a reply when reply_to_id is given). It is NOT sent: the user must confirm. After calling, show the draft and ask them to confirm.", parameters: OBJ({ to: LIST("Recipient email addresses."), subject: S("Subject."), body: S("Plain-text body, written in the user's voice, ready to send."), cc: LIST("CC addresses. Optional."), reply_to_id: S("Email id when replying. Optional."), account: ACCOUNT }, ["to", "subject", "body"]) },
  { name: "list_events", description: "List calendar events across connected calendars for a date range.", parameters: OBJ({ from_date: S("YYYY-MM-DD, default today."), days: N("Number of days, 1-14, default 1.") }) },
  { name: "create_event", description: "Create a calendar event. Checks existing events and salaah times; if there's a clash it returns the clashes instead of booking. With attendees it waits for user confirmation (invites are sent).", parameters: OBJ({ title: S("Title."), start: S(WHEN), end: S(`${WHEN}. Optional if duration_minutes given.`), duration_minutes: N("Default 60."), attendees: LIST("Attendee emails. Optional."), location: S("Optional."), description: S("Optional."), force: B("Book despite clashes. Only after the user insisted."), account: ACCOUNT }, ["title", "start"]) },
  { name: "delete_event", description: "Delete a calendar event by id (from list_events). Needs user confirmation.", parameters: OBJ({ event_id: S("Event id."), title: S("Event title, for the confirmation text."), account: ACCOUNT }, ["event_id", "title"]) },
  { name: "set_reminder", description: "Set a reminder that Rafiq will message the user at the given time.", parameters: OBJ({ text: S("What to remind them about, phrased as the message they'll receive."), when: S(WHEN), repeat: S("'daily', 'weekdays' or 'weekly'. Optional.") }, ["text", "when"]) },
  { name: "list_reminders", description: "List the user's pending reminders.", parameters: OBJ({}) },
  { name: "cancel_reminder", description: "Cancel a reminder by id.", parameters: OBJ({ id: N("Reminder id.") }, ["id"]) },
  { name: "day_overview", description: "Everything for one day in a single call: calendar events, reminders, salaah times and top unread emails. Use for 'plan my day', 'what's on today' and briefs.", parameters: OBJ({ date: S("YYYY-MM-DD, default today.") }) },
  { name: "set_preferences", description: "Turn salaah alerts and the morning brief on/off.", parameters: OBJ({ prayer_alert_minutes: N("Minutes before each prayer to alert; 0 turns alerts off."), morning_brief: S("'HH:MM' local time to receive a daily brief, or 'off'.") }) },
  { name: "remember", description: "Save a durable fact or preference the user wants you to remember.", parameters: OBJ({ fact: S("The fact, short.") }, ["fact"]) },
  { name: "forget", description: "Forget a remembered fact by id.", parameters: OBJ({ id: N("Fact id.") }, ["id"]) },
  { name: "travel_links", description: "Build pre-filled links for a flight search, bus search or ride. Does not book or pay.", parameters: OBJ({ kind: S("'flight', 'bus' or 'ride'"), from: S("Origin city/place. Optional."), to: S("Destination."), date: S("YYYY-MM-DD. Optional.") }, ["kind", "to"]) },
] as const;

// Extra tool available only during phone calls: lets the AI confirm a waiting action after the caller says yes out loud.
const VOICE_ONLY = [
  { name: "confirm_pending", description: "Carry out or cancel the action waiting for the caller's confirmation. Call with 'yes' ONLY after the caller explicitly agreed during this call.", parameters: OBJ({ decision: S("'yes' or 'no'") }, ["decision"]) },
] as const;

// Returns the tool menu for a channel (voice gets the extra confirm tool).
export function toolDeclarations(channel: Channel) {
  return [{ functionDeclarations: channel === "voice" ? [...DECLARATIONS, ...VOICE_ONLY] : [...DECLARATIONS] }];
}

// Safe input readers: take whatever the AI sent and turn it into a clean string, number or list of strings.
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strs = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x)).filter(Boolean) : []);
// A simple check that something looks like an email address.
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
// Converts 2026-12-10 into 10-12-2026, the format the prayer-time service wants.
const ddmmyyyy = (d: string) => d.split("-").reverse().join("-");
const MIN = 60_000;
// How long after each adhan we treat as "prayer time" when checking meetings for clashes (25 minutes).
const PRAYER_WINDOW = 25 * MIN; // how long after the adhan we treat the time as "prayer time"

// Many tools need the user's timezone, which comes from their saved region; stop with a clear message if there isn't one.
function needTz(user: UserRow): string {
  if (!user.timezone) throw new Error("The user has no saved region yet. Ask for their city and country first.");
  return user.timezone;
}

// Formats a calendar event into the friendly shape shown to the AI (local times).
function showEvent(e: CalEvent, tz: string, calendar: string) {
  return {
    id: e.id, title: e.title, start: formatLocal(e.startMs, tz), until: localParts(e.endMs, tz).time,
    location: e.location, attendees: e.attendees, calendar,
  };
}

// Fetches events from every connected calendar (Google and/or Outlook) and merges them in time order. A broken calendar is reported but doesn't stop the rest.
async function allEvents(user: UserRow, fromMs: number, toMs: number) {
  const accounts = getAccounts(user.id);
  const events: (CalEvent & { calendar: string })[] = [];
  const problems: string[] = [];
  for (const a of accounts) {
    try {
      for (const e of await listEvents(a, fromMs, toMs)) events.push({ ...e, calendar: a.provider });
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  events.sort((x, y) => x.startMs - y.startMs);
  return { events, problems, connected: accounts.length > 0 };
}

// Works out, for one date, the start and end of each prayer's window, used to avoid booking meetings on top of salaah.
async function prayerWindows(user: UserRow, tz: string, date: string) {
  const day = await getPrayerDay(user.region!, tz, ddmmyyyy(date));
  if (!day) return null;
  return PRAYERS.map((name) => {
    const start = parseWhen(`${date}T${day.timings[name]}`, tz)!;
    return { name, time: day.timings[name], start, end: start + PRAYER_WINDOW };
  });
}

// The tool dispatcher: one `case` per tool. Any unexpected error is caught at the bottom and returned as a normal failure message.
async function runToolInner(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<Result> {
  const { user, channel } = ctx;
  try {
    switch (name) {
      // Save where the user lives. Also proves the region works by asking the prayer-time service for it, and stores its timezone.
      case "set_region": {
        const region = str(input.region);
        if (!region) return fail("No region provided.");
        const day = await getPrayerDay(region);
        if (!day) return fail("Could not resolve that region to prayer times. Ask for a nearby city and the country.");
        await setUserRegion(user.id, region, day.timezone);
        user.region = region;
        user.timezone = day.timezone;
        return ok({ saved: region, timezone: day.timezone });
      }
      // Today's calculated salaah times for the saved region.
      case "get_prayer_times": {
        if (!user.region) return fail("No saved region yet. Ask for it first.");
        const day = await getPrayerDay(user.region, user.timezone);
        return day ? ok(day) : fail("Prayer time service unavailable.");
      }
      // Nearby Masjids, with their published jamaah times attached when MasjidBoard Live has them.
      case "find_masjids": {
        if (!user.region) return fail("No saved region yet. Ask for it first.");
        return ok(await attachMasjidTimes(await findMasjids(user.region), user.region));
      }
      // Look up the real published times for a named Masjid (or the nearest ones that publish times).
      case "find_masjid_times": {
        const masjid = str(input.masjid).trim() || undefined;
        // A named mosque is searched nationally unless an area is given; the saved region is only the fallback when browsing by area.
        const region = masjid ? str(input.region).trim() || undefined : str(input.region).trim() || user.region || undefined;
        if (!masjid && !region) return fail("Provide a Masjid name or a region to search.");
        const results = await findMasjidTimes({ masjid, region });
        if (results.length === 0) return ok({ found: false, masjid: masjid ?? null, region: region ?? null, message: "No MasjidBoard Live times found. It may not publish its jamaah times, or the name/area may differ. Try the town or a nearby larger city." });
        return ok({ found: true, masjids: results });
      }

      // Makes a signed, 15-minute link the user taps to connect Gmail/Calendar or Outlook. On a phone call the link is sent to their WhatsApp instead of being read aloud.
      case "connect_account": {
        const p = str(input.provider);
        if (!isProvider(p)) return fail("provider must be 'google' or 'microsoft'.");
        const link = buildConnectUrl(user.id, p);
        if (channel === "voice") {
          await notify(user.id, `Tap to connect your ${p === "google" ? "Gmail and Google Calendar" : "Outlook"}:\n${link}`);
          return ok({ link_sent_to_whatsapp: true });
        }
        return ok({ link, note: "Send this link to the user. It expires in 15 minutes. Tell them to tap it, approve access, and come back." });
      }
      // Removes a connected account (deletes the stored tokens).
      case "disconnect_account": {
        const p = str(input.provider);
        if (!isProvider(p)) return fail("provider must be 'google' or 'microsoft'.");
        removeAccount(user.id, p);
        return ok({ disconnected: p });
      }

      // Shows recent emails (optionally unread only or matching a search).
      case "list_emails": {
        const a = pickAccount(user.id, str(input.account));
        const mails = await listEmails(a, { query: str(input.query) || undefined, unreadOnly: input.unread_only === true, max: num(input.max) ?? 5 });
        return ok({ account: a.email ?? a.provider, emails: mails });
      }
      // Opens one email in full.
      case "read_email": {
        const a = pickAccount(user.id, str(input.account));
        const id = str(input.id);
        if (!id) return fail("id is required.");
        return ok(await readEmail(a, id));
      }
      // Prepares an email but does NOT send it: checks the addresses, saves it as a pending action, and returns the draft so the AI can show it and ask for a yes.
      case "compose_email": {
        const a = pickAccount(user.id, str(input.account));
        const to = strs(input.to);
        const cc = strs(input.cc);
        const bad = [...to, ...cc].filter((e) => !EMAIL.test(e));
        if (to.length === 0 || bad.length) return fail(`Invalid or missing recipient address${bad.length ? `: ${bad.join(", ")}` : ""}. Ask the user for the correct address.`);
        const subject = str(input.subject);
        const body = str(input.body);
        if (!subject || !body) return fail("subject and body are required.");
        const replyToId = str(input.reply_to_id) || undefined;
        const mail = { to, cc: cc.length ? cc : undefined, subject, body, replyToId };
        const summary = `From: ${a.email ?? a.provider}\nTo: ${to.join(", ")}${cc.length ? `\nCc: ${cc.join(", ")}` : ""}\nSubject: ${subject}\n\n${body}`;
        createPending(user.id, "send_email", { kind: "send_email", provider: a.provider, mail }, summary);
        return ok({ status: "awaiting_user_confirmation", draft: summary, instruction: channel === "voice" ? "Read back recipient, subject and the gist, ask 'shall I send it?', then call confirm_pending only after a clear yes." : "Show the user this draft and ask them to reply 'yes' to send or tell you what to change. It has NOT been sent." });
      }

      // Shows calendar events for 1 to 14 days.
      case "list_events": {
        const tz = needTz(user);
        const from = str(input.from_date) || localParts(Date.now(), tz).date;
        const days = Math.min(Math.max(num(input.days) ?? 1, 1), 14);
        const fromMs = startOfLocalDay(from, tz);
        const { events, problems, connected } = await allEvents(user, fromMs, addLocalDays(fromMs, days, tz));
        if (!connected) return fail("No calendar connected. Use connect_account.");
        return ok({ from, days, events: events.map((e) => showEvent(e, tz, e.calendar)), problems });
      }
      // Books a meeting. Validates times and addresses, then (unless forced) checks for clashes with existing events and prayer times first.
      case "create_event": {
        const tz = needTz(user);
        const a = pickAccount(user.id, str(input.account));
        const title = str(input.title);
        const startMs = parseWhen(str(input.start), tz);
        if (!title || startMs === null) return fail("title and a valid start (YYYY-MM-DDTHH:mm) are required.");
        const endMs = input.end ? parseWhen(str(input.end), tz) : startMs + (num(input.duration_minutes) ?? 60) * MIN;
        if (endMs === null || endMs <= startMs) return fail("end must be a valid time after start.");
        const attendees = strs(input.attendees);
        const badAtt = attendees.filter((e) => !EMAIL.test(e));
        if (badAtt.length) return fail(`Invalid attendee address: ${badAtt.join(", ")}. Ask the user.`);

        // Clash check: report conflicts instead of booking, unless the user insisted.
        if (input.force !== true) {
          const clashes: string[] = [];
          const date = localParts(startMs, tz).date;
          try {
            const windows = await prayerWindows(user, tz, date);
            for (const w of windows ?? []) {
              if (startMs < w.end && endMs > w.start) clashes.push(`${w.name} (${w.time})`);
            }
          } catch {
            // prayer lookup is best-effort; don't block booking on it
          }
          const { events } = await allEvents(user, startMs, endMs);
          for (const e of events) clashes.push(`existing event "${e.title}" ${formatLocal(e.startMs, tz)}-${localParts(e.endMs, tz).time}`);
          if (clashes.length) {
            return ok({ created: false, clashes, instruction: "Tell the user about these clashes and offer another time, or ask if they want it booked anyway. Only call again with force=true if they say so." });
          }
        }

        const event = { title, startMs, endMs, attendees: attendees.length ? attendees : undefined, location: str(input.location) || undefined, description: str(input.description) || undefined };
        const when = `${formatLocal(startMs, tz)} to ${localParts(endMs, tz).time}`;
        // Events with guests send invitations, so they wait for a yes. Events with no guests are created straight away.
        if (attendees.length) {
          createPending(user.id, "create_event", { kind: "create_event", provider: a.provider, event }, `Create "${title}" on ${when} and invite ${attendees.join(", ")}`);
          return ok({ status: "awaiting_user_confirmation", summary: `"${title}", ${when}, inviting ${attendees.join(", ")}`, instruction: channel === "voice" ? "Read it back and ask to confirm; call confirm_pending only after a clear yes." : "Ask the user to reply 'yes' to create it and send the invites. Not created yet." });
        }
        await createEvent(a, event);
        return ok({ created: true, title, when, calendar: a.provider });
      }
      // Deleting always waits for a yes.
      case "delete_event": {
        const a = pickAccount(user.id, str(input.account));
        const id = str(input.event_id);
        const title = str(input.title) || "this event";
        if (!id) return fail("event_id is required.");
        createPending(user.id, "delete_event", { kind: "delete_event", provider: a.provider, eventId: id, title }, `Delete "${title}"`);
        return ok({ status: "awaiting_user_confirmation", summary: `Delete "${title}"`, instruction: channel === "voice" ? "Ask to confirm; call confirm_pending only after a clear yes." : "Ask the user to reply 'yes' to delete. Not deleted yet." });
      }

      // Saves a reminder (optionally repeating). Rejects times in the past.
      case "set_reminder": {
        const tz = needTz(user);
        const text = str(input.text);
        const dueMs = parseWhen(str(input.when), tz);
        if (!text || dueMs === null) return fail("text and a valid when (YYYY-MM-DDTHH:mm) are required.");
        if (dueMs < Date.now() - MIN) return fail("That time is in the past. Check the date with the user.");
        const rep = str(input.repeat);
        const recur: Recur | null = rep === "daily" || rep === "weekdays" || rep === "weekly" ? rep : null;
        const id = addReminder(user.id, text, dueMs, recur);
        return ok({ id, due: formatLocal(dueMs, tz), repeat: recur });
      }
      // The user's upcoming reminders.
      case "list_reminders": {
        const tz = user.timezone ?? "UTC";
        return ok(listReminders(user.id).map((r) => ({ id: r.id, text: r.text, due: formatLocal(r.due_at, tz), repeat: r.recur })));
      }
      // Cancels a reminder by id.
      case "cancel_reminder": {
        const id = num(input.id);
        return id !== null && cancelReminder(user.id, id) ? ok({ cancelled: id }) : fail("No pending reminder with that id.");
      }

      // One-call summary of a day: calendar, reminders, salaah times and top unread emails. Each part is optional, so one failing service doesn't break the rest.
      case "day_overview": {
        const tz = needTz(user);
        const date = str(input.date) || localParts(Date.now(), tz).date;
        const fromMs = startOfLocalDay(date, tz);
        const toMs = addLocalDays(fromMs, 1, tz);
        const out: Record<string, unknown> = { date, weekday: localParts(fromMs, tz).weekday };

        const cal = await allEvents(user, fromMs, toMs);
        out.events = cal.connected ? cal.events.map((e) => showEvent(e, tz, e.calendar)) : "no calendar connected";
        if (cal.problems.length) out.calendar_problems = cal.problems;
        out.reminders = listReminders(user.id)
          .filter((r) => r.due_at >= fromMs && r.due_at < toMs)
          .map((r) => ({ id: r.id, text: r.text, at: localParts(r.due_at, tz).time }));
        try {
          const day = await getPrayerDay(user.region!, tz, ddmmyyyy(date));
          if (day) out.salaah = { ...day.timings, method: day.method, hijri: day.hijri };
        } catch {
          out.salaah = "unavailable";
        }
        if (getAccounts(user.id).length) {
          try {
            out.unread_emails = (await listEmails(pickAccount(user.id), { unreadOnly: true, max: 5 })).map((m) => ({ id: m.id, from: m.from, subject: m.subject }));
          } catch (err) {
            out.unread_emails = `unavailable: ${err instanceof Error ? err.message : "error"}`;
          }
        }
        return ok(out);
      }

      // Turn salaah alerts and the morning brief on or off. Needs a saved region so times are local.
      case "set_preferences": {
        const patch: { prayer_alert_minutes?: number | null; morning_brief?: string | null } = {};
        const mins = num(input.prayer_alert_minutes);
        if (mins !== null) patch.prayer_alert_minutes = mins <= 0 ? null : Math.min(Math.round(mins), 120);
        const brief = str(input.morning_brief).toLowerCase();
        if (brief) {
          if (brief === "off") patch.morning_brief = null;
          else if (/^([01]\d|2[0-3]):[0-5]\d$/.test(brief)) patch.morning_brief = brief;
          else return fail("morning_brief must be 'HH:MM' (24h) or 'off'.");
        }
        if ((patch.prayer_alert_minutes || patch.morning_brief) && !user.timezone) return fail("Need the user's region first so alerts use their local time.");
        saveSettings(user.id, patch);
        const s = getSettings(user.id);
        return ok({ prayer_alert_minutes: s.prayer_alert_minutes, morning_brief: s.morning_brief });
      }

      // Store a fact about the user (max 300 characters).
      case "remember": {
        const fact = str(input.fact);
        return fact ? ok({ id: addFact(user.id, fact.slice(0, 300)) }) : fail("fact is required.");
      }
      // Delete a remembered fact by id.
      case "forget": {
        const id = num(input.id);
        return id !== null && deleteFact(user.id, id) ? ok({ forgotten: id }) : fail("No fact with that id.");
      }

      // Builds flight/bus/ride links. Never books anything.
      case "travel_links": {
        const kind = str(input.kind);
        const to = str(input.to);
        if ((kind !== "flight" && kind !== "bus" && kind !== "ride") || !to) return fail("kind (flight|bus|ride) and to are required.");
        const r = await travelLinks({ kind, to, from: str(input.from) || undefined, date: str(input.date) || undefined });
        if (channel === "voice") {
          await notify(user.id, `${kind} to ${to}:\n${r.links.map((l) => `${l.label}: ${l.url}`).join("\n")}`);
          return ok({ links_sent_to_whatsapp: true, note: r.note });
        }
        return ok(r);
      }

      // PHONE CALLS ONLY: carries out or cancels the waiting action. (In text chat, yes/no is handled in plain code instead.)
      case "confirm_pending": {
        if (channel !== "voice") return fail("Not available here.");
        const d = str(input.decision).toLowerCase();
        if (d !== "yes" && d !== "no") return fail("decision must be 'yes' or 'no'.");
        const msg = await decidePending(user.id, d);
        return msg ? ok({ result: msg }) : fail("Nothing is waiting for confirmation.");
      }

      // The AI asked for a tool that doesn't exist.
      default:
        return fail(`Unknown tool ${name}`);
    }
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Tool failed");
  }
}

// Tools whose results are kept for later turns, so "reply to the second email" still has the id.
const REMEMBERED_RESULTS = new Set(["list_emails", "list_events", "day_overview", "list_reminders", "read_email"]);

// Public entry point: runs the tool, then remembers the result if it's one worth remembering.
export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<Result> {
  const result = await runToolInner(name, input, ctx);
  if (!result.isError && REMEMBERED_RESULTS.has(name)) saveToolContext(ctx.user.id, name, result.content);
  return result;
}
