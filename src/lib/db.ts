// FILE: src/lib/db.ts
// Opens the one SQLite database (data/rafiq.db) and exposes it as `db`. Creates all tables on first open.

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { SCHEMA } from "./schema";

// In development Next.js reloads code often; keeping the connection on `globalThis` stops us opening a new one each reload.
const globalForDb = globalThis as unknown as { rafiqDb?: DatabaseSync };

// Works out where the database file lives: DATABASE_PATH if set, otherwise ./data/rafiq.db.
function databaseFile(): string {
  const configured = process.env.DATABASE_PATH;
  if (!configured) return join(process.cwd(), "data", "rafiq.db");
  // The DB is created at runtime and must never be traced into the build output.
  return isAbsolute(configured)
    ? configured
    : join(/*turbopackIgnore: true*/ process.cwd(), configured);
}

// The resolved path, exported so scripts can print it.
export const databasePath = databaseFile();

// Creates the data folder, opens the file, applies settings, and creates any missing tables.
function openDatabase(): DatabaseSync {
  mkdirSync(dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  // WAL = safer concurrent reads/writes; foreign_keys = enforce links between tables;
  // busy_timeout = wait up to 5s instead of failing if another process (e.g. the voice server) is writing.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  // Create every table that doesn't exist yet. Safe to run on every start, which is why "no such table" can't happen.
  db.exec(SCHEMA);
  return db;
}

// The shared connection: reuse the existing one if present, otherwise open a new one.
export const db = globalForDb.rafiqDb ?? openDatabase();

// Remember the connection globally (development only) so hot reloads reuse it.
if (process.env.NODE_ENV !== "production") globalForDb.rafiqDb = db;
