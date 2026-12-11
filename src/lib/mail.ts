// FILE: src/lib/mail.ts
// Reads and sends email for both Gmail (Google) and Outlook (Microsoft Graph), behind one set of functions.

import { api, type Account } from "./oauth";

// The short form of an email shown in lists.
export type MailSummary = {
  id: string;
  from: string;
  subject: string;
  date: string;
  snippet: string;
  unread?: boolean;
};
// A summary plus the recipient and the full body text.
export type MailFull = MailSummary & { to: string; body: string };
// An email Rafiq is about to send (replyToId set = it's a reply in an existing thread).
export type OutgoingMail = {
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  replyToId?: string;
};

// Base web addresses of the Gmail and Microsoft Graph APIs.
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const GRAPH = "https://graph.microsoft.com/v1.0";

// Shapes of the data Gmail returns (headers, message parts, messages).
type GHeader = { name: string; value: string };
type GPart = { mimeType?: string; body?: { data?: string }; parts?: GPart[] };
type GMessage = {
  id: string;
  threadId?: string;
  snippet?: string;
  labelIds?: string[];
  payload?: GPart & { headers?: GHeader[] };
};

// Finds one header (From, Subject, Date...) in a Gmail message, ignoring upper/lower case.
const header = (m: GMessage, name: string) =>
  m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";

// Gmail sends message bodies as URL-safe base64; this turns them back into readable text.
function decodeB64Url(s: string): string {
  return Buffer.from(s, "base64url").toString("utf8");
}

