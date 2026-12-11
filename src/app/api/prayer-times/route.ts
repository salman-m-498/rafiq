// FILE: src/app/api/prayer-times/route.ts
// Returns the visitor's calculated prayer times as JSON (GET /api/prayer-times).

import { NextResponse } from "next/server";
import { getUserId } from "@/lib/session";
import { getOrCreateUser } from "@/lib/store";
import { getPrayerDay } from "@/lib/prayer";

export const dynamic = "force-dynamic";

// No saved region yet means nothing to show; otherwise look up today's times.
export async function GET() {
  const user = await getOrCreateUser(await getUserId());
  if (!user.region) return NextResponse.json({ day: null, region: null });
  const day = await getPrayerDay(user.region, user.timezone);
  return NextResponse.json({ day, region: user.region });
}
