// FILE: scripts/voice-server.ts
// The phone line. A separate program (npm run voice) that connects a Twilio phone call to Gemini Live.
// How a call flows:
//   1. Twilio calls POST /incoming  -> we check the signature, the caller's number and the PIN.
//   2. We answer with instructions to open an audio stream to /stream.
//   3. Caller audio -> converted -> Gemini Live; Gemini's voice -> converted -> back to the caller.
//   4. When Gemini wants a tool (read email, set reminder...), we run it with the same tools as the chat.

/**
 * Rafiq phone line: Twilio (phone call) <-> this server <-> Gemini Live (speech-to-speech).
 * Run with `npm run voice`, expose it with a tunnel, and point your Twilio number's
 * "A call comes in" webhook (HTTP POST) at  <VOICE_PUBLIC_URL>/incoming
 */
import crypto from "node:crypto";
import http from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { isAllowed } from "../src/lib/access";
import { signToken, verifyToken } from "../src/lib/crypto";
import { db } from "../src/lib/db";
import { systemPrompt } from "../src/lib/prompt";
import { addMessage, getOrCreateUser, type UserRow } from "../src/lib/store";
import { runTool, toolDeclarations } from "../src/lib/tools";
import { MulawToPcm16k, Pcm24kToMulaw8k } from "../src/lib/voice-audio";

// Settings read from .env.local: port, public address, Twilio token, Gemini key, voice model and voice, call length cap, PIN.
const PORT = Number(process.env.VOICE_PORT ?? 8081);
const PUBLIC_URL = (process.env.VOICE_PUBLIC_URL ?? "").replace(/\/$/, "");
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN ?? "";
const GEMINI_KEY = process.env.GEMINI_API_KEY ?? "";
const LIVE_MODEL = process.env.GEMINI_LIVE_MODEL ?? "gemini-3.1-flash-live-preview";
const VOICE = process.env.GEMINI_LIVE_VOICE ?? "Charon";
const MAX_MINUTES = Number(process.env.VOICE_MAX_MINUTES ?? 10);
const PIN = process.env.VOICE_PIN ?? "";
// Gemini Live's real-time (WebSocket) address.
const LIVE_URL = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(GEMINI_KEY)}`;

// Refuse to start if a required setting is missing, with a clear message.
for (const [name, value] of Object.entries({ VOICE_PUBLIC_URL: PUBLIC_URL, TWILIO_AUTH_TOKEN: TWILIO_TOKEN, GEMINI_API_KEY: GEMINI_KEY })) {
  if (!value) {
    console.error(`Missing ${name} in .env.local (see .env.example). The voice line can't start without it.`);
    process.exit(1);
  }
}

// Helpers that build the XML ("TwiML") instructions Twilio understands: escape special characters, wrap in <Response>, and speak a line.
const xml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const twiml = (inner: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
const say = (text: string) => `<Say>${xml(text)}</Say>`;

// ---------- Twilio webhook security ----------
function validTwilioSignature(path: string, params: URLSearchParams, header: string | undefined): boolean {
  if (!header) return false;
  const keys = [...new Set([...params.keys()])].sort();
  const data = PUBLIC_URL + path + keys.map((k) => k + (params.get(k) ?? "")).join("");
  const expected = crypto.createHmac("sha1", TWILIO_TOKEN).update(data).digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Tells Twilio to open an audio stream to this server, attaching a signed 2-minute token that says which user is calling.
function connectTwiml(userId: string): string {
  const wss = PUBLIC_URL.replace(/^http/, "ws") + "/stream";
  const token = signToken({ u: userId }, 120);
  return twiml(`<Connect><Stream url="${xml(wss)}"><Parameter name="token" value="${xml(token)}"/></Stream></Connect><Hangup/>`);
}

// Has this person already used Rafiq (e.g. via WhatsApp)? Only existing users may call.
const userExists = (id: string) => Boolean(db.prepare("SELECT 1 FROM users WHERE id = ?").get(id));

// Reads a web request's body, stopping at 50 KB so a huge request can't hog memory.
function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 50_000) req.destroy();
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

// The web server Twilio calls. Routes: GET /health, POST /incoming (a call starts), POST /pin (PIN entered).
const server = http.createServer(async (req, res) => {
  const path = (req.url ?? "").split("?")[0];
  const reply = (status: number, body: string, type = "text/xml") => {
    res.writeHead(status, { "Content-Type": type });
    res.end(body);
  };

  if (req.method === "GET" && path === "/health") return reply(200, "ok", "text/plain");
  if (req.method !== "POST" || (path !== "/incoming" && path !== "/pin")) return reply(404, "Not found", "text/plain");

  // Security check 1: the Twilio signature. Anything unsigned or forged is rejected with 403.
  const params = new URLSearchParams(await readBody(req));
  if (!validTwilioSignature(path, params, req.headers["x-twilio-signature"] as string | undefined)) {
    console.warn(`Rejected ${path}: bad Twilio signature. Is VOICE_PUBLIC_URL (${PUBLIC_URL}) exactly the URL Twilio calls, and TWILIO_AUTH_TOKEN correct?`);
    return reply(403, "Forbidden", "text/plain");
  }

  // Security check 2: the caller's number must be on the allowlist and already a Rafiq user. Caller ID can be faked, which is why the PIN exists.
  const from = (params.get("From") ?? "").replace(/\D/g, "");
  const userId = `wa:${from}`;
  if (!from || !isAllowed(userId) || !userExists(userId)) {
    console.warn(`Call from ${from || "unknown"} refused (not an allowed, existing Rafiq user)`);
    return reply(200, twiml(say("Sorry, I don't recognise this number. Please message me on WhatsApp first.") + "<Hangup/>"));
  }

  // Security check 3: ask the caller to key in the PIN.
  if (PIN && path === "/incoming") {
    return reply(200, twiml(`<Gather input="dtmf" numDigits="${PIN.length}" timeout="8" action="${xml(PUBLIC_URL + "/pin")}" method="POST">${say("Assalamu alaikum. Please enter your pin.")}</Gather>${say("I didn't get a pin. Goodbye.")}<Hangup/>`));
  }
  // Compare the keyed digits with the PIN in constant time; wrong PIN = hang up.
  if (PIN && path === "/pin") {
    const given = Buffer.from(params.get("Digits") ?? "");
    const want = Buffer.from(PIN);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      return reply(200, twiml(say("That pin is incorrect. Goodbye.") + "<Hangup/>"));
    }
  }
  // All checks passed: connect the call to the audio stream.
  console.log(`Incoming call from ${from}`);
  return reply(200, connectTwiml(userId));
});

