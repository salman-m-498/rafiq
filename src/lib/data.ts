// FILE: src/lib/data.ts
// Database helpers for everything added after Phase 1: reminders, remembered facts, per-user settings
// (salaah alerts, morning brief), pending confirmations, and recent tool results.

import { db } from "./db";

// How a reminder repeats: every day, Monday to Friday, or weekly.
export type Recur = "daily" | "weekdays" | "weekly";
// One row of the reminders table. due_at is a UTC timestamp in milliseconds.
export type Reminder = {
  id: number;
  user_id: string;
  text: string;
  due_at: number;
  recur: Recur | null;
  status: string;
  attempts: number;
};
// A user's alert settings: minutes before each prayer to alert (null = off), morning brief time "HH:MM" (null = off), and the date the last brief was sent.
export type Settings = {
  prayer_alert_minutes: number | null;
  morning_brief: string | null;
  last_brief_date: string | null;
};

// ---- reminders ----
export function addReminder(userId: string, text: string, dueAt: number, recur: Recur | null) {
  const r = db
    .prepare("INSERT INTO reminders (user_id, text, due_at, recur) VALUES (?, ?, ?, ?)")
    .run(userId, text, dueAt, recur);
  return Number(r.lastInsertRowid);
}
// All of this user's reminders that haven't fired or been cancelled, soonest first.
export const listReminders = (userId: string) =>
  db
    .prepare("SELECT * FROM reminders WHERE user_id = ? AND status = 'pending' ORDER BY due_at")
    .all(userId) as unknown as Reminder[];
// Cancel a reminder. Matches on user id too, so nobody can cancel another user's reminder.
export function cancelReminder(userId: string, id: number): boolean {
  const r = db
    .prepare("UPDATE reminders SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'")
    .run(id, userId);
  return Number(r.changes) > 0;
}
// Reminders whose time has arrived (up to 50 per pass). The scheduler calls this every 30 seconds.
export const dueReminders = (now: number) =>
  db
    .prepare("SELECT * FROM reminders WHERE status = 'pending' AND due_at <= ? ORDER BY due_at LIMIT 50")
    .all(now) as unknown as Reminder[];
/** Atomically take a reminder so two ticks can't both send it. */
export function claimReminder(id: number): boolean {
  const r = db
    .prepare("UPDATE reminders SET status = 'sent' WHERE id = ? AND status = 'pending'")
    .run(id);
  return Number(r.changes) > 0;
}
// If sending failed, put the reminder back to try again later. Gives up after 5 attempts.
export function retryReminderLater(r: Reminder, delayMs: number) {
  if (r.attempts >= 4) return; // give up quietly after ~5 tries
  db.prepare("UPDATE reminders SET status = 'pending', attempts = attempts + 1, due_at = ? WHERE id = ?").run(
    Date.now() + delayMs,
    r.id,
  );
}

// ---- facts the assistant remembers ----
export const addFact = (userId: string, fact: string) =>
  Number(db.prepare("INSERT INTO facts (user_id, fact) VALUES (?, ?)").run(userId, fact).lastInsertRowid);
// Everything Rafiq has been asked to remember for this user.
export const listFacts = (userId: string) =>
  db.prepare("SELECT id, fact FROM facts WHERE user_id = ? ORDER BY id").all(userId) as unknown as {
    id: number;
    fact: string;
  }[];
// Forget one fact (only if it belongs to this user).
export const deleteFact = (userId: string, id: number) =>
  Number(db.prepare("DELETE FROM facts WHERE id = ? AND user_id = ?").run(id, userId).changes) > 0;

