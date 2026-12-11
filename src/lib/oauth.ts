// FILE: src/lib/oauth.ts
// Connects a user's Gmail/Calendar or Outlook account ("OAuth") and keeps access working.
// Flow: user asks to connect -> Rafiq makes a signed link -> user approves on Google/Microsoft's own page ->
// the provider sends them back to /api/oauth/<provider>/callback -> we swap the code for tokens and store them encrypted.

import { db } from "./db";
import { decrypt, encrypt, signToken, verifyToken } from "./crypto";

// The two supported providers.
export type Provider = "google" | "microsoft";
// A connected account as stored. Tokens are encrypted in the database.
export type Account = {
  id: number;
  user_id: string;
  provider: Provider;
  email: string | null;
  refresh_token: string;
  access_token: string | null;
  expires_at: number | null;
};

// Per-provider settings: where to log in, where to get tokens, which permissions (scopes) to ask for, and which environment variables hold the keys.
const PROVIDERS = {
  google: {
    label: "Google (Gmail + Calendar)",
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    // Google permissions requested: read+send Gmail (no permanent delete) and calendar events only. Nothing broader.
    // gmail.modify = read + send (no permanent delete). calendar.events = events only.
    scope:
      "openid email https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events",
    extra: { access_type: "offline", prompt: "consent" },
    idEnv: "GOOGLE_CLIENT_ID",
    secretEnv: "GOOGLE_CLIENT_SECRET",
  },
  microsoft: {
    label: "Microsoft (Outlook mail + calendar)",
    authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope: "offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite",
    extra: { prompt: "select_account" },
    idEnv: "MICROSOFT_CLIENT_ID",
    secretEnv: "MICROSOFT_CLIENT_SECRET",
  },
} as const;

// True if a string is one of the two supported providers.
export const isProvider = (v: string): v is Provider => v === "google" || v === "microsoft";

// Has the server owner filled in this provider's client id and secret?
export function providerConfigured(p: Provider): boolean {
  return Boolean(process.env[PROVIDERS[p].idEnv] && process.env[PROVIDERS[p].secretEnv]);
}

// Which providers are usable on this server.
export function configuredProviders(): Provider[] {
  return (["google", "microsoft"] as const).filter(providerConfigured);
}

// The public address of this app (APP_URL); needed to build the return address.
function appUrl(): string {
  const url = process.env.APP_URL?.replace(/\/$/, "");
  if (!url) throw new Error("APP_URL is not set (see .env.example)");
  return url;
}

// Where the provider sends the user back after approval. Must match exactly what you registered with Google/Microsoft.
const redirectUri = (p: Provider) => `${appUrl()}/api/oauth/${p}/callback`;

/** Link the user taps (in WhatsApp) to connect an account. State is signed and expires. */
export function buildConnectUrl(userId: string, p: Provider): string {
  if (!providerConfigured(p)) {
    throw new Error(`${PROVIDERS[p].label} isn't set up on this server yet (missing client id/secret).`);
  }
  const cfg = PROVIDERS[p];
  const q = new URLSearchParams({
    client_id: process.env[cfg.idEnv]!,
    redirect_uri: redirectUri(p),
    response_type: "code",
    scope: cfg.scope,
    state: signToken({ u: userId, p }, 15 * 60),
    ...cfg.extra,
  });
  return `${cfg.authUrl}?${q}`;
}

// What the provider's token service returns.
type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

// Talks to the provider's token service (swap a code for tokens, or refresh an expired token).
async function tokenRequest(p: Provider, params: Record<string, string>): Promise<TokenResponse> {
  const cfg = PROVIDERS[p];
  const res = await fetch(cfg.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env[cfg.idEnv]!,
      client_secret: process.env[cfg.secretEnv]!,
      ...params,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || json.error) {
    throw new Error(json.error_description ?? json.error ?? `Token request failed (${res.status})`);
  }
  return json;
}

