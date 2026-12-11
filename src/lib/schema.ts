// FILE: src/lib/schema.ts
// The database layout: one block of SQL that creates every table if it doesn't exist. Run on every start, so the
// database builds itself and old databases gain new tables automatically.

// Single source of truth for the database schema. It runs automatically every time the
// database is opened (all statements are IF NOT EXISTS), so "no such table" can't happen
// after an upgrade. `npm run db:migrate` still works and just opens the DB once.
export const SCHEMA = `
-- One row per person: web visitor (random id) or WhatsApp user (wa:<number>). Region/timezone drive salaah times.
CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  region      TEXT,
  timezone    TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Chat history, shared by web chat, WhatsApp and phone calls.
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS messages_user_created_idx ON messages (user_id, created_at);

-- WhatsApp webhook retries: remember which message ids we've already handled.
CREATE TABLE IF NOT EXISTS wa_processed (
  wa_message_id TEXT PRIMARY KEY,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Connected Gmail/Outlook/Calendar accounts. Tokens are AES-256-GCM encrypted.
CREATE TABLE IF NOT EXISTS accounts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider      TEXT NOT NULL CHECK (provider IN ('google', 'microsoft')),
  email         TEXT,
  refresh_token TEXT NOT NULL,
  access_token  TEXT,
  expires_at    INTEGER,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, provider)
);

-- Reminders. status: pending -> sent (or cancelled). recur makes the scheduler create the next one after sending.
CREATE TABLE IF NOT EXISTS reminders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  due_at     INTEGER NOT NULL,            -- epoch ms (UTC)
  recur      TEXT CHECK (recur IN ('daily', 'weekdays', 'weekly')),
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'cancelled')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS reminders_due_idx ON reminders (status, due_at);

-- Anything with side effects (send email, invite people, delete event) waits here until
-- the user says yes.
CREATE TABLE IF NOT EXISTS pending_actions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  summary    TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Things the user asked Rafiq to remember.
CREATE TABLE IF NOT EXISTS facts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fact       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Per-user alert settings and the date of the last morning brief (prevents sending twice a day).
CREATE TABLE IF NOT EXISTS user_settings (
  user_id              TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  prayer_alert_minutes INTEGER,           -- null = off
  morning_brief        TEXT,              -- 'HH:MM' local time, null = off
  last_brief_date      TEXT
);

-- Recent id-bearing tool results (emails, events) so "reply to the second one" works next turn.
CREATE TABLE IF NOT EXISTS tool_context (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tool       TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Records which prayer alerts were already sent each day, so none is sent twice.
CREATE TABLE IF NOT EXISTS prayer_alerts_sent (
  user_id TEXT NOT NULL,
  date    TEXT NOT NULL,
  prayer  TEXT NOT NULL,
  PRIMARY KEY (user_id, date, prayer)
);
`;
