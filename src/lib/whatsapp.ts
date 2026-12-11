// FILE: src/lib/whatsapp.ts
// Everything WhatsApp-specific: verifying messages really came from Meta, ignoring duplicates, sending text and
// template messages, and reading incoming messages.

import crypto from "node:crypto";
import { db } from "./db";

// Meta's Graph API address (version 21).
const GRAPH = "https://graph.facebook.com/v21.0";

// Proves an incoming webhook really came from Meta, using the app secret. Rejects anything unsigned or forged.
export function verifySignature(rawBody: string, header: string | null): boolean {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !header?.startsWith("sha256=")) return false;
  // What the signature should be if Meta sent it.
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const given = header.slice("sha256=".length);
  if (given.length !== expected.length) return false;
  // Constant-time comparison so timing can't leak the secret.
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/** Returns true the first time a WhatsApp message id is seen, false on webhook retries. */
export async function claimMessage(waMessageId: string): Promise<boolean> {
  const res = db
    .prepare("INSERT INTO wa_processed (wa_message_id) VALUES (?) ON CONFLICT DO NOTHING")
    .run(waMessageId);
  return Number(res.changes) > 0;
}

// The address for sending messages from your WhatsApp number.
const messagesUrl = () => `${GRAPH}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
// Logs in to Meta with your access token.
const authHeaders = () => ({
  Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
  "Content-Type": "application/json",
});

// Sends one request to Meta. Returns whether it worked plus Meta's error code on failure.
async function post(payload: Record<string, unknown>): Promise<{ ok: boolean; code?: number }> {
  const res = await fetch(messagesUrl(), {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
  });
  if (res.ok) return { ok: true };
  const text = await res.text();
  console.error("WhatsApp send failed", res.status, text);
  let code: number | undefined;
  try {
    code = (JSON.parse(text) as { error?: { code?: number } }).error?.code;
  } catch {}
  return { ok: false, code };
}

// Sends a normal text message (cut to WhatsApp's length limit).
export async function sendWhatsAppText(to: string, body: string) {
  return post({ to, type: "text", text: { body: body.slice(0, 4000) } });
}

/**
 * For messages Rafiq starts (reminders, prayer alerts, briefs). WhatsApp only allows free-form
 * text within 24h of the user's last message; after that it must be an approved template.
 * Create a template whose body is e.g. "Rafiq reminder: {{1}} Reply here to keep chatting." and set WHATSAPP_TEMPLATE_NAME.
 */
export async function sendProactive(to: string, body: string): Promise<boolean> {
  const first = await sendWhatsAppText(to, body);
  if (first.ok) return true;
  // Any failure other than "outside the 24-hour window" is not retried as a template.
  if (first.code !== 131047) return false; // 131047 = outside the 24h window
  // Template fallback needs an approved template name.
  const name = process.env.WHATSAPP_TEMPLATE_NAME;
  if (!name) {
    console.warn("Outside WhatsApp's 24h window and WHATSAPP_TEMPLATE_NAME is not set; message not sent.");
    return false;
  }
  // Template parameters may not contain newlines, tabs or 4+ spaces.
  const flat = body.replace(/[\r\n\t]+/g, " | ").replace(/ {4,}/g, "   ").slice(0, 900);
  // Send the template with the message as its {{1}} variable.
  const r = await post({
    to,
    type: "template",
    template: {
      name,
      language: { code: process.env.WHATSAPP_TEMPLATE_LANG ?? "en" },
      components: [{ type: "body", parameters: [{ type: "text", text: flat }] }],
    },
  });
  return r.ok;
}

// A WhatsApp text message: who sent it (phone number), its unique id, and the text.
export type IncomingMessage = { from: string; id: string; text: string };

// The part of Meta's webhook JSON we read.
type WebhookPayload = {
  entry?: {
    changes?: {
      value?: { messages?: { from: string; id: string; type: string; text?: { body?: string } }[] };
    }[];
  }[];
};

/** Pulls plain-text messages out of a WhatsApp webhook payload. */
export function extractTextMessages(payload: WebhookPayload): IncomingMessage[] {
  const out: IncomingMessage[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const m of change.value?.messages ?? []) {
        if (m.type === "text" && m.text?.body) out.push({ from: m.from, id: m.id, text: m.text.body });
      }
    }
  }
  return out;
}
