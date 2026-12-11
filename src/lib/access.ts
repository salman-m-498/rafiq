// FILE: src/lib/access.ts
// The allowlist: decides whether a given user may use Rafiq at all.

// Optional allowlist so strangers can't burn your Gemini quota or Twilio minutes.
// ALLOWED_NUMBERS=27821234567,27831112222  (digits only, country code, no +). Empty = open.
export function isAllowed(userId: string): boolean {
  // Read the comma-separated allowlist from the environment.
  const raw = process.env.ALLOWED_NUMBERS?.trim();
  // No allowlist configured: everyone is allowed (fine for testing, risky in public).
  if (!raw) return true;
  // Non-WhatsApp users (the browser chat) are never blocked by this list.
  if (!userId.startsWith("wa:")) return true; // the local web chat is yours alone
  // Turn the list into plain digit strings so "+27 82 123 4567" and "27821234567" compare equal.
  const allowed = raw.split(",").map((n) => n.replace(/\D/g, "")).filter(Boolean);
  // Strip the `wa:` prefix from the user id, keep only digits, and check it is on the list.
  return allowed.includes(userId.slice(3).replace(/\D/g, ""));
}
