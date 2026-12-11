// FILE: src/app/api/whatsapp/route.ts
// The WhatsApp webhook: Meta sends every incoming WhatsApp message here (POST); GET is used once to verify the address.

import { after } from "next/server";
import { isAllowed } from "@/lib/access";
import { chat } from "@/lib/agent";
import { getOrCreateUser } from "@/lib/store";
import {
  claimMessage,
  extractTextMessages,
  sendWhatsAppText,
  verifySignature,
} from "@/lib/whatsapp";

// Never cache; allow up to 60 seconds for the AI to answer.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Meta calls this once to verify the webhook URL.
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  if (
    p.get("hub.mode") === "subscribe" &&
    p.get("hub.verify_token") === process.env.WHATSAPP_VERIFY_TOKEN
  ) {
    return new Response(p.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

// An incoming message. Step 1: prove it really came from Meta (signature check).
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"))) {
    return new Response("Invalid signature", { status: 401 });
  }

  // Step 2: pull out the text messages.
  const messages = extractTextMessages(JSON.parse(raw));

  // Acknowledge fast so Meta doesn't retry; do the slow work after responding.
  after(async () => {
    for (const m of messages) {
      try {
        // Skip messages we've already handled (Meta sometimes delivers twice).
        if (!(await claimMessage(m.id))) continue; // duplicate delivery
        // Ignore numbers that aren't on the allowlist.
        if (!isAllowed(`wa:${m.from}`)) {
          console.warn("Ignoring message from a number that is not in ALLOWED_NUMBERS");
          continue;
        }
        // Find or create this person, get Rafiq's reply, and send it back on WhatsApp.
        const user = await getOrCreateUser(`wa:${m.from}`);
        const reply = await chat(user, m.text);
        await sendWhatsAppText(m.from, reply);
      } catch (err) {
        console.error("WhatsApp message failed", m.id, err);
      }
    }
  });

  return new Response("ok", { status: 200 });
}
