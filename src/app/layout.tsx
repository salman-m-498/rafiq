// FILE: src/app/layout.tsx
// The outer frame wrapped around every web page: sets the title and makes the page fit phone screens.

import type { Metadata, Viewport } from "next";
import "./globals.css";

// Browser tab title and description.
export const metadata: Metadata = {
  title: "Rafiq",
  description: "Your personal assistant, with salaah times and Masjids built in.",
};

// Match the device's screen width (important on phones).
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// The page skeleton; `children` is the actual page.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
