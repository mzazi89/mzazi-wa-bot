import { esc } from './ui.js'

const page = (title, intro, body) => ({
  html: `
    <div class="panel pad" style="margin-bottom:16px">
      <h2 style="font-size:18px">${esc(title)}</h2>
      <p class="hint" style="margin:0">${esc(intro)}</p>
    </div>
    <div class="prose">${body}</div>`,
})

// ── features ────────────────────────────────────────────────────────────────
export async function features() {
  const groups = [
    {
      title: 'Pairing that needs no camera',
      body: 'Most bots make you scan a QR code from a terminal. Here the server asks WhatsApp for an 8-character pairing code and shows it on the page — type it once on the phone and the device is linked.',
      points: ['Works from any browser, including phones', 'Code refreshes automatically if it expires', 'No Selenium, no headless Chrome, no 500 MB of RAM'],
    },
    {
      title: 'Many numbers, one deployment',
      body: 'Every number gets its own session, its own credentials and its own socket. They reconnect independently, so one bad number never takes the others offline.',
      points: ['Per-bot prefix, read receipts and group policy', 'Independent restart per number', 'Ownership: you only ever see your own bots'],
    },
    {
      title: 'Commands in one place',
      body: 'Commands live in a single switch statement, so adding behaviour is a case and one line in the command list — no plugin loader, no convention to remember.',
      points: ['Unknown words are ignored, never answered', 'Aliases are just extra case labels', 'Command list feeds the help menu automatically'],
    },
    {
      title: 'Built to stay awake',
      body: 'A watchdog checks every socket every 15 seconds and rebuilds a half-dead connection instead of silently swallowing messages. Reconnects are guarded so two sockets can never fight over one session.',
      points: ['Keepalive tightened to 15 s', 'Session lock prevents duplicate processes', 'Heartbeat lines you can read in the log'],
    },
  ]

  return page(
    'What this bot does',
    'A WhatsApp command bot you run yourself, with a web console for pairing and monitoring.',
    `
    <div class="grid two">
      ${groups.map((g) => `
        <div class="panel pad">
          <h3 style="margin-top:0">${esc(g.title)}</h3>
          <p style="margin:0 0 8px">${esc(g.body)}</p>
          <ul>${g.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
        </div>`).join('')}
    </div>

    <h2>Under the hood</h2>
    <p>Node.js 22, Express, and <code>mzazibaileys</code> — a fork of Baileys that talks to WhatsApp Web over a
    WebSocket. Sessions are files on disk, accounts are JSON with scrypt-hashed passwords, and there is no database
    to operate. The whole thing fits in a small container.</p>

    <h2>What it is not</h2>
    <p>It is not an official WhatsApp API. Baileys is unofficial, so a number could be limited or banned for
    automated use. Run it on a number you control, and do not use it for bulk or unsolicited messaging.</p>`
  )
}

// ── documentation ───────────────────────────────────────────────────────────
export async function docs() {
  return page(
    'Documentation',
    'Everything you need to run this bot yourself.',
    `
    <h2>1. Create an account</h2>
    <p>Open the site, press <b>Create account</b>, and choose a username and a password of at least 8 characters.
    The first account registered on a fresh deployment is the administrator; later accounts are normal users.</p>

    <h2>2. Pair a number</h2>
    <ol>
      <li>Go to <b>Pair new bot</b> and enter the number with its country code, digits only (for example <code>254712345678</code>).</li>
      <li>A card appears with an 8-character code. It is requested from WhatsApp the moment the socket needs a device.</li>
      <li>On that phone: <b>WhatsApp → Linked devices → Link a device → Link with phone number instead</b>, then type the code.</li>
      <li>The card switches to <b>connected</b> by itself. The session is saved, so a restart does not need a new code.</li>
    </ol>

    <h2>3. Talk to the bot</h2>
    <p>Commands use a prefix, <code>.</code> by default:</p>
    <pre><code>.menu      list every command
.ping      round-trip check
.uptime    how long the bot has been running
.echo hi   repeat the text
.id        chat and sender identifiers
.groupinfo group name, members and admins</code></pre>
    <p>The bot answers in private chats, in groups, and in your own <b>Message yourself</b> chat — the quickest way
    to test a bot running on your own number. Words without the prefix are ignored, so ordinary conversation is safe.</p>

    <h2>4. Per-bot settings</h2>
    <p>Open a bot → <b>Settings</b>. The prefix, read receipts, typing indicator, group policy and welcome message are
    stored per number and applied by restarting that bot's socket.</p>

    <h2>5. Watching it work</h2>
    <p><b>Bot console</b> streams the last 80 events for one bot every three seconds. <b>Admin → System logs</b> shows
    every event on the platform, filterable by type. If a command looks slow, the console distinguishes the message
    <em>waiting</em> for the host from the bot actually <em>replying</em>.</p>

    <h2>6. Hosting</h2>
    <p>A WhatsApp bot is a long-lived socket. Serverless platforms and hosts that sleep break it, and the credentials
    need a persistent disk:</p>
    <pre><code>plan: starter          # free instances sleep and cannot mount a disk
disk: 1 GB at /var/data
DATA_DIR=/var/data
numInstances: 1        # two processes on one session cause reconnect loops</code></pre>

    <h2>7. Troubleshooting</h2>
    <ul>
      <li><b>Code never appears</b> — check the number is 10–15 digits and the account has a free linked-device slot (4 maximum).</li>
      <li><b>Commands ignored</b> — the prefix is missing, or the bot is not the account you are messaging.</li>
      <li><b>Reconnects in a loop</b> — another process is using the same session; the session lock refuses to start twice.</li>
      <li><b>Sessions lost after deploy</b> — no persistent disk mounted, so the credential folder was wiped.</li>
    </ul>`
  )
}

// ── faq ─────────────────────────────────────────────────────────────────────
export async function faq() {
  const items = [
    ['Do I need to keep my phone online?', 'No. After linking, the bot is a linked device like WhatsApp Web. Your phone can be off; the bot keeps working as long as the server is running.'],
    ['Is this the official WhatsApp API?', 'No. It uses Baileys, an unofficial library that speaks the WhatsApp Web protocol. That also means a number can be limited if it is used for spam.'],
    ['How many numbers can I link?', 'WhatsApp allows up to four linked devices per account, and your plan sets how many bots you can create: 1 on Free, 3 on Starter, 10 on Pro.'],
    ['Why a pairing code instead of a QR code?', 'A code is typeable on a phone and needs no terminal or camera. The server requests it, you read it on the page.'],
    ['What happens if my server restarts?', 'The session is stored on disk, so the bot reconnects by itself. If the disk is missing (for example on a free plan), the credentials are lost and you pair again.'],
    ['Can two people share one account?', 'Accounts are separate and each sees only its own bots. Multiple admins can see everything from the admin panel.'],
    ['How do I reset a forgotten password?', 'Use <b>Forgot password</b>. With SMTP configured the link arrives by email; without it the link is written to the server log and can be fetched with the admin token. Links are single-use and expire after 30 minutes.'],
    ['Does the bot read my messages?', 'It processes incoming messages to detect commands and stores only recent activity (bulleted in the console). It does not keep your chat history.'],
    ['Can I use it in groups?', 'Yes, per bot. Group replies can be disabled in the bot settings if you only want private chats.'],
    ['Why does a reply sometimes take a minute?', 'Usually the host was asleep and the message waited. The console shows how long a message waited before the bot saw it, separately from how long the reply took.'],
  ]

  return page(
    'Frequently asked questions',
    'Short answers to the things people ask most.',
    `<div class="list">${items.map(([q, a]) => `
      <details class="list-item" style="display:block">
        <summary style="cursor:pointer;font-weight:500">${esc(q)}</summary>
        <div style="color:var(--muted);font-size:13.5px;margin-top:6px">${esc(a)}</div>
      </details>`).join('')}</div>

    <h2>Still stuck?</h2>
    <p>Check the <a href="#/docs">documentation</a> or <a href="#/support">contact support</a>.</p>`
  )
}

// ── support ─────────────────────────────────────────────────────────────────
export async function support() {
  const email = 'support@mzazi.shop'
  return {
    html: `
      <div class="panel pad" style="margin-bottom:16px">
        <h2 style="font-size:18px">Contact &amp; support</h2>
        <p class="hint" style="margin:0">Tell us what broke, and include the bot label and roughly when it happened.</p>
      </div>

      <div class="grid two">
        <form class="panel pad" id="supportForm">
          <h3 style="margin-top:0">Send a message</h3>
          <div class="field">
            <label for="topic">Topic</label>
            <select id="topic" style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--panel-2);color:var(--text)">
              <option>Pairing problem</option>
              <option>Bot not replying</option>
              <option>Billing and plans</option>
              <option>Account access</option>
              <option>Something else</option>
            </select>
          </div>
          <div class="field">
            <label for="message">Message</label>
            <input type="text" id="message" placeholder="Describe the problem" required />
          </div>
          <button class="primary" type="submit">Open in email app</button>
          <div class="meta">This form opens your mail client — nothing is sent to a server we cannot monitor.</div>
        </form>

        <div class="panel pad">
          <h3 style="margin-top:0">Direct</h3>
          <dl class="kv">
            <dt>Email</dt><dd><a href="mailto:${esc(email)}">${esc(email)}</a></dd>
            <dt>Response time</dt><dd>Usually within one working day</dd>
            <dt>Status page</dt><dd><a href="#/api/health" target="_blank" rel="noreferrer">/api/health</a></dd>
          </dl>
          <div class="meta">For account access problems, include the username (never the password).</div>
          <div class="actions">
            <a class="nav-item" style="display:inline-flex" href="#/docs">Read the docs first</a>
            <a class="nav-item" style="display:inline-flex" href="#/faq">Browse the FAQ</a>
          </div>
        </div>
      </div>`,
    bind(root) {
      root.querySelector('#supportForm')?.addEventListener('submit', (e) => {
        e.preventDefault()
        const topic = root.querySelector('#topic').value
        const message = root.querySelector('#message').value
        const subject = encodeURIComponent(`[Support] ${topic}`)
        const body = encodeURIComponent(`${message}\n\n— sent from the Mzazi Bot support page`)
        location.href = `mailto:${email}?subject=${subject}&body=${body}`
      })
    },
  }
}

// ── privacy ─────────────────────────────────────────────────────────────────
export async function privacy() {
  return page(
    'Privacy policy',
    `Last updated ${new Date().toISOString().slice(0, 10)}.`,
    `
    <h2>What we store</h2>
    <ul>
      <li><b>Account:</b> username, optional email, a scrypt password hash with a random salt, plan and timestamps. Passwords are never stored or logged in readable form.</li>
      <li><b>Bot sessions:</b> the WhatsApp credentials WhatsApp issues when you link a device, plus the label and number you entered.</li>
      <li><b>Activity:</b> a capped log of bot events (pairing, connect, settings, plan changes) used by the console and the admin panel.</li>
      <li><b>Sign-in sessions:</b> a random token in an HttpOnly cookie; the server keeps only its hash.</li>
    </ul>

    <h2>What we do not store</h2>
    <p>Your WhatsApp chat history is not saved. Messages are read in memory only to detect a command and are
    discarded afterwards; the console shows the last few events, not message bodies.</p>

    <h2>Where it lives</h2>
    <p>Everything is written under the server's data directory — <code>DATA_DIR</code>. On this deployment that is a
    disk attached to the service. Nothing is sent to a third party, with one exception: WhatsApp itself, which is how
    the bot works.</p>

    <h2>Third parties</h2>
    <p>No analytics, advertising or tracking scripts are loaded. The page uses no external CDN. If SMTP is configured
    for password resets, your email address is passed to that mail provider when a reset is requested.</p>

    <h2>Retention and deletion</h2>
    <p>Removing a bot unlinks the device and deletes its credentials. Password resets and sign-outs revoke tokens
    immediately. Deleting an account removes its data; contact support to request it.</p>

    <h2>Your rights</h2>
    <p>You can export or delete your data by asking support. We answer data requests within 30 days.</p>

    <h2>Contact</h2>
    <p>Questions about this policy: <a href="#/support">support</a>.</p>`
  )
}

// ── terms ───────────────────────────────────────────────────────────────────
export async function terms() {
  return page(
    'Terms of service',
    `Last updated ${new Date().toISOString().slice(0, 10)}.`,
    `
    <h2>1. What this service is</h2>
    <p>A self-hosted control panel for a WhatsApp command bot built on the unofficial Baileys library. It is not
    affiliated with, endorsed by, or supported by WhatsApp or Meta.</p>

    <h2>2. Your account</h2>
    <p>Keep your password private and your recovery email current. You are responsible for everything done through
    your account and for the numbers you link. One person per account; do not share credentials.</p>

    <h2>3. Acceptable use</h2>
    <ul>
      <li>No bulk messaging, unsolicited advertising or scraping of contacts.</li>
      <li>No harassment, impersonation or illegal content.</li>
      <li>No attempts to disrupt the service or access another account's data.</li>
    </ul>
    <p>Automating a WhatsApp account may violate WhatsApp's Terms of Service and can lead to the number being
    limited or banned. You accept that risk when you link a number.</p>

    <h2>4. Plans and payment</h2>
    <p>Paid plans are billed per month in advance. If no payment provider is connected, plan changes create an
    invoice with the status <em>pending</em> that an administrator settles manually — nothing is charged
    automatically. Plans may be changed or cancelled at any time; access continues until the end of the period.</p>

    <h2>5. Availability</h2>
    <p>The service is provided "as is". We aim for continuous operation but cannot guarantee it: hosting restarts,
    WhatsApp protocol changes and network faults can interrupt a bot. Do not rely on it for anything where a missed
    message causes harm.</p>

    <h2>6. Data loss</h2>
    <p>Bot credentials live on the server's disk. If that disk is not persistent, a redeploy removes the link and you
    must pair the number again. Keep your own record of which numbers are linked.</p>

    <h2>7. Termination</h2>
    <p>Accounts may be suspended for abuse or non-payment. You may delete a bot at any time; deleting the account ends
    the agreement.</p>

    <h2>8. Liability</h2>
    <p>To the extent permitted by law, liability is limited to the amount paid in the previous three months. We are
    not liable for indirect losses, lost messages or account bans imposed by WhatsApp.</p>

    <h2>9. Changes</h2>
    <p>These terms may be updated; material changes are announced in the dashboard before they take effect.</p>`
  )
}
