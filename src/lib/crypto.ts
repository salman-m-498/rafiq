// FILE: src/lib/crypto.ts
// Encryption of stored email tokens, plus signed expiring links (used for "connect your Gmail" links and call tokens).

import crypto from "node:crypto";

// One secret (TOKEN_ENCRYPTION_KEY) protects stored OAuth tokens and signs short-lived
// links/call tokens. Generate one with:
//   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
function key(purpose: string): Buffer {
  const secret = process.env.TOKEN_ENCRYPTION_KEY;
  // Refuse to run without a real secret: better a clear error than weak encryption.
  if (!secret || secret.length < 16) {
    throw new Error("TOKEN_ENCRYPTION_KEY is missing or too short (see .env.example)");
  }
  return crypto.createHash("sha256").update(`${purpose}:${secret}`).digest();
}

// Helpers to convert bytes to/from URL-safe text.
const b64 = (b: Buffer) => b.toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url");

// Encrypts text with AES-256-GCM (encryption + tamper detection). Output looks like v1.iv.tag.ciphertext.
export function encrypt(plain: string): string {
  // A fresh random IV every time, so identical text encrypts differently.
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key("enc"), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", b64(iv), b64(cipher.getAuthTag()), b64(ct)].join(".");
}

// Reverses encrypt(). Throws if the data was altered or the key changed.
export function decrypt(token: string): string {
  const [v, iv, tag, ct] = token.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Bad encrypted value");
  const d = crypto.createDecipheriv("aes-256-gcm", key("enc"), unb64(iv));
  // The auth tag proves the data hasn't been tampered with.
  d.setAuthTag(unb64(tag));
  return Buffer.concat([d.update(unb64(ct)), d.final()]).toString("utf8");
}

/** Signed, expiring token: `payload.signature`. */
export function signToken(data: Record<string, unknown>, ttlSeconds: number): string {
  // The data plus its expiry time, encoded as text.
  const body = b64(Buffer.from(JSON.stringify({ ...data, exp: Date.now() + ttlSeconds * 1000 })));
  // HMAC signature: only someone with the secret can produce a valid one.
  const sig = b64(crypto.createHmac("sha256", key("sign")).update(body).digest());
  return `${body}.${sig}`;
}

// Checks a token's signature and expiry. Returns its data, or null if forged, altered or expired.
export function verifyToken<T extends Record<string, unknown>>(token: string): T | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = crypto.createHmac("sha256", key("sign")).update(body).digest();
  const given = unb64(sig);
  // Compare signatures in constant time so timing can't leak information.
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(unb64(body).toString("utf8")) as T & { exp?: number };
    // Reject tokens past their expiry time.
    if (typeof data.exp !== "number" || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}