// ---------- Live call bridge ----------
type LiveMessage = {
  setupComplete?: unknown;
  serverContent?: {
    modelTurn?: { parts?: { inlineData?: { data?: string } }[] };
    interrupted?: boolean;
    turnComplete?: boolean;
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
  };
  toolCall?: { functionCalls?: { id?: string; name?: string; args?: Record<string, unknown> }[] };
  goAway?: unknown;
};

// If Gemini rejects the setup message, this is the one place to adjust it (see the Live API
// reference: https://ai.google.dev/api/live). Errors are logged with the close reason.
function setupMessage(user: UserRow) {
  return {
    setup: {
      model: `models/${LIVE_MODEL}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } },
      },
      systemInstruction: { parts: [{ text: systemPrompt(user, "voice") }] },
      tools: toolDeclarations("voice"),
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  };
}

// Accepts Twilio's audio stream connection at /stream. One connection = one phone call.
const wss = new WebSocketServer({ server, path: "/stream" });

// Everything below is per call. Variables track: the Twilio stream, the user, the Gemini connection, whether it's ready/ended, and the running transcript.
wss.on("connection", (twilio: WebSocket) => {
  let streamSid = "";
  let user: UserRow | null = null;
  let live: WebSocket | null = null;
  let ready = false;
  let ended = false;
  let heard = "";
  let said = "";
  const timers: NodeJS.Timeout[] = [];
  // Audio converters: caller -> Gemini (up) and Gemini -> caller (down).
  const up = new MulawToPcm16k();
  const down = new Pcm24kToMulaw8k();

  // Safe senders: only send if the connection is still open.
  const toTwilio = (obj: unknown) => twilio.readyState === WebSocket.OPEN && twilio.send(JSON.stringify(obj));
  const toLive = (obj: unknown) => live?.readyState === WebSocket.OPEN && live.send(JSON.stringify(obj));

  // Saves what was said so far into the chat history, so a later WhatsApp conversation has the context.
  async function flushTranscript() {
    if (!user) return;
    const u = heard.trim();
    const a = said.trim();
    heard = said = "";
    // Saved so a later WhatsApp chat knows what was said on the call.
    if (u) await addMessage(user.id, "user", `[phone call] ${u}`);
    if (a) await addMessage(user.id, "assistant", `[phone call] ${a}`);
  }

  // Hangs up cleanly exactly once: stops timers, saves the transcript, closes both connections.
  function end(reason: string) {
    if (ended) return;
    ended = true;
    console.log(`Call ended: ${reason}`);
    timers.forEach(clearTimeout);
    void flushTranscript().catch(() => {});
    live?.close();
    twilio.close();
  }

  // Converts Gemini's audio to phone format and sends it to Twilio in 20 ms (160-byte) pieces.
  function sendAudioToCaller(pcm24k: Buffer) {
    const mulaw = down.process(pcm24k);
    for (let i = 0; i < mulaw.length; i += 160) {
      toTwilio({ event: "media", streamSid, media: { payload: mulaw.subarray(i, i + 160).toString("base64") } });
    }
  }

  // Handles every message from Gemini Live.
  async function handleLive(msg: LiveMessage) {
    // Gemini is ready: ask it to greet the caller.
    if (msg.setupComplete) {
      ready = true;
      toLive({ realtimeInput: { text: "The caller just connected. Greet them briefly with 'Assalamu alaikum' and ask how you can help." } });
      return;
    }
    const sc = msg.serverContent;
    if (sc) {
      // Gemini is speaking: forward its audio to the caller.
      for (const part of sc.modelTurn?.parts ?? []) {
        if (part.inlineData?.data) sendAudioToCaller(Buffer.from(part.inlineData.data, "base64"));
      }
      // The caller started talking over Rafiq: tell Twilio to stop playing queued audio immediately.
      if (sc.interrupted) {
        toTwilio({ event: "clear", streamSid }); // caller barged in: stop talking immediately
        down.reset();
      }
      if (sc.inputTranscription?.text) heard += sc.inputTranscription.text;
      if (sc.outputTranscription?.text) said += sc.outputTranscription.text;
      if (sc.turnComplete) await flushTranscript();
    }
    // Gemini wants to use tools: run each one and send the results back so it can continue speaking.
    if (msg.toolCall?.functionCalls && user) {
      const responses = [];
      for (const call of msg.toolCall.functionCalls) {
        const out = await runTool(call.name ?? "", call.args ?? {}, { user, channel: "voice" });
        let response: Record<string, unknown>;
        try {
          const parsed: unknown = out.isError ? { error: out.content } : JSON.parse(out.content);
          response = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { result: parsed };
        } catch {
          response = { result: out.content };
        }
        responses.push({ id: call.id, name: call.name, response });
      }
      toLive({ toolResponse: { functionResponses: responses } });
    }
    if (msg.goAway) console.warn("Gemini Live sent goAway (session about to end)");
  }

  // Begins a call once Twilio's stream starts: verify the signed token, load the user, open the Gemini Live connection.
  async function startCall(token: string) {
    // Reject calls without a valid, unexpired token (stops anyone connecting straight to /stream).
    const claim = verifyToken<{ u: string }>(token);
    if (!claim) return end("invalid or expired call token");
    user = await getOrCreateUser(claim.u);
    console.log(`Call connected for ${user.id}`);

    // Open the connection to Gemini Live and wire up its events.
    live = new WebSocket(LIVE_URL);
    live.on("open", () => toLive(setupMessage(user!)));
    live.on("message", (data: Buffer) => {
      let msg: LiveMessage;
      try {
        msg = JSON.parse(data.toString()) as LiveMessage;
      } catch {
        return;
      }
      handleLive(msg).catch((err) => console.error("Live message handling failed", err));
    });
    live.on("error", (err: Error) => console.error("Gemini Live error:", err.message));
    live.on("close", (code: number, reason: Buffer) => end(`Gemini closed (${code}) ${reason.toString()}`));

    // Call-length cap: warn Rafiq to say goodbye 20 seconds before the limit, then hang up at the limit (protects your phone bill).
    timers.push(
      setTimeout(() => toLive({ realtimeInput: { text: "The call time limit is almost reached. Say a short goodbye now." } }), Math.max(MAX_MINUTES * 60_000 - 20_000, 5_000)),
      setTimeout(() => end("max call length reached"), MAX_MINUTES * 60_000),
    );
  }

  // Handles Twilio's stream events: "start" (call begins), "media" (caller audio), "stop" (hung up).
  twilio.on("message", (raw: Buffer) => {
    let m: { event?: string; start?: { streamSid?: string; customParameters?: { token?: string } }; media?: { payload?: string } };
    try {
      m = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (m.event === "start") {
      streamSid = m.start?.streamSid ?? "";
      void startCall(m.start?.customParameters?.token ?? "").catch((err) => {
        console.error("Failed to start call", err);
        end("start failed");
      });
    // Caller audio: convert from phone format and forward to Gemini.
    } else if (m.event === "media" && ready && m.media?.payload) {
      toLive({ realtimeInput: { audio: { data: up.process(Buffer.from(m.media.payload, "base64")).toString("base64"), mimeType: "audio/pcm;rate=16000" } } });
    } else if (m.event === "stop") {
      end("caller hung up");
    }
  });
  twilio.on("close", () => end("twilio socket closed"));
  twilio.on("error", (err: Error) => console.error("Twilio socket error:", err.message));
});

// Start the server and print what to configure in Twilio.
server.listen(PORT, () => {
  console.log(`Rafiq voice line listening on :${PORT}`);
  console.log(`Twilio webhook:  ${PUBLIC_URL}/incoming   (HTTP POST)`);
  console.log(`Live model: ${LIVE_MODEL}, voice: ${VOICE}, max call: ${MAX_MINUTES} min, pin: ${PIN ? "on" : "OFF (set VOICE_PIN!)"}`);
});
