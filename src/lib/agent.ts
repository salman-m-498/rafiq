// FILE: src/lib/agent.ts
// The AI loop. Sends the conversation to Google Gemini, lets Gemini call tools (see tools.ts), feeds the tool
// results back, and returns the final reply. Used by the web chat, WhatsApp and the scheduler.

import { decidePending, hasPending, parseDecision } from "./actions";
import { systemPrompt } from "./prompt";
import { addMessage, getMessages, type ChatMessage, type UserRow } from "./store";
import { runTool, toolDeclarations } from "./tools";

// Gemini's web address (overridable for testing).
const API_BASE =
  process.env.GEMINI_API_BASE ?? "https://generativelanguage.googleapis.com/v1beta";
// Which Gemini model to use unless GEMINI_MODEL says otherwise.
const DEFAULT_MODEL = "gemini-3.1-flash-lite";
// Safety limits: at most 8 rounds of "AI asks for a tool, we run it" per message.
const MAX_TOOL_ROUNDS = 8;
// Give up on a single Gemini request after 45 seconds.
const CALL_TIMEOUT_MS = 45_000;
// Give up on the whole message after 100 seconds.
const TOTAL_BUDGET_MS = 100_000;
// Temporary server errors worth retrying.
const RETRYABLE_STATUS = new Set([408, 409, 500, 502, 503, 504]);

// Wait helper used between retries.
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pull the server-suggested retry delay out of a 429 response. */
function retryDelayMs(json: GeminiResponse | null, message: string): number | null {
  const fromDetails = json?.error?.details?.find(
    (d) => typeof d.retryDelay === "string",
  )?.retryDelay;
  const raw = fromDetails ?? message.match(/retry in ([\d.]+)s/i)?.[1];
  if (!raw) return null;
  const seconds = Number.parseFloat(raw);
  return Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : null;
}

// Re-export the first-message greeting so the web page can show it.
export { GREETING } from "./prompt";

// Shapes of the data Gemini sends and receives (text, tool calls, tool results).
type GeminiPart = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name?: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name?: string; response?: Record<string, unknown> };
};

type GeminiContent = { role: "user" | "model"; parts: GeminiPart[] };

type GeminiResponse = {
  candidates?: {
    content?: { role?: string; parts?: GeminiPart[] };
    finishReason?: string;
  }[];
  promptFeedback?: { blockReason?: string };
  error?: {
    message?: string;
    status?: string;
    details?: { retryDelay?: string }[];
  };
};

// Tool results are JSON text; convert them into an object Gemini accepts.
function parseToolContent(content: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(content);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    return { result: value };
  } catch {
    return { result: content };
  }
}

