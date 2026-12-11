"use client";

// FILE: src/app/page.tsx
// The web chat screen (what you see at http://localhost:3000). It runs in the browser, so it only talks to
// the server through /api/history, /api/chat and /api/prayer-times.

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

// One chat bubble: who said it and the text.
type Msg = { role: "user" | "assistant"; content: string };
// The prayer-times data shown in the side panel.
type Day = {
  region: string;
  hijri: string | null;
  method: string | null;
  timings: Record<string, string>;
  next: { name: string; time: string; tomorrow: boolean };
};

// The six times shown in the side panel, in order.
const ROWS = ["Fajr", "Sunrise", "Dhuhr", "Asr", "Maghrib", "Isha"] as const;

// The whole web chat page: a salaah-times panel on one side and the conversation on the other.
export default function Home() {
  // Page state: the conversation, the text being typed, whether we're waiting for a reply, any error, and today's prayer times.
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [day, setDay] = useState<Day | null>(null);
  // A marker at the bottom of the chat, used to scroll to the newest message.
  const endRef = useRef<HTMLDivElement>(null);

  // Fetches today's prayer times for the panel. Fails quietly (the panel just stays empty).
  const loadDay = useCallback(async () => {
    try {
      const res = await fetch("/api/prayer-times");
      const json = await res.json();
      setDay(json.day ?? null);
    } catch {
      setDay(null);
    }
  }, []);

  useEffect(() => {
    // When the page first opens: load the saved conversation (the server adds Rafiq's greeting for new visitors) and, if a region is saved, the prayer times.
    (async () => {
      try {
        const res = await fetch("/api/history");
        const json = await res.json();
        setMessages(json.messages ?? []);
        if (json.region) loadDay();
      } catch {
        setError("Couldn't load your conversation. Check that the server and database are running.");
      }
    })();
  }, [loadDay]);

  useEffect(() => {
    // Whenever a message arrives (or Rafiq is typing), scroll to the bottom.
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  // Runs when you press Send: show your message immediately, ask the server for Rafiq's reply, then show it.
  async function send(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setDraft("");
    setError(null);
    setSending(true);
    setMessages((m) => [...m, { role: "user", content: text }]);
    // Give up after 110 seconds so the page never hangs forever.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 110_000);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
        signal: controller.signal,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Request failed");
      setMessages((m) => [...m, { role: "assistant", content: json.reply }]);
      if (json.region) loadDay();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError("Rafiq took too long to respond. Please try again.");
      } else {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      }
    } finally {
      clearTimeout(timer);
      setSending(false);
    }
  }

  return (
    <main className="shell">
      {/* Left/top panel: today's salaah times, shown once a region is saved. */}
      <aside className="times" aria-label="Today's salaah times">
        <h1 className="brand">Rafiq</h1>
        {day ? (
          <>
            <p className="next">
              <span className="next-name">{day.next.name}</span>
              <span className="next-time">
                {day.next.time}
                {day.next.tomorrow ? " tomorrow" : ""}
              </span>
            </p>
            {/* One row per prayer; the next upcoming prayer is highlighted. */}
            <ul className="rows">
              {ROWS.map((r) => (
                <li key={r} className={r === day.next.name && !day.next.tomorrow ? "row now" : "row"}>
                  <span>{r}</span>
                  <span>{day.timings[r]}</span>
                </li>
              ))}
            </ul>
            <p className="meta">
              {day.region}
              {day.hijri ? ` · ${day.hijri}` : ""}
            </p>
            {day.method && <p className="meta">Method: {day.method}</p>}
          </>
        ) : (
          <p className="meta">Tell Rafiq your city and country and today's salaah times will appear here.</p>
        )}
        {/* Required credit for the OpenStreetMap data used by the Masjid finder. */}
        <p className="meta osm-credit">
          Masjid data ©{" "}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
            OpenStreetMap
          </a>{" "}
          contributors
        </p>
      </aside>

      {/* The conversation and the message box. */}
      <section className="chat" aria-label="Conversation">
        <div className="log" role="log" aria-live="polite">
          {messages.map((m, i) => (
            <p key={i} className={m.role === "user" ? "bubble me" : "bubble rafiq"}>
              {m.content}
            </p>
          ))}
          {/* Shown while waiting for Rafiq's reply. */}
          {sending && <p className="bubble rafiq pending">Rafiq is typing…</p>}
          <div ref={endRef} />
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {/* Message box: Enter or the Send button submits; Send is disabled while empty or waiting. */}
        <form className="composer" onSubmit={send}>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Message Rafiq"
            aria-label="Message Rafiq"
            autoFocus
          />
          <button type="submit" disabled={sending || !draft.trim()}>
            Send
          </button>
        </form>
      </section>
    </main>
  );
}
