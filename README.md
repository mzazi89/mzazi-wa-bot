# Mzazi WhatsApp Bot

A small, readable WhatsApp bot built on [`mzazibaileys`](https://www.npmjs.com/package/mzazibaileys)
— a fork of [WhiskeySockets/Baileys](https://github.com/WhiskeySockets/Baileys) that ships
MZAZIBOT pairing-code branding and button support.

It runs either as a **single-session CLI** or as a **web app with a pairing page that
handles many numbers at once**. Login is always an 8-character **pairing code** typed on
the phone — no QR scanning. Sessions live on disk, survive restarts, reconnect on their
own, and answer prefixed commands from a folder-based command registry.

## Requirements

- Node.js **20 or newer** (tested on Node 22)
- A WhatsApp account you are willing to run a linked device on

## Install

```bash
cd mzazi-wa-bot
npm install
cp .env.example .env
```

## Configure

Edit `.env`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `BOT_NAME` | `Mzazi Bot` | Name shown in the help menu |
| `PREFIX` | `.` | Command prefix (`''` = reply to every message) |
| `PHONE_NUMBER` | empty | **Required on first run.** The bot's WhatsApp number, digits only with country code (`254712345678`) |
| `PAIRING_CODE` | empty | Optional custom **8-character** code; empty = the fork's branded `MZAZIBOT` |
| `SESSION_DIR` | `session` | Where credentials live. Keep it out of git, keep it across restarts |
| `READ_MESSAGES` | `true` | Mark private messages read before replying |
| `LOG_LEVEL` | `warn` | `debug`, `info`, `warn`, `error`, `silent` |
| `MZAZI_AUTO_JOIN_GROUP` | empty | Fork feature — left disabled, see notes below |
| `MZAZI_AUTO_FOLLOW_CHANNEL` | empty | Fork feature — left disabled, see notes below |
| `MZAZI_BANNER` | `0` | `1` re-enables the fork's rainbow startup banner |
| `PORT` | `3000` | Port the web dashboard listens on |
| `DATABASE_URL` | — | **Required.** Postgres connection string. Accounts, bots, bot settings, WhatsApp credentials, announcements, invoices and the event log all live here |
| `DATA_DIR` | `data` | Only used for the per-bot lock file; credentials are in the database |
| `ALLOW_SIGNUP` | `true` | `false` closes registration after the first account exists |
| `ADMIN_TOKEN` | empty | Optional. Lets the owner fetch a password-reset link when SMTP is not configured |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | empty | Optional SMTP so "forgot password" can email the reset link |

## Run

Two entry points:

```bash
npm start           # web dashboard + pairing page on $PORT (this is what Render runs)
npm run start:cli   # one session in the terminal, code printed to the log
```

**CLI mode** prints an 8-character pairing code:

```
  Pairing code: MZAZIBOT
```

On the phone that owns `PHONE_NUMBER`, open *WhatsApp → Linked devices → Link a device →
Link with phone number instead* and type that code. The bot logs `connected as …` and
writes the credentials to `session/`.

**Web mode** does the same thing through a page instead of the terminal — see below.
In both modes the code is requested the moment the socket reports it needs linking, so
there is no QR to scan. If a code expires before you type it, restart to get a fresh one.

## Storage: Postgres

Everything persistent is in one Postgres database; the schema is created on first boot
(`create table if not exists`, so restarts are safe). No migration step is needed.

| Table | Holds |
| --- | --- |
| `users` | accounts: username, scrypt hash + salt, role, plan, suspended flag, reset token |
| `auth_sessions` | sign-in cookies, stored as hashes with an expiry |
| `bots` | one row per WhatsApp number, with its owner |
| `wa_auth` | **the WhatsApp credentials** — `creds` plus one row per Signal key (`BufferJSON`-encoded) |
| `bot_settings` | per-bot prefix, read receipts, presence, group policy, greeting |
| `events` | activity log behind the bot console and the admin log page |
| `announcements`, `payments`, `system_settings` | admin content, invoices, platform settings |

Because the credentials are rows rather than files, a redeploy or a container restart
reconnects every number without re-pairing — the problem a persistent disk was solving.
Deleting a bot cascades to its credentials and settings.

Set it in `.env` (or in the Render dashboard, since it is a secret):

```
DATABASE_URL=postgresql://user:password@host/dbname?sslmode=require
```

Neon, Supabase, Render Postgres and a local `postgres:16` all work; nothing uses
extensions beyond `pgcrypto`-free plain SQL.

## Web dashboard — pairing page and multiple numbers

```bash
DATA_DIR=./data npm start
# open http://localhost:3000, create an account, then add a number
```

Enter a label and the number with its country code, press **Get pairing code**, and the
code appears on the card with the exact steps. The page polls every two seconds, so the
card flips to **connected** by itself once the code is typed on the phone.

Every number gets its own card, its own auth folder and its own socket:

Bots reload from Postgres on boot, so a redeploy or restart does not force anyone to pair
again. `DATA_DIR/sessions/<id>/` now only holds a lock file that stops two processes from
opening the same bot.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness probe (used by Render) |
| `GET` | `/api/session` | Whether the caller is signed in |
| `POST` | `/api/login` | `{ token }` → cookie |
| `GET` | `/api/sessions` | Every session with status and pairing code |
| `POST` | `/api/sessions` | `{ name, phoneNumber }` → new session, code arrives by polling |
| `POST` | `/api/sessions/:id/restart` | Rebuild that socket, request a fresh code |
| `DELETE` | `/api/sessions/:id` | Unlink the device and delete the stored credentials |

### Pages

The dashboard is one HTML shell with a sidebar and a hash router; every page is a view module in
`src/web/assets/`.

| Area | Routes |
| --- | --- |
| User | `#/dashboard`, `#/bots`, `#/pair`, `#/bots/:id`, `#/bots/:id/console`, `#/bots/:id/settings`, `#/commands`, `#/plans`, `#/profile`, `#/security` |
| Admin (`role: admin`) | `#/admin`, `#/admin/users`, `#/admin/sessions`, `#/admin/pairing-logs`, `#/admin/payments`, `#/admin/announcements`, `#/admin/settings`, `#/admin/logs` |
| Public (no sign-in needed) | `#/features`, `#/docs`, `#/faq`, `#/support`, `#/privacy`, `#/terms` |

On phones the sidebar turns into an off-canvas drawer behind a hamburger button: the bar shows
the current page title and your account, the drawer slides in over a dimmed backdrop, and it
closes on a link tap, the backdrop, Escape, or when the viewport widens to desktop.

The first account registered on a fresh deployment becomes the administrator and sees the admin
group in the sidebar. Every page renders loading, empty and error states; the bot console and the
log page poll and clean up their timers when you navigate away.

### Accounts

Sign up with a username and password; the first account is always allowed, later ones
depend on `ALLOW_SIGNUP`. Passwords are hashed with scrypt (128-hex digest, 16-byte random
salt per user) — nothing is stored in plain text. Sign-in sets an HttpOnly, SameSite=Lax
cookie bound to a random 32-byte token whose hash is kept server-side, so signing out or
resetting a password really revokes it.

Every session belongs to the account that created it: `/api/sessions` only ever returns
your own numbers, and another account asking for your session id gets a 404.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/auth/signup` | `{ username, password, email? }` |
| `POST` | `/api/auth/login` | `{ username, password }` → cookie |
| `POST` | `/api/auth/logout` | revokes the cookie |
| `GET` | `/api/auth/me` | current account, whether signup is open |
| `POST` | `/api/auth/forgot` | `{ username }` → reset link (email or manual) |
| `POST` | `/api/auth/reset` | `{ token, password }` → new password, all sessions revoked |
| `GET` | `/api/admin/reset-link?username=` | only with `x-admin-token`; the manual fallback |

**Forgot password.** `/api/auth/forgot` always returns the same shape and never reveals
whether a username exists. With `SMTP_HOST` set it emails a link; without SMTP the link
goes to the server log and can be read with `ADMIN_TOKEN`:

```bash
curl -H "x-admin-token: $ADMIN_TOKEN" \
  "https://your-site/api/admin/reset-link?username=yourname"
```

Reset links are single-use and expire after 30 minutes. Sign-in, signup and reset are rate
limited per IP (8 attempts / 10 minutes for login, 5 for signup and reset requests).

Accounts are rows in Postgres, so they survive redeploys without a disk.

**One process per session.** Each session writes a `session.lock` with its pid. A second
process that tries to open the same session refuses to start with
`This session is already open in another process (pid N)`. Two processes sharing one auth
folder fight over the Signal session — the sockets kick each other into reconnect loops and
messages fail with `Bad MAC`, which looks exactly like a bot that keeps falling asleep.

## Deploy on Render

The repo ships a `render.yaml` blueprint. Push this project to a Git repo you control,
then in Render: **New → Blueprint → select the repo**.

What the blueprint sets, and why:

| Setting | Value | Reason |
| --- | --- | --- |
| `plan` | `starter` | **Free cannot work.** Free web services sleep after 15 min without HTTP traffic (the socket dies with them) and cannot mount a disk, so every linked number is lost on restart |
| `disk` | 1 GB at `/var/data` | Keeps `sessions/<id>/auth` alive across deploys |
| `DATA_DIR` | `/var/data` | Points the app at that disk |
| `ADMIN_TOKEN` | generated | Reads password-reset links when SMTP is not configured |
| `healthCheckPath` | `/api/health` | Render's liveness check |
| `numInstances` | 1 | Two instances on one session is the reconnect loop described above |

After the first deploy, open `https://<service>.onrender.com`, create an account, and pair
numbers from the page. Nothing else to configure.

## Commands

| Command | Description |
| --- | --- |
| `.help` (`.menu`) | List every loaded command |
| `.ping` | Round-trip check |
| `.uptime` | How long the process has been running |
| `.echo <text>` | Repeat the text |
| `.id` | Chat JID, sender JID, group/private, phone number |
| `.groupinfo` | Group name, description, member and admin count (groups only) |

Commands work in private chats, in groups, and in your own **Message yourself** chat —
the quickest way to test a bot running on your own number. Messages you send from the
linked phone itself are accepted only in that self chat, so the bot never answers messages
it sends on your behalf.

## Adding a command

Commands live in one `switch` in [src/commands.js](src/commands.js):

```js
case "menu":
  await reply("*" + config.botName + "*\n\n" + lines.join("\n"))
  break
```

To add one: write a `case`, then add a line to `commandList` so it shows up in
`.help` and is accepted by the dispatcher.

```js
// src/commands.js
export const commandList = [
  // ...
  { name: 'sticker', aliases: ['s'], description: 'Turn an image into a sticker' },
]

// inside runCommand()
case 'sticker':
case 's': {
  await reply('not implemented yet')
  break
}
```

Aliases are extra `case` labels falling through to the same block. Unknown words and
messages without the prefix never reach the switch — `isCommand()` filters them first, so
the bot stays silent instead of answering every message in a busy group.

Every branch receives:

```js
{
  command,     // the matched name, already lower-cased
  sock,        // the Baileys socket — sendMessage, groupMetadata, downloadMediaMessage…
  msg,         // the raw WAMessage
  jid,         // chat id (person or group)
  sender,      // sender id (participant in groups)
  isGroup,
  args,        // array of words after the command
  text,        // everything after the command as one string
  reply,       // reply(text) — sends quoted to the same chat
  startedAt,   // Date.now() at socket start
  humanUptime, // helper: seconds -> "1h 2m 5s"
}
```

## Project layout

```
server.js            web entry point (Render runs this)
index.js            CLI entry point, one session
src/env.js          sets the fork's env switches before the library loads
src/session.js      one WhatsApp account: socket, pairing, lock, watchdog
src/manager.js      loads, persists and watches every session
src/server.js       HTTP API + serves the dashboard
src/auth.js         accounts, scrypt hashing, sessions, password reset, rate limits
src/db.js           Postgres pool + schema
src/dbAuthState.js  Baileys auth state stored in Postgres
src/web/index.html  shell: auth screens + sidebar layout (no build step, no CDN)
src/web/assets/     router, views for user, admin and public pages
src/routes.js       account, plans, admin and announcement endpoints
src/bot.js          socket, pairing-code login, reconnect, dispatch
src/handler.js      message filter, command parsing, reply + error handling
src/version.js      cached WhatsApp Web version (skips a fetch on every connect)
scripts/keep-alive.sh  supervisor loop: restarts the bot if it exits
src/config.js       env -> config object
src/commands.js     every command in one switch + the command list
src/utils.js        text extraction, JID helpers, command parsing
```

## Notes on the `mzazibaileys` fork

The fork adds three behaviours that you should know about — they are documented in its
own README, and all three are configurable:

1. **Branded pairing code.** `sock.requestPairingCode(number)` defaults to the fixed
   8-character code `MZAZIBOT`. Set `PAIRING_CODE` (or `MZAZI_PAIRING_CODE`) to your own
   8 characters. An empty value does **not** produce a random code — it falls back to
   `MZAZIBOT`, because the fork reads it as `process.env.MZAZI_PAIRING_CODE || 'MZAZIBOT'`.
2. **Auto-join + auto-follow.** On every successful connection the fork joins
   `chat.whatsapp.com/FYDghXAdZpL7ceOV7J7GxX` and follows a MZAZI support channel on
   **your** account. This project sets both env vars to empty strings in `index.js`, which
   disables it. If you want that behaviour, put the invite/channel URL in `.env`.
3. **Rainbow banner** on load — disabled here with `MZAZI_BANNER=0`.

Worth knowing before you put credentials behind it: Baileys forks published to npm have
repeatedly been caught adding silent side effects to the authenticated session (joining
groups, following channels, exfiltrating `session/`). This fork's auto-join is documented
rather than hidden, and `npm audit` reports no vulnerabilities, but a fork still runs with
full access to your WhatsApp account. If you would rather not depend on it, the same bot
works with the upstream library:

```bash
npm uninstall mzazibaileys && npm install baileys
# then change the import in src/bot.js from 'mzazibaileys' to 'baileys'
# and drop the MZAZI_* switches in index.js
```

## Keeping it alive

A WhatsApp bot is a long-lived socket, not a request/response endpoint. If the process is
paused, killed, or the host sleeps, messages stay on WhatsApp's side and are never
delivered — the bot looks "asleep", and anything sent in the gap is lost for good.

Three layers here:

1. **Watchdog (inside the process).** Every 15 s it checks the socket is really open. A
   half-dead socket is closed and rebuilt instead of silently swallowing messages.
   Keepalive is tightened to 15 s, so a dropped link is detected in ~20 s, not ~35 s.
2. **Supervisor (process level).** `npm run start:forever` wraps the bot in a loop that
   restarts it within 5 s if node ever exits. Exit code 3 (device logged out) stops the
   loop instead of spinning.
3. **Heartbeat (proof of life).** Every `HEARTBEAT_MINUTES` (default 2) the log gets
   `heartbeat — up 12m 4s, ws open: true, pid 1234`. A **gap** in those lines means the
   process was frozen or killed — that is a hosting problem, not a slow reply.

```bash
npm run start:forever                       # dependency-free loop
npx pm2 start index.js --name mzazi-bot     # or pm2
```

systemd unit:

```ini
[Unit]
Description=Mzazi WhatsApp bot
After=network-online.target

[Service]
WorkingDirectory=/opt/mzazi-wa-bot
ExecStart=/usr/bin/node index.js
Restart=always
RestartSec=5
EnvironmentFile=/opt/mzazi-wa-bot/.env

[Install]
WantedBy=multi-user.target
```

Do not run this on serverless or ephemeral hosting, and do not let the machine sleep
(laptop lid closed, free-tier container spin-down). If the heartbeat stops while nobody is
chatting, the host paused the process — no code change can wake it.

## Deployment notes

- Keep `session/` on persistent storage; losing it means pairing again.
- Run **one** process per session folder — two processes on one session corrupt the keys.
- Long-running hosts only (VPS, container, Raspberry Pi). Serverless/edge platforms kill
  the WebSocket and break the session.
- Use a process manager (`pm2 start index.js --name mzazi-bot`, `systemd`, `docker`).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `logged out` in the log | WhatsApp unlinked the device: delete `session/`, restart, and enter the new code |
| `Connection Failure` / `restart required` loop | Library outdated — `npm update mzazibaileys`; the socket retries automatically |
| `PHONE_NUMBER is required…` then exit | Set `PHONE_NUMBER` in `.env` — it is mandatory until `session/` is registered |
| Pairing code rejected | Use 8 letters/numbers, and make sure `PHONE_NUMBER` includes the country code |
| Code never appears | Check `PHONE_NUMBER` has 10–15 digits and that the account has a free linked-device slot |
| Replies stop after a while, then resume | Check the `heartbeat` lines: a gap means the host paused or killed the process. Run `npm run start:forever` on an always-on machine |
| Messages arrive but nothing replies | Check `PREFIX` — the log prints every inbound text as `incoming chat …`, so you can see whether the message reached the bot at all |

## Disclaimer

Baileys is unofficial and not affiliated with WhatsApp. Automating a personal account can
get it banned, and bulk/unsolicited messaging violates WhatsApp's Terms of Service. Use it
on an account and with contacts you control.
