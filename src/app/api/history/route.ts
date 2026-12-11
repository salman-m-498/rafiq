// FILE: src/app/api/history/route.ts
// Returns the web chat's saved conversation (GET /api/history) when the page loads.

import { NextResponse } from "next/server";
import { getUserId } from "@/lib/session";
import { addMessage, getMessages, getOrCreateUser } from "@/lib/store";
import { GREETING } from "@/lib/agent";

export const dynamic = "force-dynamic";

// Loads this visitor's history and saved region.
export async function GET() {
  const user = await getOrCreateUser(await getUserId());
  let messages = await getMessages(user.id);
  // Brand-new visitor: save Rafiq's opening greeting (which asks for their region) so it appears first.
  if (messages.length === 0) {
    // First visit: Rafiq opens by asking for the user's region.
    await addMessage(user.id, "assistant", GREETING);
    messages = await getMessages(user.id);
  }
  return NextResponse.json({ messages, region: user.region });
}