// Turns an HTML email into plain text: drops styles/scripts, keeps line breaks, removes tags, decodes common symbols.
function stripHtml(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Digs through Gmail's nested message parts and returns the plain-text body, falling back to HTML converted to text.
function gmailBody(part: GPart | undefined): string {
  if (!part) return "";
  const find = (p: GPart, type: string): string | null => {
    if (p.mimeType === type && p.body?.data) return decodeB64Url(p.body.data);
    for (const c of p.parts ?? []) {
      const hit = find(c, type);
      if (hit) return hit;
    }
    return null;
  };
  const plain = find(part, "text/plain");
  if (plain) return plain.trim();
  const html = find(part, "text/html");
  return html ? stripHtml(html) : "";
}

// Emails are cut to 6000 characters so a huge email can't flood the AI.
const MAX_BODY = 6000; // keep model context small

// Lists recent inbox emails (1 to 15), optionally unread only or matching a search.
export async function listEmails(
  a: Account,
  opts: { query?: string; unreadOnly?: boolean; max?: number },
): Promise<MailSummary[]> {
  const max = Math.min(Math.max(opts.max ?? 5, 1), 15);

  if (a.provider === "google") {
    // Gmail search text: unread filter + the user's search, defaulting to the inbox.
    const q = [opts.unreadOnly ? "is:unread" : "", opts.query ?? "", opts.query ? "" : "in:inbox"]
      .filter(Boolean)
      .join(" ");
    // Gmail returns only message ids here...
    const list = await api<{ messages?: { id: string }[] }>(
      a,
      `${GMAIL}/messages?maxResults=${max}&q=${encodeURIComponent(q)}`,
    );
    // ...so fetch each message's header details (sender, subject, date) in parallel.
    return Promise.all(
      (list.messages ?? []).map(async ({ id }) => {
        const m = await api<GMessage>(
          a,
          `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
        );
        return {
          id,
          from: header(m, "From"),
          subject: header(m, "Subject") || "(no subject)",
          date: header(m, "Date"),
          snippet: m.snippet ?? "",
          unread: m.labelIds?.includes("UNREAD"),
        };
      }),
    );
  }

  // Outlook path (Microsoft Graph): the fields we ask for.
  type GraphMsg = {
    id: string;
    subject?: string;
    bodyPreview?: string;
    receivedDateTime?: string;
    isRead?: boolean;
    from?: { emailAddress?: { name?: string; address?: string } };
  };
  const select = "$select=id,subject,bodyPreview,receivedDateTime,isRead,from";
  // Build the Outlook query: search OR (newest-first with optional unread filter).
  // Graph can't combine $search with $filter/$orderby.
  const qs = opts.query
    ? `$search=${encodeURIComponent(`"${opts.query.replace(/"/g, "")}"`)}&$top=${max}&${select}`
    : `$top=${max}&$orderby=receivedDateTime desc&${select}${
        opts.unreadOnly ? "&$filter=isRead eq false" : ""
      }`;
  // Fetch from the Outlook inbox and convert to our common format.
  const res = await api<{ value: GraphMsg[] }>(a, `${GRAPH}/me/mailFolders/inbox/messages?${qs}`);
  return res.value.map((m) => ({
    id: m.id,
    from: m.from?.emailAddress
      ? `${m.from.emailAddress.name ?? ""} <${m.from.emailAddress.address ?? ""}>`.trim()
      : "",
    subject: m.subject || "(no subject)",
    date: m.receivedDateTime ?? "",
    snippet: m.bodyPreview ?? "",
    unread: m.isRead === false,
  }));
}

// Opens one email in full (sender, recipient, subject, date, body).
export async function readEmail(a: Account, id: string): Promise<MailFull> {
  if (a.provider === "google") {
    const m = await api<GMessage>(a, `${GMAIL}/messages/${encodeURIComponent(id)}?format=full`);
    return {
      id,
      from: header(m, "From"),
      to: header(m, "To"),
      subject: header(m, "Subject") || "(no subject)",
      date: header(m, "Date"),
      snippet: m.snippet ?? "",
      body: gmailBody(m.payload).slice(0, MAX_BODY),
    };
  }
  // Outlook: the fields requested for a full message.
  type GraphFull = {
    id: string;
    subject?: string;
    receivedDateTime?: string;
    body?: { content?: string };
    bodyPreview?: string;
    from?: { emailAddress?: { name?: string; address?: string } };
    toRecipients?: { emailAddress?: { address?: string } }[];
  };
  // Ask Outlook for the body as plain text rather than HTML.
  const m = await api<GraphFull>(
    a,
    `${GRAPH}/me/messages/${encodeURIComponent(id)}?$select=id,subject,receivedDateTime,body,bodyPreview,from,toRecipients`,
    { headers: { Prefer: 'outlook.body-content-type="text"' } },
  );
  return {
    id,
    from: m.from?.emailAddress ? `${m.from.emailAddress.name ?? ""} <${m.from.emailAddress.address ?? ""}>` : "",
    to: (m.toRecipients ?? []).map((r) => r.emailAddress?.address).filter(Boolean).join(", "),
    subject: m.subject || "(no subject)",
    date: m.receivedDateTime ?? "",
    snippet: m.bodyPreview ?? "",
    body: (m.body?.content ?? "").trim().slice(0, MAX_BODY),
  };
}

// RFC 2047 encoding so non-ASCII subjects (names, emoji) survive.
const encodeHeader = (s: string) =>
  /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;

// Actually sends an email. Only ever called after the user said yes (see actions.ts).
export async function sendEmail(a: Account, mail: OutgoingMail): Promise<void> {
  if (a.provider === "google") {
    // Gmail reply: look up the original message so the reply joins the same conversation thread.
    let threadId: string | undefined;
    const extra: string[] = [];
    if (mail.replyToId) {
      const orig = await api<GMessage>(
        a,
        `${GMAIL}/messages/${encodeURIComponent(mail.replyToId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`,
      );
      threadId = orig.threadId;
      const mid = header(orig, "Message-ID");
      if (mid) {
        extra.push(`In-Reply-To: ${mid}`, `References: ${[header(orig, "References"), mid].filter(Boolean).join(" ")}`);
      }
    }
    // Gmail wants a raw email: headers, a blank line, then the base64-encoded body.
    const lines = [
      `To: ${mail.to.join(", ")}`,
      ...(mail.cc?.length ? [`Cc: ${mail.cc.join(", ")}`] : []),
      `Subject: ${encodeHeader(mail.subject)}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      ...extra,
      "",
      (Buffer.from(mail.body, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n"),
    ];
    // Encode the whole message the way Gmail's API requires and send it.
    const raw = Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
    await api(a, `${GMAIL}/messages/send`, { method: "POST", json: { raw, threadId } });
    return;
  }

  if (mail.replyToId) {
    await api(a, `${GRAPH}/me/messages/${encodeURIComponent(mail.replyToId)}/reply`, {
      method: "POST",
      json: { comment: mail.body },
    });
    return;
  }
  // Outlook send: convert plain addresses into the structure Graph expects, then send and keep a copy in Sent Items.
  const recipients = (list: string[] = []) => list.map((address) => ({ emailAddress: { address } }));
  await api(a, `${GRAPH}/me/sendMail`, {
    method: "POST",
    json: {
      message: {
        subject: mail.subject,
        body: { contentType: "Text", content: mail.body },
        toRecipients: recipients(mail.to),
        ccRecipients: recipients(mail.cc),
      },
      saveToSentItems: true,
    },
  });
}