// Finds out which email address was just connected, to show it back to the user.
async function lookupEmail(p: Provider, accessToken: string): Promise<string | null> {
  const url =
    p === "google"
      ? "https://openidconnect.googleapis.com/v1/userinfo"
      : "https://graph.microsoft.com/v1.0/me";
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) return null;
  const j = (await res.json()) as { email?: string; mail?: string; userPrincipalName?: string };
  return j.email ?? j.mail ?? j.userPrincipalName ?? null;
}

/** Finishes the OAuth dance: verifies state, swaps the code for tokens, stores them encrypted. */
export async function completeConnection(
  p: Provider,
  code: string,
  state: string,
): Promise<{ userId: string; email: string | null }> {
  // Reject expired, forged or wrong-provider links.
  const st = verifyToken<{ u: string; p: string }>(state);
  if (!st || st.p !== p) throw new Error("This link has expired. Ask Rafiq for a fresh one.");

  const t = await tokenRequest(p, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(p),
  });
  // A refresh token is what keeps access alive long-term; without one the connection would die within an hour.
  if (!t.access_token || !t.refresh_token) {
    throw new Error(
      "The provider didn't return a refresh token. Remove Rafiq from your account's connected apps and try again.",
    );
  }
  const email = await lookupEmail(p, t.access_token);
  // Save (or update) the account, with both tokens encrypted.
  db.prepare(
    `INSERT INTO accounts (user_id, provider, email, refresh_token, access_token, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, provider) DO UPDATE SET
       email = excluded.email, refresh_token = excluded.refresh_token,
       access_token = excluded.access_token, expires_at = excluded.expires_at`,
  ).run(
    st.u,
    p,
    email,
    encrypt(t.refresh_token),
    encrypt(t.access_token),
    Date.now() + (t.expires_in ?? 3600) * 1000,
  );
  return { userId: st.u, email };
}

// All accounts this user has connected.
export function getAccounts(userId: string): Account[] {
  return db.prepare("SELECT * FROM accounts WHERE user_id = ?").all(userId) as unknown as Account[];
}

// Disconnect an account (deletes its stored tokens).
export function removeAccount(userId: string, p: Provider) {
  db.prepare("DELETE FROM accounts WHERE user_id = ? AND provider = ?").run(userId, p);
}

/** The account to use: the one asked for, else the only one, else the first connected. */
export function pickAccount(userId: string, preferred?: string): Account {
  const all = getAccounts(userId);
  if (all.length === 0) {
    throw new Error("No email/calendar account is connected yet. Use connect_account to get a link.");
  }
  if (preferred && isProvider(preferred)) {
    const hit = all.find((a) => a.provider === preferred);
    if (!hit) throw new Error(`${preferred} isn't connected.`);
    return hit;
  }
  return all[0];
}

// Returns a valid access token, refreshing it with the refresh token when it's about to expire.
export async function getAccessToken(a: Account): Promise<string> {
  if (a.access_token && a.expires_at && a.expires_at - 60_000 > Date.now()) {
    return decrypt(a.access_token);
  }
  let t: TokenResponse;
  try {
    t = await tokenRequest(a.provider, {
      grant_type: "refresh_token",
      refresh_token: decrypt(a.refresh_token),
    });
  } catch (err) {
    throw new Error(
      `Lost access to the ${a.provider} account${a.email ? ` (${a.email})` : ""}: ${
        err instanceof Error ? err.message : "refresh failed"
      }. The user needs to reconnect it.`,
    );
  }
  if (!t.access_token) throw new Error("Token refresh returned no access token.");
  const expires = Date.now() + (t.expires_in ?? 3600) * 1000;
  db.prepare(
    `UPDATE accounts SET access_token = ?, expires_at = ?,
       refresh_token = COALESCE(?, refresh_token) WHERE id = ?`,
  ).run(encrypt(t.access_token), expires, t.refresh_token ? encrypt(t.refresh_token) : null, a.id);
  return t.access_token;
}

/** Authenticated JSON fetch against Gmail/Graph/Calendar. */
export async function api<T>(
  a: Account,
  url: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<T> {
  const token = await getAccessToken(a);
  const { json, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(rest.headers ?? {}),
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${a.provider} API error ${res.status}: ${text.slice(0, 300)}`);
  }
  // Some successful calls (like delete) return no body.
  if (res.status === 204 || res.status === 202) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
