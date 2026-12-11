// FILE: src/lib/notify.ts
// Sends a message FROM Rafiq to a user without them asking (reminders, alerts, links).

import { addMessage } from "./store";
import { sendProactive } from "./whatsapp";

/** Push a message to a user on whichever channel they live on, and keep it in their history. */
export async function notify(userId: string, text: string): Promise<boolean> {
  // Web-chat users have no push channel: their message just appears in history next time they open it.
  let delivered = true;
  // WhatsApp users: send via WhatsApp (falls back to an approved template outside the 24-hour window).
  if (userId.startsWith("wa:")) delivered = await sendProactive(userId.slice(3), text);
  // Only record it in history if it was actually sent.
  if (delivered) await addMessage(userId, "assistant", text);
  return delivered;
}
