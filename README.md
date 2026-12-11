# Rafiq

Rafiq ("companion") is a personal AI assistant for Muslim users that lives on **WhatsApp**, with a web
chat for testing and an optional **phone line** you can call and talk to in real time.

It can: ask where you are and use that for **salaah times and Masjids**, look up a Masjid's **real
published jamaah times**, read and **send email** (Gmail / Outlook), manage your **calendar**, set
**reminders**, send **salaah alerts** and a **morning brief**, plan your day, remember things about you,
and give you **pre-filled travel links** (flights, buses, Uber).

> ### Read this first: what is and isn't verified
> The logic was tested locally: audio conversion, token encryption, the "yes before sending" gate,
> reminders, time zones, database creation, and that every module loads. **Nothing has been tested
> against the real Gmail, Outlook, WhatsApp, Twilio or Gemini Live services**, because the build
> environment had no internet. Expect to fix small things as you connect each service. Switch them on
> **one at a time**, in the order given in [section 9](#9-switch-things-on-in-this-order).
> If a step below disagrees with what you see on screen, the company's website has changed. Trust
> the screen and the official docs linked.

---

## Table of contents

1. [How it fits together](#1-how-it-fits-together)
2. [The phases: what each one is and does](#2-the-phases-what-each-one-is-and-does)
3. [What you need before starting](#3-what-you-need-before-starting)
4. [Install and first run (Windows)](#4-install-and-first-run-windows)
   - [4b. **Try it on your phone** (step by step)](#4b-try-it-on-your-phone-step-by-step)
5. [Environment variables reference](#5-environment-variables-reference)
6. [Public URL: getting the internet to reach your PC](#6-public-url-getting-the-internet-to-reach-your-pc)
7. [Connecting each service, step by step](#7-connecting-each-service-step-by-step)
8. [Test checklist: what to say to Rafiq](#8-test-checklist-what-to-say-to-rafiq)
9. [Switch things on in this order](#9-switch-things-on-in-this-order)
10. [Going live for real users](#10-going-live-for-real-users)
11. [Honest limits and decisions (pros and cons)](#11-honest-limits-and-decisions-pros-and-cons)
12. [Running it day to day](#12-running-it-day-to-day)
13. [Troubleshooting](#13-troubleshooting)
14. [Project map](#14-project-map)

---

## 1. How it fits together

```
 WhatsApp user ──► Meta WhatsApp Cloud API ──► /api/whatsapp  ┐
 Web chat (browser) ─────────────────────────► /api/chat      ├─► agent (Gemini) ─► tools ─► Gmail / Outlook
 Phone call ─► Twilio ─► scripts/voice-server.ts ─► Gemini Live ┘                          ├─► Calendar
                                                                                           ├─► reminders, memory (SQLite)
 Scheduler (inside the web server, every 30s) ──► reminders, salaah alerts, morning brief ─┤
                                                                                           └─► prayer times, Masjids, travel links
```

- **One brain, three doors.** WhatsApp, web chat and phone all use the same assistant, tools and
  memory. A WhatsApp user is stored as `wa:<number>`, so the same person calling from the same number
  gets the same assistant.
- **Gemini** (Google) is the AI. **SQLite** (one file, `data/rafiq.db`) is the database.
- **Prayer times:** Aladhan API (calculated). **Masjid search:** OpenStreetMap. **Real jamaah times:**
  MasjidBoard Live. None of these need keys.
- The **phone line is a separate process** (`npm run voice`) because the website can't hold a live audio
  connection.

---

## 2. The phases: what each one is and does

### Phase 1: Core assistant on WhatsApp and web
- Web chat at http://localhost:3000 and a WhatsApp webhook at `/api/whatsapp`.
- **Asks for your region first**, saves it, and uses it for everything salaah-related.
- **Calculated salaah times** for your region (with the method used, next prayer, Hijri date).
- **Masjid finder** near your region.
- **MasjidBoard Live integration:** the *actual* athan and jamaah times a specific Masjid publishes,
  e.g. "What time is jamaah at Masjid Quba?". Rafiq always says which kind of time it's giving you
  (calculated vs published) and never swaps one for the other silently.
- Safety basics: Meta signature check on every WhatsApp message, duplicate-delivery protection,
  optional allowlist of numbers.

### Phase 2: Email and calendar
- **Connect Gmail / Google Calendar and Outlook mail / calendar** by tapping a link Rafiq sends you.
- Read, search and summarise email; draft replies; **send email**.
- View your day, create events, delete events. Rafiq **checks for clashes with your calendar and with
  salaah times** before booking.
- **Safety gate:** sending an email, creating an event with attendees (which sends invites), or deleting
  an event is *never* done on the AI's say-so. Rafiq shows exactly what will happen and waits for you to
  reply a plain **"yes"** (or "send it"). Anything longer, like "yes but change the subject", is treated
  as an edit request instead. In **text chat and WhatsApp** this is enforced in code (`src/lib/actions.ts`), not by the AI.
  **On phone calls the AI itself decides** whether the caller said yes out loud (the instructions tell it
  to read the action back and wait). That is a weaker guarantee than the code check, so keep `VOICE_PIN` set
  and listen carefully to what Rafiq reads back before saying yes.
- Tokens are stored **AES-256-GCM encrypted**. Email text is treated as data, never as instructions.

### Phase 3: Live phone calls
- You call a phone number, enter a PIN, and talk to Rafiq in real time. You can interrupt it
  mid-sentence. It has the same tools as chat, so "email Sam I'm running late" works by voice
  (it reads the draft back and asks before sending).
- Calls are PIN-protected, number-allowlisted, time-capped and signature-checked.
- Call transcripts are saved so a later WhatsApp chat knows what was said.

### Phase 4: Personal-assistant behaviours
- **Reminders:** one-off or repeating (daily / weekdays / weekly).
- **Salaah alerts:** "alert me 10 minutes before each prayer".
- **Morning brief:** calendar + reminders + salaah times + urgent unread email, at the time you choose.
- **Day planning:** "plan my day" combines all of the above.
- **Memory:** "remember I prefer window seats"; "forget" removes a fact.
- **Travel links:** pre-filled flight, bus and Uber links. **It does not book or pay.**

---

## 3. What you need before starting

| Need | Why | Link |
|---|---|---|
| **Node.js 22.5 or newer** (LTS recommended) | Rafiq uses Node's built-in SQLite, which needs 22.5+. Check with `node -v` | https://nodejs.org |
| A Windows PC (for testing) or a Linux server (for going live) | Runs the app | |
| **Google AI Studio account** | The Gemini API key | https://aistudio.google.com/apikey |
| **Meta (Facebook) account** | WhatsApp Cloud API | https://developers.facebook.com |
| Google account | Gmail/Calendar connection (optional) | https://console.cloud.google.com |
| Microsoft account | Outlook connection (optional) | https://entra.microsoft.com |
| Twilio account | Phone line (optional) | https://www.twilio.com/try-twilio |
| Cloudflare tunnel (`cloudflared`) | Makes your PC reachable while testing | https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ |

Everything except the Gemini key is optional: Rafiq works as a web chat with just the key.

---

## 4. Install and first run (Windows)

Open **PowerShell** in the project folder (the one containing `package.json`).

```powershell
# 1. Check Node
node -v            # must print v22.5.0 or higher

# 2. Install dependencies (adds the new `ws` package)
npm install

# 3. Create your settings file (skip if you already have .env.local)
Copy-Item .env.example .env.local

# 4. Generate an encryption key and paste it into .env.local as TOKEN_ENCRYPTION_KEY=
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Open `.env.local` in a text editor and fill in at minimum:

```
GEMINI_API_KEY=your-key-from-aistudio
TOKEN_ENCRYPTION_KEY=the-long-string-you-just-generated
```

Then:

```powershell
npm run dev
```

Open http://localhost:3000. Rafiq greets you and asks for your city. **The database creates itself**
the first time the app runs, so the old "no such table" error cannot come back.
(`npm run db:migrate` still works; it just opens the database and lists the tables.)

> **Important:** restart `npm run dev` (Ctrl+C, run again) after **every** change to `.env.local`.

> **If you are upgrading from an older Rafiq folder:** unzip over it but **keep your existing
> `.env.local`**, then run `npm install` again. Your `data/` folder (your chat history) is untouched.
> The old `db/schema.sql` file is no longer used and can be deleted; the schema now lives in
> `src/lib/schema.ts`.

### 4b. Try it on your phone (step by step)

Four ways, from quickest to most complete. You can do them in this order; each builds on the one before.
Do **A first**: it needs no accounts and nothing public.

| | What you test | Needs | Works away from home Wi-Fi? | Public? |
|---|---|---|---|---|
| **A** | Web chat on your phone's browser | Same Wi-Fi as your PC | No | No, private |
| **B** | Web chat on your phone, anywhere | Cloudflare tunnel | Yes | Yes (temporary link) |
| **C** | The real thing: Rafiq **on WhatsApp** | Tunnel + Meta test number (7.2) | Yes | Yes (temporary link) |
| **D** | Phoning Rafiq | Everything in 7.6 | Yes | Yes |

#### A. Web chat on your phone, same Wi-Fi (2 minutes, nothing exposed to the internet)

1. Put your phone on the **same Wi-Fi** as the PC (not a "guest" network; those often block devices from seeing each other).
2. On the PC, in PowerShell, run `ipconfig`. Under **Wireless LAN adapter Wi-Fi** find **IPv4 Address**, e.g. `192.168.1.20`.
   (`npm run dev` also prints it as `Network: http://192.168.1.20:3000`.)
3. Open `.env.local` and add (use *your* address, no `http://`, no port):
   ```
   DEV_ALLOWED_ORIGINS=192.168.1.20
   ```
4. Restart `npm run dev` (Ctrl+C, run again).
5. **Windows Firewall:** the first time, Windows asks whether to let Node.js through. Tick **Private networks**, click **Allow**.
   If you missed the pop-up: Start, type "Allow an app through Windows Firewall", Change settings, find
   **Node.js JavaScript Runtime**, tick **Private**, OK.
6. On your phone's browser go to `http://192.168.1.20:3000` (your address).
7. Rafiq should greet you. Give it your city, then ask "What are salaah times today?".
8. Optional: make it feel like an app. **iPhone:** Share, **Add to Home Screen**. **Android (Chrome):** menu (three dots), **Add to Home screen**.

What to expect: salaah times, Masjid lookup, memory and travel links all work. Reminders are saved, but the web chat
has no way to push a notification, so they only *appear in the chat* when you next open it. Connecting Gmail from
here won't work, because Google needs a public `https` address (use C for that).

#### B. Web chat on your phone from anywhere (tunnel)

1. Install the tunnel tool once: `winget install --id Cloudflare.cloudflared`.
2. In a second PowerShell window: `cloudflared tunnel --url http://localhost:3000`.
3. It prints an address like `https://something-random.trycloudflare.com`. Open that on your phone (mobile data is fine).
   (`*.trycloudflare.com` is already allowed in the dev config, so nothing else to set.)
4. Put the same address in `.env.local` as `APP_URL=` if you'll also use C.

> **Security reminder:** the web chat has **no login**. While the tunnel runs, anyone who has that link can chat
> and use your Gemini quota. The address is random and unlisted, but don't share it or post it, and close the
> tunnel window when you've finished testing.

#### C. Rafiq on WhatsApp, on your phone (the real test)

Do the full setup in **7.2 Parts A to D**. In short:
1. Gemini key set (7.1) and tunnel running (B above, steps 1 to 3). `APP_URL` set to the tunnel address.
2. Meta app created, test number added, **your own WhatsApp number added as a recipient and verified** (7.2 Part A step 5).
3. `.env.local` has `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` (7.2 Part B), and you restarted.
4. Webhook saved in Meta and the **messages** field subscribed (7.2 Part C).
5. **On your phone:** save Meta's test number in your contacts (it's shown on the API Setup page, under **From**), open WhatsApp, find that contact and send **Hi**.
   It must be sent **from the same number you added as a recipient**.
6. Rafiq answers within a few seconds and asks for your city. 
7. Run through the test table in section 8. For the reminder test say "Remind me in 2 minutes to test Rafiq": the message arrives on your phone as a normal WhatsApp message.

**Keep the PC awake while testing** (the scheduler and the webhook both live on it):
Settings, System, Power, **Screen and sleep**, set "When plugged in, put my device to sleep after" to **Never**.
If it's a laptop, don't close the lid. (Or, in an Administrator PowerShell: `powercfg /change standby-timeout-ac 0`.)

Reminders after a quiet 24 hours also need the template from **7.3**.

**Restarting the tunnel changes its address.** Then update `APP_URL`, the Meta webhook URL, and any Google/Microsoft redirect URI.

#### D. Phoning Rafiq from your phone

Do **7.6** in full (Twilio number, second tunnel, `npm run voice` running, Twilio webhook set), then:
1. Make sure you've already messaged Rafiq on WhatsApp from this phone at least once (C).
2. Dial your Twilio number. If your Twilio account is a trial, your phone number must be a **verified caller** in the Twilio console.
3. Enter the PIN on the keypad when asked.
4. Say "Assalamu alaikum, what are the salaah times today?". Try interrupting it mid-sentence.
5. Hang up, then open WhatsApp: the call is in the conversation, prefixed `[phone call]`.

#### Phone troubleshooting

| Symptom | Fix |
|---|---|
| Phone browser says "can't reach this site" (A) | Different Wi-Fi networks; guest Wi-Fi isolation; wrong IP (it changes, run `ipconfig` again); or the firewall step (5) was skipped |
| Page loads, but typing and Send do nothing (A or B) | Next.js blocked the page's scripts. In the `npm run dev` window look for a warning mentioning a blocked **cross-origin** request; it names the address it blocked. Add exactly that address to `DEV_ALLOWED_ORIGINS`, restart |
| Tunnel page says error 1033 / 502 | `npm run dev` isn't running, or the tunnel points at the wrong port (should be 3000) |
| WhatsApp: no reply at all (C) | Look at the `npm run dev` window: "Invalid signature" = wrong `WHATSAPP_APP_SECRET`; "not in ALLOWED_NUMBERS" = fix the list (digits only, with country code, no `+`, no leading 0); nothing logged = webhook not saved/subscribed, or the tunnel address changed |
| WhatsApp worked yesterday, not today | Temporary token expired (24h): 7.2 Part E |
| Call doesn't connect (D) | See 7.6 and the Troubleshooting table; check `npm run voice` is running and the Twilio webhook address matches the **voice** tunnel |

---

## 5. Environment variables reference

All go in `.env.local`. **Never commit this file or `data/`.**

| Variable | Needed for | What it is |
|---|---|---|
| `GEMINI_API_KEY` | **Everything** | From Google AI Studio |
| `GEMINI_MODEL` | Optional | Defaults to a Flash-Lite model. See the pros and cons in section 11 |
| `APP_URL` | OAuth links | Public https address of the web app, no trailing slash |
| `TOKEN_ENCRYPTION_KEY` | Email/calendar | 32 random bytes, base64. **If it changes, all connected accounts break and must be reconnected** |
| `ALLOWED_NUMBERS` | Recommended | Digits only, country code, no `+`, comma-separated, e.g. `27821234567,27831112222`. Empty = anyone who messages your number can use Rafiq (and spend your quota) |
| `WHATSAPP_VERIFY_TOKEN` | WhatsApp | Any secret string you invent; must match what you type into Meta |
| `WHATSAPP_APP_SECRET` | WhatsApp | Meta app secret; used to verify messages really came from Meta |
| `WHATSAPP_TOKEN` | WhatsApp | Access token (temporary 24h for testing, permanent for production) |
| `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp | The *Phone number ID* (not the phone number itself) |
| `WHATSAPP_TEMPLATE_NAME` / `WHATSAPP_TEMPLATE_LANG` | Reminders after 24h | Your approved template's name and language (default `en`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Gmail + Calendar | From Google Cloud |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` | Outlook | From Microsoft Entra |
| `TWILIO_AUTH_TOKEN` | Phone | Twilio console |
| `VOICE_PUBLIC_URL` | Phone | Public https address of the **voice server** |
| `VOICE_PORT` | Phone | Default 8081 |
| `VOICE_PHONE_NUMBER` | Phone | Your Twilio number, e.g. `+27...`, so Rafiq can tell users what to dial |
| `VOICE_PIN` | Phone (**set it**) | Digits the caller must enter. Caller ID can be faked, so the number alone isn't proof of identity |
| `VOICE_MAX_MINUTES` | Phone | Call length cap (default 10) |
| `GEMINI_LIVE_MODEL` / `GEMINI_LIVE_VOICE` | Phone | Live voice model and voice name. Check https://ai.google.dev/gemini-api/docs/live for the current model id |
| `CRON_SECRET` | Only on hosts without a long-running process | Secret for `GET /api/cron/tick` |
| `OSM_USER_AGENT` | Public use | e.g. `rafiq/1.0 (you@example.com)`. OpenStreetMap's Nominatim requires an identifying contact |
| `NOMINATIM_URL`, `OVERPASS_URLS` | Optional | Override map lookup servers |
| `MASJIDBOARD_DIRECTORY_URL`, `MASJIDBOARD_BOARD_URL` | Optional | Override the MasjidBoard Live endpoints |
| `DEV_ALLOWED_ORIGINS` | Phone testing (dev only) | Your PC's Wi-Fi address(es), comma-separated, e.g. `192.168.1.20`. Lets `npm run dev` accept pages opened from your phone. Ignored in production |
| `DATABASE_PATH` | Optional | Where the SQLite file lives (default `data/rafiq.db`) |

---

## 6. Public URL: getting the internet to reach your PC

Meta, Google, Microsoft and Twilio all need to call **your** app, so it needs a public `https` address.
While testing, use a free Cloudflare tunnel.

```powershell
winget install --id Cloudflare.cloudflared
# new terminal window, leave it running:
cloudflared tunnel --url http://localhost:3000
```

It prints an address like `https://random-words.trycloudflare.com`. Put it in `.env.local` as
`APP_URL=` (no trailing slash) and restart `npm run dev`.

**For the phone line you need a second tunnel**, in another terminal:

```powershell
cloudflared tunnel --url http://localhost:8081
```

Put that address in `VOICE_PUBLIC_URL=`.

- **Pro:** free, no account, working in a minute.
- **Con:** the address **changes every time you restart the tunnel**, and you must then update
  `.env.local`, the Meta webhook, the Google/Microsoft redirect URIs and the Twilio webhook. If this
  gets tedious, you're ready for a real server and domain (section 10).

---

## 7. Connecting each service, step by step

### 7.1 Gemini key (required)
1. Go to https://aistudio.google.com/apikey and sign in.
2. **Create API key**, copy it into `.env.local` as `GEMINI_API_KEY=`.
3. Restart `npm run dev`. The web chat should now answer.

> The free tier is rate-limited and shared across *all* your users. Fine for you alone; not enough for
> a public launch (section 10).

### 7.2 WhatsApp Cloud API (the main one)
Menus on Meta's site move around. The names below are what they were when I last saw them.

**Part A: Create the app (test mode, free)**
1. Go to https://developers.facebook.com/apps and log in. If asked, register as a developer.
2. **Create app**, use case **Other** (or "Connect with customers through WhatsApp"), type **Business**.
   Name it "Rafiq".
3. On the app dashboard find **WhatsApp** and click **Set up**. Meta creates a **test business phone
   number** for you.
4. Open **WhatsApp, API Setup**. You'll see:
   - a **Temporary access token** (lasts 24 hours)
   - a **Phone number ID** (a long number)
   - a **WhatsApp Business Account ID**
5. Under **To**, click **Manage phone number list**, add **your own WhatsApp number**, and enter the
   verification code WhatsApp sends you. (In test mode you can only message up to 5 verified numbers.)

**Part B: Put the values in `.env.local`**
```
WHATSAPP_TOKEN=<temporary access token>
WHATSAPP_PHONE_NUMBER_ID=<phone number ID>
WHATSAPP_VERIFY_TOKEN=pick-any-long-random-string-you-invent
WHATSAPP_APP_SECRET=<see below>
```
- **App secret:** dashboard, **App settings, Basic, App secret, Show**. Without this, every incoming
  message is rejected (that's the signature check working).
- Restart `npm run dev`.

**Part C: Connect the webhook**
1. Make sure your tunnel is running and `APP_URL` is set (section 6).
2. In the Meta dashboard: **WhatsApp, Configuration, Webhook, Edit**.
3. **Callback URL:** `https://YOUR-TUNNEL-ADDRESS/api/whatsapp`
   **Verify token:** exactly the `WHATSAPP_VERIFY_TOKEN` you invented.
4. Click **Verify and save**. (If it fails: Rafiq isn't running, the tunnel isn't running, the token
   doesn't match, or you didn't restart after editing `.env.local`.)
5. Under **Webhook fields**, click **Manage** and **subscribe to `messages`**.

**Part D: Test it**
1. From your phone, WhatsApp the **test number** Meta gave you (shown on the API Setup page). Send "Hi".
2. Rafiq should reply and ask for your city.
3. If nothing happens, look at the `npm run dev` terminal and see [Troubleshooting](#13-troubleshooting).
4. Set `ALLOWED_NUMBERS=<your number, digits only>` now, so only you can use it.

**Part E: Permanent token (do this before the 24 hours run out)**
The temporary token dies after 24 hours, which is the #1 reason "it stopped working overnight".
1. Go to https://business.facebook.com/settings, **Users, System users, Add**.
   Name it "rafiq-bot", role **Admin**.
2. **Add assets**, choose your **app** (full control) and your **WhatsApp account** (full control).
3. **Generate new token**, select your app, set expiry **Never**, tick
   `whatsapp_business_messaging` and `whatsapp_business_management`.
4. Copy it into `WHATSAPP_TOKEN=`, restart. Treat it like a password.

**Part F: Using your own real number (needed for real users)**
The test number can't be used for the public.
1. In **WhatsApp Manager** (https://business.facebook.com/wa/manage/home) choose **Add phone number**.
2. The number must **not already be registered on a WhatsApp or WhatsApp Business app** (or you must
   delete that account first), and must be able to receive an SMS or voice call for verification.
   A cheap prepaid SIM kept just for Rafiq is the usual choice.
3. Choose a **display name** (e.g. "Rafiq"). Meta reviews it; it must match your business or brand.
4. Add a **payment method** in WhatsApp Manager. Without one you'll be limited. Replies inside the
   24-hour window are free as far as I know, but business-started template messages are charged per
   message; check the current rates at https://developers.facebook.com/docs/whatsapp/pricing.
5. Replace `WHATSAPP_PHONE_NUMBER_ID` with the new number's ID.
6. **Business verification** (Meta Business Settings, Security Center) raises your messaging limits.
   Without it you can only start conversations with a small number of people per day (I believe 250,
   check Meta's current docs). It needs business registration documents.
7. When ready for the public, switch the app from **Development** to **Live** (top of the dashboard).
   Live mode requires a **Privacy Policy URL** and category under **App settings, Basic**.

### 7.3 The reminder template (so reminders survive the 24-hour rule)
WhatsApp only lets Rafiq send free-form text within **24 hours of your last message to it**. After
that, a reminder or salaah alert can only go out as an **approved template**. Without this step,
reminders sent after a quiet day **silently fail** (the terminal logs why).

1. WhatsApp Manager, **Message templates, Create template**.
2. **Category:** Utility. **Name:** `rafiq_reminder` (lowercase and underscores). **Language:** English.
3. **Body:**  `Rafiq reminder: {{1}} Reply here to keep chatting.`
   Keep ordinary words **before and after** the `{{1}}`. Templates that start or end with a variable are
   commonly rejected.
4. Add a sample value for `{{1}}`, e.g. `Take your medication at 7am`. Submit.
5. When approved (minutes to a day), set in `.env.local`:
   ```
   WHATSAPP_TEMPLATE_NAME=rafiq_reminder
   WHATSAPP_TEMPLATE_LANG=en
   ```
6. Restart. Meta may reclassify a template as Marketing, which costs more. If so, make the wording
   plainly transactional.

> This replaces the earlier advice (body exactly `Rafiq: {{1}}`), which ends with a variable and is
> more likely to be rejected.

### 7.4 Google (Gmail + Google Calendar)
1. Go to https://console.cloud.google.com and create a project ("Rafiq").
2. **APIs & Services, Library:** enable **Gmail API** and **Google Calendar API**.
3. **APIs & Services, OAuth consent screen** (may be called "Google Auth Platform"):
   - User type **External**.
   - App name "Rafiq", your support email.
   - **Add your own Google address under Test users.**
4. **Credentials, Create credentials, OAuth client ID, Web application.**
   **Authorized redirect URI:** `https://YOUR-TUNNEL-ADDRESS/api/oauth/google/callback`
   (must match `APP_URL` exactly).
5. Copy the client ID and secret into `.env.local` as `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
   Restart.
6. In Rafiq (WhatsApp or web): **"Connect my Gmail"**. Rafiq sends a link. Tap it, choose your account,
   click through "Google hasn't verified this app" (**Advanced, Go to Rafiq**), approve.
7. Test: "What's on my calendar today?"

Permissions Rafiq requests: read/send mail (without permanent delete) and calendar events.

> **Limitation:** while the consent screen is in **Testing**, Google expires the connection after about
> 7 days, so you must reconnect weekly, and only listed test users can connect. Going beyond that is
> covered in section 10 and is the **biggest obstacle to a public launch.**

### 7.5 Outlook (mail + calendar)
1. Go to https://entra.microsoft.com, **App registrations, New registration**.
2. Name "Rafiq". Supported account types: **Accounts in any organizational directory and personal
   Microsoft accounts**.
3. **Redirect URI**, platform **Web**: `https://YOUR-TUNNEL-ADDRESS/api/oauth/microsoft/callback`.
4. After creating: copy **Application (client) ID** into `MICROSOFT_CLIENT_ID`.
5. **Certificates & secrets, New client secret.** Copy the **Value** (not the Secret ID) straight away
   into `MICROSOFT_CLIENT_SECRET`; it's only shown once.
6. **API permissions, Add a permission, Microsoft Graph, Delegated:**
   `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `User.Read`, `offline_access`.
7. Restart, then say **"Connect my Outlook"** and approve.

### 7.6 Phone line (Twilio)
1. Sign up at https://www.twilio.com/try-twilio. Trial accounts can only receive calls from phone numbers
   you've verified in the console.
2. **Phone Numbers, Buy a number**, with **Voice** capability. South African numbers may require a
   **regulatory bundle** (identity/address documents), which can take days. If one isn't available, a
   number from another country works, but you pay international rates to call it.
3. From the Twilio console copy the **Auth Token** into `TWILIO_AUTH_TOKEN`.
4. Start the second tunnel (section 6) and set `VOICE_PUBLIC_URL`, `VOICE_PHONE_NUMBER`, and a numeric
   `VOICE_PIN` (e.g. `4821`).
5. In Twilio, open your number, **Voice Configuration, A call comes in:** **Webhook**,
   `https://YOUR-VOICE-TUNNEL/incoming`, method **HTTP POST**. Save.
6. In a third terminal: `npm run voice`. You should see it listening on the voice port.
7. **Message Rafiq on WhatsApp first**, then call from that same phone. Unknown numbers are refused.
8. Enter the PIN when asked, then talk.

If the call connects then drops, the voice terminal prints Google's reason. The most likely cause is
the model name or message format for Gemini Live, which I couldn't test. Check
https://ai.google.dev/gemini-api/docs/live and set `GEMINI_LIVE_MODEL`.

---

## 8. Test checklist: what to say to Rafiq

| Phase | Say this | You should see |
|---|---|---|
| 1 | *(first message)* | It asks for your city |
| 1 | "I'm in Johannesburg, South Africa" | Saves it, confirms |
| 1 | "What are salaah times today?" | Times, the method, next prayer |
| 1 | "Masjids near me" | A list |
| 1 | "What time is jamaah at Masjid Quba?" (use a real nearby name) | Published times labelled as from MasjidBoard Live, or "doesn't publish" plus an offer of calculated times |
| 4 | "Remind me in 2 minutes to test Rafiq" | A message ~2 minutes later |
| 4 | "Alert me 10 minutes before each prayer" | Confirms |
| 4 | "Send me a morning brief at 06:30" | Confirms |
| 4 | "Remember I prefer window seats" | Confirms; later "what do you know about me?" |
| 4 | "Find buses from Johannesburg to Durban on 20 Dec" | Links, not a booking |
| 2 | "Connect my Gmail" | A link, then success after approving |
| 2 | "Any unread emails?" | A summary |
| 2 | "Email me a test saying hello" | A draft, **nothing sent until you reply "yes"** |
| 2 | "Schedule lunch tomorrow at 1pm" | Checks clashes (incl. Dhuhr), books |
| 3 | Call the number, enter PIN | Rafiq greets you; interrupt it mid-sentence |

Also test the safety gate once on purpose: ask for an email, reply **"no"**, and confirm nothing was sent.

---

## 9. Switch things on in this order

1. **Web chat only** (Gemini key). Confirm region, salaah times, Masjids.
2. **WhatsApp** test number (7.2 A to D), with `ALLOWED_NUMBERS` set.
3. **Permanent token** (7.2 E) and the **reminder template** (7.3).
4. **Reminders, alerts, morning brief** (they need step 3 to be reliable).
5. **Google or Outlook** (7.4 / 7.5).
6. **Phone line** (7.6): most setup, least certain, last.

Get each one fully working before starting the next. If something breaks, you know exactly which step did it.

---

## 10. Going live for real users

A tunnel on your PC is for testing. For other people to rely on Rafiq you need all of the following.

### 10.1 An always-on server
Reminders, salaah alerts and the morning brief are sent by a scheduler **inside the running app**. If
your PC sleeps, they don't fire. Use a small Linux VPS (any provider; Ubuntu 24.04 LTS is a safe choice)
and a domain name.

```bash
# On the server (as a non-root user with sudo)
# Node 22+ (see https://nodejs.org for current install instructions)
node -v

# Put the project in ~/rafiq (git clone or upload), then:
cd ~/rafiq
npm install
cp .env.example .env.local && nano .env.local     # fill it in; set APP_URL / VOICE_PUBLIC_URL to your real domains
npm run build

# Keep both processes alive and restart on reboot
sudo npm install -g pm2
pm2 start npm --name rafiq -- start
pm2 start npm --name rafiq-voice -- run voice
pm2 save
pm2 startup          # run the command it prints
```

**HTTPS with Caddy** (automatic certificates): install from https://caddyserver.com/docs/install, point
two DNS records (`rafiq.yourdomain.com`, `voice.yourdomain.com`) at the server's IP, then in
`/etc/caddy/Caddyfile`:

```
rafiq.yourdomain.com {
    reverse_proxy localhost:3000
}
voice.yourdomain.com {
    reverse_proxy localhost:8081
}
```

```bash
sudo systemctl reload caddy
sudo ufw allow OpenSSH && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable
```

Then update everything that held the tunnel address: `APP_URL`, `VOICE_PUBLIC_URL`, the Meta webhook,
the Google and Microsoft redirect URIs, and the Twilio webhook. Restart with `pm2 restart all`.

### 10.2 Backups
Everything users have told Rafiq (and their encrypted tokens) is one file. Back it up daily:

```bash
sqlite3 data/rafiq.db ".backup 'backup-$(date +%F).db'"   # needs: sudo apt install sqlite3
```

Copy backups off the server. **Also back up `.env.local` somewhere safe**: losing `TOKEN_ENCRYPTION_KEY`
means every user must reconnect their email.

### 10.3 Paid Gemini
The free tier is small, shared across all users, and (as far as I know) Google may use free-tier content
to improve its products. Since Rafiq handles emails and calendars, **enable billing on your Gemini API
project before real users arrive** and read Google's current data-use terms for the paid tier.

### 10.4 WhatsApp go-live
Do all of 7.2 Part F: own number, display name approved, payment method, permanent token, app switched to
**Live**, privacy policy URL, and business verification to lift messaging limits. Have the reminder
template (7.3) approved.

### 10.5 Gmail for the public (the big one)
Gmail's permissions are classed as **restricted**. To let *any* Google user connect, Google requires your
app to be **verified**, which includes a **third-party security assessment** that is typically costly and
slow. Until then your options are:
- **Testing mode:** up to 100 named test users, reconnecting about weekly.
- **Personal / family use:** publish the app "In production" for yourself and accept the unverified-app
  warning (works for you and people you tell to click through it, but is not a public launch).
- **Outlook first:** Microsoft is usually easier for a multi-account app (publisher verification
  helps), so consider launching public email on Outlook only.
- **Check Google's current policy** at https://support.google.com/cloud/answer/9110914 before deciding.

### 10.6 Legal and trust (do not skip)
You'd be storing people's messages and access to their email. At minimum:
- A **privacy policy** and terms page on a public URL (Meta and Google both require it).
- Compliance with **POPIA** (South Africa) or whichever data-protection law covers your users: say what
  you store, why, and give users a way to have their data deleted. Rafiq can forget facts the user
  asked it to remember, but **there is no one-click "delete my account"** yet; deleting a user means
  removing their rows from the database yourself.
- Tell users that conversations are processed by Google's Gemini.
- Take advice from a lawyer before charging money or onboarding the public.

### 10.7 Known gaps for a public launch
- **No per-user rate limiting.** One user spamming costs you Gemini money. `ALLOWED_NUMBERS` is your
  only gate today.
- **SQLite on one machine.** Fine for hundreds of users; beyond that you'd migrate to Postgres.
- **No admin dashboard or analytics.** You look at logs (`pm2 logs`).
- **WhatsApp voice notes aren't transcribed**, and images/documents are ignored.
- **No in-app billing.**

---

## 11. Honest limits and decisions (pros and cons)

| Decision | Pro | Con |
|---|---|---|
| "Yes" confirmation before any send, invite or delete | A mistake or malicious email can't make Rafiq act (hard-enforced in code for text; AI-judged on phone calls) | One extra message each time |
| Travel as links, not booking | No payment risk; works today | You finish and pay yourself. Real booking needs partner APIs (e.g. Duffel for flights); Uber's booking API needs Uber's approval |
| SQLite | Zero setup, one file | One machine, experimental Node module (the warning you see) |
| Gemini Flash-Lite default | Cheapest, 500 requests/day on the free tier | Weaker reasoning; bigger Gemini models have a much smaller free quota |
| Scheduler inside the server | Nothing extra to run | Stops when the server stops; use `/api/cron/tick` with an external cron on serverless hosts |
| Separate voice process | Keeps the website simple | A third process to run and monitor |
| Direct API calls, few dependencies | Easy install | More code to maintain |
| Gemini Live for voice | Natural and interruptible | Newest, least stable part; model names change; costs per minute |

---

## 12. Running it day to day

```powershell
npm run dev        # development: web + WhatsApp + scheduler
npm run voice      # phone line (separate terminal)
npm run typecheck  # check the code for type errors
npm run build      # production build
npm start          # run the production build
```

On a server: `pm2 status`, `pm2 logs rafiq`, `pm2 restart all`.

**Updating:** replace the code files, keep `.env.local` and `data/`, run `npm install`, `npm run build`,
`pm2 restart all`. The database upgrades itself on start (all changes are additive).

**Rotating a leaked key:** generate a new one at the provider, update `.env.local`, restart. If you
rotate `TOKEN_ENCRYPTION_KEY`, users must reconnect their email.

---

## 13. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `no such table: users` | Old version. This build creates the schema automatically; run `npm install`, restart |
| `GEMINI_API_KEY is not set` | Missing from `.env.local`, or you didn't restart |
| Gemini quota / 429 errors | Free-tier limit hit; wait, or enable billing |
| Meta "Verify and save" fails | App or tunnel not running; verify token mismatch; tunnel address changed |
| WhatsApp messages arrive but no reply | Terminal shows "Invalid signature": wrong `WHATSAPP_APP_SECRET`. Or "not in ALLOWED_NUMBERS": add your number (digits only). Or you didn't subscribe to the **messages** field |
| WhatsApp replies stopped overnight | Temporary token expired: do 7.2 Part E |
| Can't send to a number (#131030) | In test mode the recipient must be on the verified list (7.2 Part A step 5) |
| Reminders don't arrive after a quiet day | WhatsApp 24-hour rule: complete 7.3 |
| Reminders don't arrive at all | Server/PC asleep, or the scheduler isn't running (check the terminal) |
| Google: `redirect_uri_mismatch` | Redirect URI in Google must exactly equal `APP_URL/api/oauth/google/callback` |
| Google: `access_denied` / "app not verified" | Add yourself as a **Test user**; click Advanced, then Go to Rafiq |
| Google connection dies after a week | Testing-mode expiry (see 7.4, 10.5); reconnect |
| Outlook: invalid client secret | You copied the secret's **ID** instead of its **Value**; create a new secret |
| Link from Rafiq says expired/invalid | Links are time-limited and signed; ask for a fresh one. Also happens if `TOKEN_ENCRYPTION_KEY` changed |
| Call connects then drops | Read the `npm run voice` log for Google's reason; check `GEMINI_LIVE_MODEL` |
| Twilio: bad signature in voice log | `VOICE_PUBLIC_URL` doesn't match exactly what Twilio calls, or wrong `TWILIO_AUTH_TOKEN` |
| Call: "number not recognised" | WhatsApp Rafiq from that number first; check `ALLOWED_NUMBERS` |
| Masjid times not found | The Masjid may not publish on MasjidBoard Live; try the town name, or ask for calculated times |
| Masjid search empty or slow | OpenStreetMap servers are busy; retry. Set `OSM_USER_AGENT` |
| Everything fails after editing `.env.local` | Stray spaces or quotes; format is `NAME=value`, one per line |

When in doubt: read the terminal running `npm run dev`; nearly every failure prints its reason there.

---

## 14. Project map

Every source file starts with a `// FILE:` note saying what it is for, and every function and major step has a
plain-English comment above it, so you can read any file top to bottom and follow what it does.

```
src/app/page.tsx                      Web chat UI
src/app/api/chat/route.ts             Web chat endpoint
src/app/api/history/route.ts          Web chat history
src/app/api/whatsapp/route.ts         WhatsApp webhook (verify + receive)
src/app/api/oauth/[provider]/...      Google / Microsoft connect + callback
src/app/api/cron/tick/route.ts        Scheduler trigger for hosts without a long-running process
src/app/api/prayer-times/route.ts     Prayer times JSON
src/app/api/masjid-times/route.ts     MasjidBoard Live times JSON
src/instrumentation.ts                Starts the scheduler with the server
src/lib/agent.ts                      The AI loop (Gemini + tool calling)
src/lib/tools.ts                      Every tool Rafiq can use (one list, shared by chat and voice)
src/lib/prompt.ts                     Rafiq's instructions and personality
src/lib/actions.ts                    The "yes before sending" confirmation gate
src/lib/mail.ts, calendar.ts          Gmail/Outlook and calendar calls
src/lib/oauth.ts, crypto.ts           Account linking, token encryption, signed links
src/lib/scheduler.ts, notify.ts       Reminders, salaah alerts, morning brief; sending them
src/lib/prayer.ts, places.ts          Calculated prayer times; Masjid search (OpenStreetMap)
src/lib/masjidboard.ts                Real jamaah times from MasjidBoard Live
src/lib/travel.ts                     Flight / bus / Uber links
src/lib/whatsapp.ts                   WhatsApp sending, signature check, 24h template fallback
src/lib/access.ts                     ALLOWED_NUMBERS allowlist
src/lib/schema.ts, db.ts, store.ts    SQLite schema (auto-applied) and access
src/lib/voice-audio.ts                Phone-audio conversion
scripts/voice-server.ts               Phone line server (npm run voice)
scripts/migrate.ts                    Optional: opens the DB and lists tables
data/rafiq.db                         Your database (created automatically; never commit)
```
