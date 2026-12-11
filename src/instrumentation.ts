// FILE: src/instrumentation.ts
// Next.js runs this once when the server starts. Rafiq uses it to start the reminder/alert scheduler.

// Runs once when the Next.js server starts. Starts the background scheduler that sends
// reminders, salaah alerts and the morning brief. Needs a long-running server (npm run dev,
// or `next start` on a VPS); on serverless hosts use /api/cron/tick from an external cron.
export async function register() {
  // Only start the scheduler in the Node.js runtime (not in the edge runtime, which has no database).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Imported lazily so the scheduler code is only loaded where it can actually run.
    const { startScheduler } = await import("./lib/scheduler");
    // Begin the background loop that checks for due reminders every 30 seconds.
    startScheduler();
  }
}
