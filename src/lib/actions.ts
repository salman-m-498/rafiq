// FILE: src/lib/actions.ts
// THE SAFETY GATE. Anything with side effects (sending email, inviting people, deleting events) is saved as a
// "pending action" and only executes after the user replies a plain yes. This is plain code, so the AI cannot
// bypass it.

import { createEvent, deleteEvent, type NewEvent } from "./calendar";
import { getPending, resolvePending } from "./data";
import { sendEmail, type OutgoingMail } from "./mail";
import { pickAccount, type Provider } from "./oauth";

// The three kinds of action that wait for confirmation, with all the data needed to carry them out later.
export type PendingPayload =
  | { kind: "send_email"; provider: Provider; mail: OutgoingMail }
  | { kind: "create_event"; provider: Provider; event: NewEvent }
  | { kind: "delete_event"; provider: Provider; eventId: string; title: string };

// Replies that count as approval. Deliberately short and unambiguous.
const YES = new Set([
  "yes", "y", "yeah", "yep", "yup", "ok", "okay", "sure", "send", "send it", "go ahead", "do it",
  "confirm", "confirmed", "yes please", "yes send it", "yes send", "yes go ahead", "please send",
  "approve", "approved", "👍", "✅", "👌",
]);
// Replies that count as refusal.
const NO = new Set([
  "no", "n", "nope", "cancel", "stop", "discard", "dont", "don't", "no thanks", "no thank you",
  "do not send", "dont send", "don't send", "never mind", "nevermind", "❌", "👎",
]);

/** Only short, unambiguous replies count; anything longer goes to the model as an edit request. */
export function parseDecision(text: string): "yes" | "no" | null {
  // Normalise: trim spaces, lower-case, drop trailing . or ! so "Yes!" works.
  const t = text.trim().toLowerCase().replace(/[.!]+$/g, "");
  if (YES.has(t)) return "yes";
  if (NO.has(t)) return "no";
  return null;
}

// True if the user has an action waiting for their yes/no.
export const hasPending = (userId: string) => Boolean(getPending(userId));

/** Runs (or discards) the user's waiting action. Returns the message to show them. */
export async function decidePending(userId: string, decision: "yes" | "no"): Promise<string | null> {
  // Find the newest unexpired waiting action for this user.
  const p = getPending(userId);
  if (!p) return null;

  // Refused: mark it cancelled; nothing is sent or changed.
  if (decision === "no") {
    resolvePending(p.id, "cancelled");
    return "Okay, cancelled. Nothing was sent or changed.";
  }
  // Mark it done BEFORE executing, atomically, so a double-tapped "yes" can't send the email twice.
  if (!resolvePending(p.id, "done")) return null; // someone else already handled it

  try {
    // Unpack the saved details of what to do.
    const payload = JSON.parse(p.payload) as PendingPayload;
    // Find the user's connected Google/Microsoft account for this action.
    const account = pickAccount(userId, payload.provider);
    // Send the email exactly as it was shown to the user.
    if (payload.kind === "send_email") {
      await sendEmail(account, payload.mail);
      return `Sent to ${payload.mail.to.join(", ")}.`;
    }
    // Create the calendar event (which emails the invites).
    if (payload.kind === "create_event") {
      await createEvent(account, payload.event);
      return `Done, "${payload.event.title}" is on your calendar and invites are going out.`;
    }
    // Remaining case: delete the calendar event.
    await deleteEvent(account, payload.eventId);
    return `Deleted "${payload.title}".`;
  // If the provider call fails, tell the user honestly instead of claiming success.
  } catch (err) {
    return `I tried, but it failed: ${err instanceof Error ? err.message : "unknown error"}. Nothing else was changed.`;
  }
}
