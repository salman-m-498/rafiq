// FILE: src/app/api/masjid-times/route.ts
// A JSON endpoint for a Masjid's real published times from MasjidBoard Live.

import { NextResponse } from "next/server";
import { getUserId } from "@/lib/session";
import { getOrCreateUser } from "@/lib/store";
import { findMasjidTimes } from "@/lib/masjidboard";

export const dynamic = "force-dynamic";

/**
 * GET /api/masjid-times?masjid=Masjid%20Quba&region=Laudium
 *
 * Returns real published athan/jamaah times from MasjidBoard Live. With no
 * `region`, falls back to the signed-in user's saved region. With no `masjid`,
 * returns the nearest masaajid that publish times.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const masjid = params.get("masjid")?.trim() || undefined;
  const explicitRegion = params.get("region")?.trim() || undefined;
  // A named mosque is searched nationally; the saved region only scopes a
  // browse-by-area request (no masjid) when no region was given.
  const region =
    explicitRegion ?? (masjid ? undefined : (await getOrCreateUser(await getUserId())).region) ?? undefined;

  // Nothing to search for: ask the caller to provide something.
  if (!masjid && !region) {
    return NextResponse.json(
      { error: "Provide ?masjid= or save a region first." },
      { status: 400 },
    );
  }

  try {
    const masjids = await findMasjidTimes({ masjid, region });
    return NextResponse.json({ region: region ?? null, masjid: masjid ?? null, masjids });
  // MasjidBoard unreachable: reply with a friendly 502 error.
  } catch (err) {
    console.error("masjid-times failed", err);
    return NextResponse.json(
      { error: "MasjidBoard Live is unavailable right now. Try again shortly." },
      { status: 502 },
    );
  }
}
