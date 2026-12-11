// FILE: src/app/api/oauth/[provider]/callback/route.ts
// Where Google/Microsoft send the user back after they approve (or refuse) access.
// URL looks like /api/oauth/google/callback?code=...&state=...

import { completeConnection, isProvider } from "@/lib/oauth";
import { notify } from "@/lib/notify";

export const dynamic = "force-dynamic";

// Builds the small "Connected" / "Couldn't connect" web page shown in the user's browser.
const page = (title: string, body: string, status = 200) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="font-family:system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h2>${title}</h2><p>${body}</p></body>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

// Escapes special characters so text from the provider can't inject HTML into the page.
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// Handles the return trip from the provider.
export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const q = new URL(req.url).searchParams;
  if (!isProvider(provider)) return page("Unknown provider", "Nothing to connect here.", 404);

  // The user pressed "Deny" (or the provider reported an error): show it, connect nothing.
  const denied = q.get("error");
  if (denied) return page("Not connected", `The provider said: ${esc(q.get("error_description") ?? denied)}. You can ask Rafiq for a new link any time.`, 400);

  // A valid return always carries a one-time code and the signed state we created.
  const code = q.get("code");
  const state = q.get("state");
  if (!code || !state) return page("Missing information", "Ask Rafiq for a fresh link.", 400);

  try {
    // Verify, swap the code for tokens, store them encrypted.
    const { userId, email } = await completeConnection(provider, code, state);
    // Tell them on WhatsApp so they can just carry on chatting.
    void notify(userId, `✅ Connected ${email ?? provider}. I can now read your email and calendar. Try "what's on my calendar today?"`).catch(() => {});
    return page("Connected ✓", `${email ? esc(email) + " is" : "Your account is"} now linked to Rafiq. You can close this tab and go back to chat.`);
  } catch (err) {
    console.error("OAuth callback failed", err);
    return page("Couldn't connect", esc(err instanceof Error ? err.message : "Unknown error"), 400);
  }
}
