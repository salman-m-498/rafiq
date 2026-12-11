// FILE: src/app/api/chat/route.ts
// The web chat's "send a message" endpoint (POST /api/chat). Used by the page in src/app/page.tsx.

import { NextResponse } from "next/server";
import { getUserId } from "@/lib/session";
import { getOrCreateUser } from "@/lib/store";
import { chat } from "@/lib/agent";

// Never cache this; allow up to 60 seconds because the AI may call several tools.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Receives { message }, returns { reply, region }.
export async function POST(req: Request) {
  // Read and validate the message: must be text, not empty, at most 4000 characters.
  const body = (await req.json().catch(() => null)) as { message?: unknown } | null;
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) return NextResponse.json({ error: "Message is required." }, { status: 400 });
  if (message.length > 4000) {
    return NextResponse.json({ error: "Message is too long." }, { status: 400 });
  }

  try {
    // Identify the visitor by their cookie, run the conversation, and return the reply.
    const user = await getOrCreateUser(await getUserId());
    const reply = await chat(user, message);
    // `user` is mutated by set_region, so this reflects any region saved this turn.
    return NextResponse.json({ reply, region: user.region });
  // Any failure becomes a readable error for the chat window instead of a blank crash.
  } catch (err) {
    console.error("chat failed", err);
    const detail = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      { error: `Rafiq couldn't respond: ${detail}` },
      { status: 500 },
    );
  }
}
