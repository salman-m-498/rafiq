// FILE: src/app/api/cron/tick/route.ts
// Optional URL that runs one scheduler pass. Only needed on hosting without a long-running server.

import { tick } from "@/lib/scheduler";

// Never cache; allow up to 60 seconds.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Optional: for hosts without a long-running process, hit this every minute with
// `Authorization: Bearer <CRON_SECRET>`.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Forbidden", { status: 403 });
  }
  await tick();
  return new Response("ok");
}
