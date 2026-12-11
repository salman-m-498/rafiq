// FILE: src/lib/store.ts
// Small helpers for the users and messages tables (who the user is, their region, their chat history).

import { db } from "./db";

// A message is either from the user or from Rafiq.
export type ChatRole = "user" | "assistant";
// One line of chat history.
export type ChatMessage = { role: ChatRole; content: string };
// A user as stored: id (e.g. wa:2782...), saved region text, and the region's timezone.
export type UserRow = { id: string; region: string | null; timezone: string | null };

// Fetch the user's row, creating it first if this is their first message.
export async function getOrCreateUser(id: string): Promise<UserRow> {
  // Insert the user; if the id already exists, do nothing.
  db.prepare("INSERT INTO users (id) VALUES (?) ON CONFLICT (id) DO NOTHING").run(id);
  const row = db
    .prepare("SELECT id, region, timezone FROM users WHERE id = ?")
    .get(id) as unknown as UserRow | undefined;
  return row!;
}

// Save the user's region and its timezone (found when the region was verified).
export async function setUserRegion(id: string, region: string, timezone: string | null) {
  db.prepare("UPDATE users SET region = ?, timezone = ? WHERE id = ?").run(region, timezone, id);
}

// Append one message to the user's saved chat history.
export async function addMessage(userId: string, role: ChatRole, content: string) {
  db.prepare("INSERT INTO messages (user_id, role, content) VALUES (?, ?, ?)").run(
    userId,
    role,
    content,
  );
}

// Load the most recent messages (default 40) in oldest-to-newest order, to give the AI context.
export async function getMessages(userId: string, limit = 40): Promise<ChatMessage[]> {
  const rows = db
    .prepare(
      `SELECT role, content FROM messages
       WHERE user_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    )
    .all(userId, limit) as unknown as ChatMessage[];
  // The query fetched newest-first; flip it so the conversation reads in order.
  return rows.reverse();
}
