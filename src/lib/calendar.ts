// FILE: src/lib/calendar.ts
// Reads, creates and deletes calendar events for Google Calendar and Outlook Calendar behind one set of functions.
// All times here are UTC milliseconds.

import { api, type Account } from "./oauth";

// An event as Rafiq sees it.
export type CalEvent = {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  location?: string;
  attendees?: string[];
};
// An event Rafiq is about to create.
export type NewEvent = {
  title: string;
  startMs: number;
  endMs: number;
  attendees?: string[];
  location?: string;
  description?: string;
};

// Base web addresses of the Google Calendar and Microsoft Graph APIs.
const GCAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const GRAPH = "https://graph.microsoft.com/v1.0";

// Shape of an event as Google returns it.
type GEvent = {
  id: string;
  status?: string;
  summary?: string;
  location?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: { email?: string }[];
};

// Lists events between two moments (up to 50).
export async function listEvents(a: Account, fromMs: number, toMs: number): Promise<CalEvent[]> {
  if (a.provider === "google") {
    const q = new URLSearchParams({
      timeMin: new Date(fromMs).toISOString(),
      timeMax: new Date(toMs).toISOString(),
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "50",
    });
    // Google: fetch events, drop cancelled ones, and convert to our format.
    const res = await api<{ items?: GEvent[] }>(a, `${GCAL}?${q}`);
    return (res.items ?? [])
      .filter((e) => e.status !== "cancelled")
      .map((e) => ({
        id: e.id,
        title: e.summary ?? "(no title)",
        // All-day events carry `date` (midnight UTC) rather than `dateTime`.
        startMs: Date.parse(e.start?.dateTime ?? `${e.start?.date}T00:00:00Z`),
        endMs: Date.parse(e.end?.dateTime ?? `${e.end?.date}T00:00:00Z`),
        location: e.location || undefined,
        attendees: e.attendees?.map((x) => x.email ?? "").filter(Boolean),
      }));
  }

  // Outlook path: shape of an Outlook event.
  type MEvent = {
    id: string;
    subject?: string;
    start: { dateTime: string };
    end: { dateTime: string };
    location?: { displayName?: string };
    attendees?: { emailAddress?: { address?: string } }[];
  };
  const q = new URLSearchParams({
    startDateTime: new Date(fromMs).toISOString(),
    endDateTime: new Date(toMs).toISOString(),
    $orderby: "start/dateTime",
    $top: "50",
  });
  // Outlook: ask for the calendar view in UTC so times are unambiguous.
  const res = await api<{ value: MEvent[] }>(a, `${GRAPH}/me/calendarView?${q}`, {
    headers: { Prefer: 'outlook.timezone="UTC"' },
  });
  return res.value.map((e) => ({
    id: e.id,
    title: e.subject || "(no title)",
    startMs: Date.parse(`${e.start.dateTime.replace(/Z$/, "")}Z`),
    endMs: Date.parse(`${e.end.dateTime.replace(/Z$/, "")}Z`),
    location: e.location?.displayName || undefined,
    attendees: e.attendees?.map((x) => x.emailAddress?.address ?? "").filter(Boolean),
  }));
}

// Creates an event. `sendUpdates=all` (Google) means invitations are emailed to attendees automatically.
export async function createEvent(a: Account, ev: NewEvent): Promise<{ id: string }> {
  const start = new Date(ev.startMs).toISOString();
  const end = new Date(ev.endMs).toISOString();
  if (a.provider === "google") {
    const created = await api<GEvent>(a, `${GCAL}?sendUpdates=all`, {
      method: "POST",
      json: {
        summary: ev.title,
        description: ev.description,
        location: ev.location,
        start: { dateTime: start },
        end: { dateTime: end },
        attendees: ev.attendees?.map((email) => ({ email })),
      },
    });
    return { id: created.id };
  }
  // Outlook version of event creation.
  const created = await api<{ id: string }>(a, `${GRAPH}/me/events`, {
    method: "POST",
    json: {
      subject: ev.title,
      body: ev.description ? { contentType: "Text", content: ev.description } : undefined,
      location: ev.location ? { displayName: ev.location } : undefined,
      start: { dateTime: start.replace("Z", ""), timeZone: "UTC" },
      end: { dateTime: end.replace("Z", ""), timeZone: "UTC" },
      attendees: ev.attendees?.map((address) => ({ emailAddress: { address }, type: "required" })),
    },
  });
  return { id: created.id };
}

// Deletes an event (Google also notifies attendees).
export async function deleteEvent(a: Account, id: string): Promise<void> {
  if (a.provider === "google") {
    await api(a, `${GCAL}/${encodeURIComponent(id)}?sendUpdates=all`, { method: "DELETE" });
    return;
  }
  await api(a, `${GRAPH}/me/events/${encodeURIComponent(id)}`, { method: "DELETE" });
}
