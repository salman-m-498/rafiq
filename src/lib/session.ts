// FILE: src/lib/session.ts
// Identifies a browser visitor of the web chat using an anonymous cookie (no login).

import { cookies } from "next/headers";
import { randomUUID } from "node:crypto";

// Name of the cookie that stores the visitor's random id.
const COOKIE = "rafiq_uid";

// Phase 1: anonymous per-browser identity. Real accounts/auth arrive with the
// Gmail and Calendar phases, where OAuth tokens need a proper owner.
export async function getUserId(): Promise<string> {
  // Open this request's cookie jar.
  const jar = await cookies();
  // Look for an id we already gave this browser.
  const existing = jar.get(COOKIE)?.value;
  // Returning visitor: reuse their id so their history and region persist.
  if (existing) return existing;
  // New visitor: invent a random id that can't be guessed.
  const id = randomUUID();
  // Save it for a year. httpOnly = page scripts can't read it; sameSite=lax = not sent on cross-site posts;
  // secure = only over https in production.
  jar.set(COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return id;
}