// Makes one request to Gemini, with retries for timeouts, rate limits and temporary errors.
async function generate(
  contents: GeminiContent[],
  system: string,
  deadline: number,
  tools: unknown,
): Promise<GeminiResponse> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set (check .env.local)");
  const model = process.env.GEMINI_MODEL ?? DEFAULT_MODEL;

  // Reply length and creativity settings.
  const generationConfig: Record<string, unknown> = { maxOutputTokens: 8192, temperature: 0.7 };
  // Gemini 3 models accept a thinking level; "low" keeps chat replies snappy.
  if (model.startsWith("gemini-3")) {
    generationConfig.thinkingConfig = { thinkingLevel: "low" };
  }

  // The request address, including the API key.
  const url = `${API_BASE}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  let lastError: Error = new Error("Gemini did not respond");

  // Try up to 3 times before giving up.
  for (let attempt = 0; attempt < 3; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining < 1000) break;

    let res: Response;
    try {
      // Send the system prompt, the conversation so far, and the list of tools Gemini may use.
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents,
          tools,
          generationConfig,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, remaining)),
      });
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      const timedOut = e.name === "TimeoutError" || e.name === "AbortError";
      lastError = timedOut ? new Error("Gemini took too long to respond") : e;
      if (attempt < 2) {
        console.warn(`Gemini attempt ${attempt + 1} failed (${lastError.message}); retrying`);
        await sleep(1500 * (attempt + 1));
      }
      continue;
    }

    const json = (await res.json().catch(() => null)) as GeminiResponse | null;

    // Success: return Gemini's answer (unless it refused the request).
    if (res.ok && json && !json.error) {
      if (json.promptFeedback?.blockReason) {
        throw new Error(`Gemini blocked the request (${json.promptFeedback.blockReason})`);
      }
      return json;
    }

    const message = json?.error?.message ?? `Gemini API error ${res.status}`;
    lastError = Object.assign(new Error(message), { status: res.status });

    // Rate limited (the free tier has per-minute limits): wait the suggested time if it's short, otherwise stop.
    if (res.status === 429) {
      // Free tier is requests-per-minute limited; short waits usually clear it.
      const wait = retryDelayMs(json, message);
      if (wait !== null && wait <= 20_000 && attempt < 2 && deadline - Date.now() > wait + 2000) {
        console.warn(`Gemini rate limited; retrying in ${wait}ms`);
        await sleep(wait + 500);
        continue;
      }
      throw lastError;
    }

    // Errors that retrying can't fix (like a bad API key) fail immediately.
    if (!RETRYABLE_STATUS.has(res.status)) throw lastError;

    if (attempt < 2) {
      console.warn(`Gemini attempt ${attempt + 1} failed (${message}); retrying`);
      await sleep(1500 * (attempt + 1));
    }
  }

  throw lastError;
}

/**
 * One conversational turn. `internal` is for messages Rafiq starts itself (e.g. the morning
 * brief): the prompt isn't saved to the user's history, only the reply is.
 */
export async function chat(user: UserRow, text: string, opts: { internal?: boolean } = {}): Promise<string> {
  // Normal user message: save it to history first.
  if (!opts.internal) {
    await addMessage(user.id, "user", text);

    // A bare "yes"/"no" while something is waiting is handled deterministically, never by the
    // model, so an email can only go out when the user really said so.
    const decision = parseDecision(text);
    if (decision && hasPending(user.id)) {
      const done = await decidePending(user.id, decision);
      if (done) {
        await addMessage(user.id, "assistant", done);
        return done;
      }
    }
  }

  // Load recent conversation to give the AI context.
  const history: ChatMessage[] = await getMessages(user.id);
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  // The list of things Rafiq is allowed to do.
  const tools = toolDeclarations("chat");

  // Convert our history into Gemini's format (Gemini calls the assistant "model").
  const contents: GeminiContent[] = history.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  // Scheduler-started message: add the instruction for this turn only, without saving it as something the user said.
  if (opts.internal) contents.push({ role: "user", parts: [{ text }] });

  let reply = "";
  // The tool loop: ask Gemini; if it wants tools, run them and ask again; stop when it gives plain text.
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    // The system prompt is rebuilt each round so it has the latest time, region, accounts and memory.
    const response = await generate(contents, systemPrompt(user, "chat"), deadline, tools);
    const parts = response.candidates?.[0]?.content?.parts ?? [];

    // Collect the text of the reply (ignoring Gemini's hidden "thinking" parts).
    const textOut = parts
      .filter((p) => typeof p.text === "string" && !p.thought)
      .map((p) => p.text)
      .join("\n")
      .trim();

    // Did Gemini ask to use any tools?
    const calls = parts.filter((p) => p.functionCall?.name);
    // No tools requested: this is the final answer.
    if (calls.length === 0) {
      reply = textOut;
      break;
    }

    // Echo the model's parts back verbatim so thought signatures survive.
    contents.push({ role: "model", parts });

    const results: GeminiPart[] = [];
    for (const part of calls) {
      const call = part.functionCall!;
      // Actually run the tool (read email, set reminder, ...).
      const out = await runTool(call.name!, call.args ?? {}, { user, channel: "chat" });
      results.push({
        functionResponse: {
          id: call.id,
          name: call.name!,
          response: out.isError ? { error: out.content } : parseToolContent(out.content),
        },
      });
    }
    // Hand the tool results back to Gemini for the next round.
    contents.push({ role: "user", parts: results });
  }

  // Ran out of rounds without an answer: apologise rather than send nothing.
  if (!reply) reply = "Sorry, I got stuck on that one. Could you try asking again?";
  // Save Rafiq's reply to history and return it.
  await addMessage(user.id, "assistant", reply);
  return reply;
}