// ---- settings ----
export function getSettings(userId: string): Settings {
  const row = db
    .prepare("SELECT prayer_alert_minutes, morning_brief, last_brief_date FROM user_settings WHERE user_id = ?")
    .get(userId) as unknown as Settings | undefined;
  return row ?? { prayer_alert_minutes: null, morning_brief: null, last_brief_date: null };
}
// Change alert settings; only the fields provided are changed.
export function saveSettings(userId: string, patch: Partial<Omit<Settings, "last_brief_date">>) {
  db.prepare("INSERT INTO user_settings (user_id) VALUES (?) ON CONFLICT DO NOTHING").run(userId);
  const cur = getSettings(userId);
  const next = { ...cur, ...patch };
  db.prepare("UPDATE user_settings SET prayer_alert_minutes = ?, morning_brief = ? WHERE user_id = ?").run(
    next.prayer_alert_minutes,
    next.morning_brief,
    userId,
  );
}
// Record that today's morning brief is being sent. Returns false if it was already sent today, preventing duplicates.
export function claimBrief(userId: string, date: string): boolean {
  const r = db
    .prepare("UPDATE user_settings SET last_brief_date = ? WHERE user_id = ? AND COALESCE(last_brief_date, '') != ?")
    .run(date, userId, date);
  return Number(r.changes) > 0;
}
// Record that this prayer's alert was sent today. Returns false if already sent, preventing duplicate alerts.
export function claimPrayerAlert(userId: string, date: string, prayer: string): boolean {
  const r = db
    .prepare("INSERT INTO prayer_alerts_sent (user_id, date, prayer) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
    .run(userId, date, prayer);
  return Number(r.changes) > 0;
}
// Every user who has salaah alerts or a morning brief turned on (and a known timezone).
export const usersWithAlerts = () =>
  db
    .prepare(
      `SELECT u.id, u.region, u.timezone, s.prayer_alert_minutes, s.morning_brief
       FROM users u JOIN user_settings s ON s.user_id = u.id
       WHERE u.timezone IS NOT NULL AND (s.prayer_alert_minutes IS NOT NULL OR s.morning_brief IS NOT NULL)`,
    )
    .all() as unknown as {
    id: string;
    region: string;
    timezone: string;
    prayer_alert_minutes: number | null;
    morning_brief: string | null;
  }[];

// ---- pending confirmations ----
export type Pending = { id: number; user_id: string; kind: string; payload: string; summary: string };
// Save an action that needs confirmation. Any older waiting action is cancelled first, so "yes" always means the most recent one. Expires after 30 minutes.
export function createPending(userId: string, kind: string, payload: unknown, summary: string): number {
  db.prepare("UPDATE pending_actions SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'").run(userId);
  const r = db
    .prepare("INSERT INTO pending_actions (user_id, kind, payload, summary, expires_at) VALUES (?, ?, ?, ?, ?)")
    .run(userId, kind, JSON.stringify(payload), summary, Date.now() + 30 * 60_000);
  return Number(r.lastInsertRowid);
}
// The user's newest unexpired waiting action, if any.
export const getPending = (userId: string) =>
  db
    .prepare(
      "SELECT id, user_id, kind, payload, summary FROM pending_actions WHERE user_id = ? AND status = 'pending' AND expires_at > ? ORDER BY id DESC LIMIT 1",
    )
    .get(userId, Date.now()) as unknown as Pending | undefined;
/** Returns true only for the caller that actually flips it, so an action can't run twice. */
export function resolvePending(id: number, status: "done" | "cancelled"): boolean {
  return (
    Number(db.prepare("UPDATE pending_actions SET status = ? WHERE id = ? AND status = 'pending'").run(status, id).changes) > 0
  );
}

// ---- recent tool results (so ids survive between turns) ----
export function saveToolContext(userId: string, tool: string, content: string) {
  db.prepare("INSERT INTO tool_context (user_id, tool, content, created_at) VALUES (?, ?, ?, ?)").run(
    userId, tool, content.slice(0, 3500), Date.now(),
  );
  db.prepare(
    "DELETE FROM tool_context WHERE user_id = ? AND id NOT IN (SELECT id FROM tool_context WHERE user_id = ? ORDER BY id DESC LIMIT 12)",
  ).run(userId, userId);
}
// Fetch the last few tool results from the past 12 hours, oldest first, to give the AI context.
export const recentToolContext = (userId: string, withinMs = 12 * 3600_000) =>
  (
    db
      .prepare("SELECT tool, content FROM tool_context WHERE user_id = ? AND created_at > ? ORDER BY id DESC LIMIT 3")
      .all(userId, Date.now() - withinMs) as unknown as { tool: string; content: string }[]
  ).reverse();
