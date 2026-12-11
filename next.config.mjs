// FILE: next.config.mjs
// Next.js settings.
//
// allowedDevOrigins: in development, Next.js blocks pages opened from any address other than
// localhost. To test from your phone you open Rafiq via your PC's Wi-Fi address or a tunnel
// address, so those must be listed here. This ONLY affects `npm run dev`, never production.
//   - *.trycloudflare.com : Cloudflare quick tunnels
//   - your PC's Wi-Fi IP  : add it in .env.local, e.g. DEV_ALLOWED_ORIGINS=192.168.1.20
//     (comma-separated; hostnames only, no http:// and no port)
const extra = (process.env.DEV_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/** @type {import('next').NextConfig} */
const nextConfig = {
  allowedDevOrigins: ["*.trycloudflare.com", ...extra],
};

export default nextConfig;
