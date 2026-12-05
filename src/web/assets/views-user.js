import {
  esc, fmtDate, relTime, statusPill, stat, table, empty, loading,
  sectionHead, noticeTile, planTone,
} from './ui.js'

/** Card used by the overview and by My bots, so both stay identical. */
function botCard(s, prefix) {
  const since = s.connectedAt ? new Date(s.connectedAt).toLocaleTimeString() : ''
  return `
  <div class="panel card">
    <div class="card-top">
      <div>
        <h3>${esc(s.name)}</h3>
        <div class="phone">+${esc(s.phoneNumber || '—')}</div>
      </div>
      <div class="spacer"></div>
      ${statusPill(s.status)}
    </div>

    ${s.qrPending ? `
      <div class="code-box" style="display:flex;gap:18px;align-items:center;flex-wrap:wrap">
        <img src="/api/sessions/${encodeURIComponent(s.id)}/qr.svg?v=${Math.floor(Date.now() / 20000)}"
             alt="Scan this QR with WhatsApp" width="200" height="200"
             style="width:200px;height:200px;border-radius:12px;background:#fff;padding:6px" />
        <div style="flex:1;min-width:180px">
          <div class="code-label">Scan to link</div>
          <ol class="steps">
            <li>Open WhatsApp on the phone that will run this bot</li>
            <li><b>Linked devices</b> → <b>Link a device</b></li>
            <li>Point the camera at this code — it refreshes on its own</li>
          </ol>
        </div>
      </div>` : ''}

    ${s.pairingCode ? `
      <div class="code-box">
        <div class="code-label">Pairing code for this number</div>
        <div class="code-row">
          <span class="code">${esc(s.pairingCode)}</span>
          <button class="small" data-copy="${esc(s.pairingCode)}">Copy</button>
        </div>
        <ol class="steps">
          <li>Open WhatsApp on +${esc(s.phoneNumber)} → <b>Linked devices</b></li>
          <li><b>Link a device</b> → <b>Link with phone number instead</b></li>
          <li>Type the code above. This page updates on its own.</li>
        </ol>
      </div>` : ''}

    ${s.status === 'open' ? `<div class="meta">Connected since ${since} · commands: <code class="inline">${esc(prefix)}ping</code></div>` : ''}
    ${s.error ? `<div class="err-line">${esc(s.error)}</div>` : ''}

    ${s.lastSeenAt ? `<div class="meta">Last message read: ${relTime(s.lastSeenAt)}</div>` : ''}

    <div class="actions">
      <a class="nav-item" style="display:inline-flex" href="#/bots/${encodeURIComponent(s.id)}">Open</a>
      <button class="small" data-restart="${esc(s.id)}">Restart</button>
      <button class="small danger" data-delete="${esc(s.id)}">Unlink &amp; delete</button>
    </div>
  </div>`
}

function bindBotActions(root, ctx) {
  root.addEventListener('click', async (e) => {
    const copy = e.target.closest('[data-copy]')
    if (copy) {
      try { await navigator.clipboard.writeText(copy.dataset.copy); ctx.toast('Code copied') }
      catch { ctx.toast('Copy failed — select the code manually') }
      return
    }
    const restart = e.target.closest('[data-restart]')
    if (restart) {
      restart.disabled = true
      try {
        await ctx.api(`/api/sessions/${restart.dataset.restart}/restart`, { method: 'POST' })
        ctx.toast('Restarting — a fresh code appears shortly')
        ctx.refresh()
      } catch (err) { ctx.toast(err.message) }
      restart.disabled = false
      return
    }
    const del = e.target.closest('[data-delete]')
    if (del) {
      if (!confirm('Unlink this device and delete its saved session?')) return
      try {
        await ctx.api(`/api/sessions/${del.dataset.delete}`, { method: 'DELETE' })
        ctx.toast('Bot removed')
        ctx.refresh()
      } catch (err) { ctx.toast(err.message) }
    }
  })
}

// ── 1. dashboard overview ───────────────────────────────────────────────────
export async function dashboard(ctx) {
  const data = await ctx.api('/api/overview')
  const connected = data.sessions.filter((s) => s.connected).length
  const awaiting = data.sessions.filter((s) => s.pairingCode).length

  const html = `
    <div class="grid four">
      ${stat('Bots', data.sessions.length, `limit ${ctx.me?.limits?.maxBots ?? '—'}`)}
      ${stat('Connected', connected, connected ? 'receiving messages' : 'nothing linked yet')}
      ${stat('Awaiting code', awaiting, awaiting ? 'enter the code on the phone' : 'no pending links')}
      ${stat('Plan', data.plan.name, data.plan.price ? `$${data.plan.price}/month` : 'no card required')}
    </div>

    ${data.announcements.length ? `
      <div class="section">
        ${sectionHead('Announcements', 'From the administrators')}
        <div class="list">${data.announcements.map(noticeTile).join('')}</div>
      </div>` : ''}

    <div class="section">
      ${sectionHead('Your bots', 'Pairing state updates by itself',
        `<a class="nav-item" style="display:inline-flex" href="#/pair">Pair a new bot</a>`)}
      ${data.sessions.length
        ? `<div class="sessions">${data.sessions.map((s) => botCard(s, ctx.me?.prefix || '.')).join('')}</div>`
        : empty('No bots yet. Pair your first WhatsApp number to get started.', '<a class="nav-item" style="display:inline-flex" href="#/pair">Pair a new bot</a>')}
    </div>

    <div class="section">
      ${sectionHead('Recent activity', 'The last events on your bots')}
      ${data.events.length ? `<div class="panel pad"><div class="list">
        ${data.events.slice(0, 12).map((e) => `
          <div class="list-item">
            <div style="flex:1"><b style="font-size:13px">${esc(e.type)}</b>
              <div style="color:var(--muted);font-size:13px">${esc(e.message)}</div></div>
            <div class="time">${relTime(e.at)}</div>
          </div>`).join('')}
      </div></div>` : empty('No activity yet — events appear once a bot is paired.')}
    </div>`

  return {
    html,
    bind(root) {
      bindBotActions(root, ctx)
    },
  }
}

// ── 2. my bots ──────────────────────────────────────────────────────────────
export async function bots(ctx) {
  const data = await ctx.api('/api/sessions')
  const rows = data.sessions.map((s) => [
    `<a href="#/bots/${encodeURIComponent(s.id)}" style="color:inherit"><b>${esc(s.name)}</b></a>`,
    `<span class="mono">+${esc(s.phoneNumber)}</span>`,
    statusPill(s.status),
    s.connectedAt ? relTime(s.connectedAt) : '—',
    `<span style="display:flex;gap:6px;flex-wrap:wrap">
       <a class="nav-item" style="display:inline-flex" href="#/bots/${encodeURIComponent(s.id)}/console">Console</a>
       <a class="nav-item" style="display:inline-flex" href="#/bots/${encodeURIComponent(s.id)}/settings">Settings</a>
       <button class="small danger" data-delete="${esc(s.id)}">Unlink</button>
     </span>`,
  ])

  return {
    html: `
      <div class="grid three">
        ${stat('Total bots', data.sessions.length)}
        ${stat('Connected', data.sessions.filter((s) => s.connected).length)}
        ${stat('Plan limit', ctx.me?.limits?.maxBots ?? '—')}
      </div>
      <div class="section">
        ${sectionHead('Bot sessions', 'One row per WhatsApp number',
          `<a class="nav-item" style="display:inline-flex" href="#/pair">Pair new bot</a>`)}
        ${rows.length
          ? table(['Label', 'Number', 'Status', 'Connected', 'Actions'], rows)
          : empty('No bot sessions yet.', '<a class="nav-item" style="display:inline-flex" href="#/pair">Pair a new bot</a>')}
      </div>`,
    bind(root) {
      root.addEventListener('click', async (e) => {
        const del = e.target.closest('[data-delete]')
        if (!del) return
        if (!confirm('Unlink this device and delete its saved session?')) return
        try {
          await ctx.api(`/api/sessions/${del.dataset.delete}`, { method: 'DELETE' })
          ctx.toast('Bot removed')
          ctx.refresh()
        } catch (err) { ctx.toast(err.message) }
      })
    },
  }
}

// ── 3. pair a new bot ───────────────────────────────────────────────────────
export async function pair(ctx) {
  const me = ctx.me || {}
  const atLimit = (me.limits?.bots ?? 0) >= (me.limits?.maxBots ?? 1)

  return {
    html: `
      ${atLimit ? `<div class="notice warning" style="margin-bottom:14px">
        You have reached the ${esc(me.plan?.name || 'Free')} plan limit of ${esc(me.limits?.maxBots)} bot(s).
        <a href="#/plans" style="color:inherit;text-decoration:underline">Upgrade</a> to add another number.</div>` : ''}
      <div class="panel pad">
        <h2>Pair a number</h2>
        <p class="hint">The bot asks WhatsApp for an 8-character pairing code — no QR, nothing to scan.</p>
        <form class="new" id="pairForm">
          <div>
            <label for="name">Label (optional)</label>
            <input type="text" id="name" placeholder="Support line" maxlength="40" />
          </div>
          <div>
            <label for="mode">How to link</label>
            <select id="mode" style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--panel-2);color:var(--text)">
              <option value="code">Pairing code (type 8 characters)</option>
              <option value="qr">QR code (scan with the camera)</option>
            </select>
          </div>
          <div>
            <label for="phone">WhatsApp number <span style="font-weight:400">(needed for pairing code only)</span></label>
            <input type="tel" id="phone" placeholder="254712345678 or 0748154659" inputmode="numeric" autocomplete="off" />
          </div>
          <button class="primary" type="submit" id="pairBtn" ${atLimit ? 'disabled' : ''}>Get pairing code</button>
        </form>
      </div>

      <div class="section">
        ${sectionHead('How pairing works', 'Three steps, about 30 seconds')}
        <div class="panel pad">
          <ol class="steps">
            <li><b>Pairing code:</b> enter the number, we show an 8-character code, you type it in WhatsApp.</li>
            <li><b>QR code:</b> no number needed — the bot shows a QR and you scan it from <b>Linked devices → Link a device</b>.</li>
            <li>Numbers can be typed local (<code class="inline">0748154659</code>) or international (<code class="inline">+254 748 154 659</code>); both are accepted.</li>
          </ol>
          <div class="meta">The session is saved, so the bot reconnects on its own after a restart.</div>
        </div>
      </div>`,
    bind(root, c) {
      root.querySelector('#pairForm')?.addEventListener('submit', async (e) => {
        e.preventDefault()
        const btn = root.querySelector('#pairBtn')
        btn.disabled = true
        btn.textContent = 'Requesting…'
        try {
          const { session } = await c.api('/api/sessions', {
            method: 'POST',
            body: JSON.stringify({
              name: root.querySelector('#name').value,
              phoneNumber: root.querySelector('#phone').value,
              mode: root.querySelector('#mode').value,
            }),
          })
          c.toast('Bot created — a pairing code appears in a moment')
          c.go(`/bots/${session.id}`)
        } catch (err) {
          c.toast(err.message)
          btn.disabled = false
          btn.textContent = 'Get pairing code'
        }
      })
    },
  }
}

// ── 4. bot detail (entry point to console + settings) ───────────────────────
export async function botDetail(ctx) {
  const [id] = ctx.params
  const { bot } = await ctx.api(`/api/sessions/${encodeURIComponent(id)}/logs?limit=1`)

  return {
    html: `
      <div class="tabs">
        <button class="tab active">Overview</button>
        <button class="tab" data-go="#/bots/${encodeURIComponent(id)}/console">Console</button>
        <button class="tab" data-go="#/bots/${encodeURIComponent(id)}/settings">Settings</button>
        <button class="tab" data-go="#/bots">All bots</button>
      </div>
      <div class="sessions">${botCard(bot, bot.settings?.prefix || '.')}</div>
      <div class="section">
        ${sectionHead('Test a command', 'Runs the real dispatcher without sending anything to WhatsApp')}
        <div class="panel pad">
          <form id="testForm" class="new" style="grid-template-columns:1fr auto">
            <div>
              <label for="testCmd">Command</label>
              <input type="text" id="testCmd" value=".ping" placeholder=".ping" />
            </div>
            <button class="primary" type="submit" id="testBtn" style="width:auto">Run</button>
          </form>
          <pre id="testOut" class="mono" style="display:none;margin:14px 0 0;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--panel-2);white-space:pre-wrap"></pre>
          <div class="meta">Use this to tell a broken command apart from a message WhatsApp never delivered.</div>
        </div>
      </div>

      <div class="section">
        ${sectionHead('Configuration', 'Applied the next time this bot starts')}
        <div class="panel pad">
          <dl class="kv">
            <dt>Prefix</dt><dd><code class="inline">${esc(bot.settings?.prefix || '.')}</code></dd>
            <dt>Read receipts</dt><dd>${bot.settings?.readMessages ? 'on' : 'off'}</dd>
            <dt>Typing indicator</dt><dd>${bot.settings?.sendPresence ? 'on' : 'off'}</dd>
            <dt>Group commands</dt><dd>${bot.settings?.respondToGroups ? 'enabled' : 'disabled'}</dd>
            <dt>Greeting</dt><dd>${bot.settings?.greeting ? esc(bot.settings.greeting) : '—'}</dd>
            <dt>Last message read</dt><dd>${bot.lastSeenAt ? relTime(bot.lastSeenAt) : 'never'}</dd>
          </dl>
          <div class="actions">
            <a class="nav-item" style="display:inline-flex" href="#/bots/${encodeURIComponent(id)}/settings">Edit settings</a>
            <a class="nav-item" style="display:inline-flex" href="#/bots/${encodeURIComponent(id)}/console">Open console</a>
          </div>
        </div>
      </div>`,
    bind(root, c) {
      bindBotActions(root, c)
      root.addEventListener('click', (e) => {
        const go = e.target.closest('[data-go]')
        if (go) c.go(go.dataset.go.replace('#', ''))
      })

      root.querySelector('#testForm')?.addEventListener('submit', async (e) => {
        e.preventDefault()
        const out = root.querySelector('#testOut')
        const btn = root.querySelector('#testBtn')
        btn.disabled = true
        try {
          const result = await c.api(`/api/sessions/${encodeURIComponent(id)}/test`, {
            method: 'POST',
            body: JSON.stringify({ command: root.querySelector('#testCmd').value }),
          })
          out.style.display = 'block'
          out.textContent = `${result.reply}\n\n— ${result.command} answered in ${result.ms} ms`
        } catch (err) {
          out.style.display = 'block'
          out.textContent = `Error: ${err.message}`
        } finally {
          btn.disabled = false
        }
      })
    },
  }
}

// ── 5. bot console / live logs ──────────────────────────────────────────────
export async function botConsole(ctx) {
  const [id] = ctx.params
  const { bot, events } = await ctx.api(`/api/sessions/${encodeURIComponent(id)}/logs?limit=80`)

  const renderEvents = (list) => (list.length
    ? list.map((e) => `
        <div class="list-item">
          <div class="time">${new Date(e.at).toLocaleTimeString()}</div>
          <div style="flex:1">
            <b style="font-size:12.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)">${esc(e.type)}</b>
            <div style="font-size:13px">${esc(e.message)}</div>
          </div>
        </div>`).join('')
    : `<div class="empty-state">No events for this bot yet. Send <code class="inline">${esc(bot.settings?.prefix || '.')}ping</code> from WhatsApp to see activity.</div>`)

  return {
    html: `
      <div class="tabs">
        <button class="tab" data-go="/bots/${encodeURIComponent(id)}">Overview</button>
        <button class="tab active">Console</button>
        <button class="tab" data-go="/bots/${encodeURIComponent(id)}/settings">Settings</button>
      </div>

      <div class="grid three">
        ${stat('Status', bot.status)}
        ${stat('Events shown', events.length)}
        ${stat('Connected since', bot.connectedAt ? relTime(bot.connectedAt) : '—')}
      </div>

      <div class="section">
        ${sectionHead('Live console', 'Refreshes every 3 seconds while this page is open',
          `<button class="small" id="consoleRefresh">Refresh now</button>`)}
        <div class="panel pad" id="consoleFeed"><div class="list">${renderEvents(events)}</div></div>
      </div>`,
    bind(root, c) {
      const feed = root.querySelector('#consoleFeed')
      const pull = async () => {
        try {
          const { events: fresh } = await c.api(`/api/sessions/${encodeURIComponent(id)}/logs?limit=80`)
          feed.innerHTML = `<div class="list">${renderEvents(fresh)}</div>`
        } catch { /* keep the last good view */ }
      }
      const timer = setInterval(pull, 3000)
      c.onLeave(() => clearInterval(timer))

      root.querySelector('#consoleRefresh')?.addEventListener('click', pull)
      root.addEventListener('click', (e) => {
        const go = e.target.closest('[data-go]')
        if (go) c.go(go.dataset.go)
      })
    },
  }
}

// ── 6. bot settings ─────────────────────────────────────────────────────────
export async function botSettings(ctx) {
  const [id] = ctx.params
  const { settings, defaults } = await ctx.api(`/api/sessions/${encodeURIComponent(id)}/settings`)

  return {
    html: `
      <div class="tabs">
        <button class="tab" data-go="/bots/${encodeURIComponent(id)}">Overview</button>
        <button class="tab" data-go="/bots/${encodeURIComponent(id)}/console">Console</button>
        <button class="tab active">Settings</button>
      </div>

      <form class="panel pad" id="botSettingsForm">
        <h2>Behaviour</h2>
        <p class="hint">Saved per bot and applied by restarting its socket.</p>

        <div class="field" style="max-width:220px">
          <label for="prefix">Command prefix</label>
          <input type="text" id="prefix" maxlength="3" value="${esc(settings.prefix)}" />
          <div class="meta">Default <code class="inline">${esc(defaults.prefix)}</code>. Use <code class="inline">.</code> or <code class="inline">!</code>.</div>
        </div>

        <div class="list" style="margin:14px 0">
          <label class="switch list-item" style="cursor:pointer">
            <input type="checkbox" id="readMessages" ${settings.readMessages ? 'checked' : ''} />
            <span><b>Mark chats as read</b><br /><span style="color:var(--muted);font-size:12.5px">Sends a read receipt before replying. Runs in the background.</span></span>
          </label>
          <label class="switch list-item" style="cursor:pointer">
            <input type="checkbox" id="sendPresence" ${settings.sendPresence ? 'checked' : ''} />
            <span><b>Typing indicator</b><br /><span style="color:var(--muted);font-size:12.5px">Shows "typing…" — costs an extra round trip per command.</span></span>
          </label>
          <label class="switch list-item" style="cursor:cursor">
            <input type="checkbox" id="respondToGroups" ${settings.respondToGroups ? 'checked' : ''} />
            <span><b>Answer in groups</b><br /><span style="color:var(--muted);font-size:12.5px">Turn off to make this bot private-chat only.</span></span>
          </label>
        </div>

        <div class="field">
          <label for="greeting">Welcome message (optional)</label>
          <input type="text" id="greeting" maxlength="280" value="${esc(settings.greeting || '')}" placeholder="Hi! Send .menu to see what I can do." />
        </div>

        <div class="actions">
          <button class="primary" type="submit" id="saveBot" style="width:auto">Save and restart</button>
        </div>
      </form>`,
    bind(root, c) {
      root.addEventListener('click', (e) => {
        const go = e.target.closest('[data-go]')
        if (go) c.go(go.dataset.go)
      })
      root.querySelector('#botSettingsForm')?.addEventListener('submit', async (e) => {
        e.preventDefault()
        const btn = root.querySelector('#saveBot')
        btn.disabled = true
        btn.textContent = 'Saving…'
        try {
          await c.api(`/api/sessions/${encodeURIComponent(id)}/settings`, {
            method: 'PUT',
            body: JSON.stringify({
              prefix: root.querySelector('#prefix').value,
              readMessages: root.querySelector('#readMessages').checked,
              sendPresence: root.querySelector('#sendPresence').checked,
              respondToGroups: root.querySelector('#respondToGroups').checked,
              greeting: root.querySelector('#greeting').value,
            }),
          })
          c.toast('Settings saved — bot restarting')
          c.refresh()
        } catch (err) { c.toast(err.message) }
        finally { btn.disabled = false; btn.textContent = 'Save and restart' }
      })
    },
  }
}

// ── 7. commands ─────────────────────────────────────────────────────────────
export async function commands(ctx) {
  const { commands: list, prefix } = await ctx.api('/api/commands')
  const rows = list.map((c) => [
    `<code class="inline">${esc(prefix)}${esc(c.name)}</code>`,
    c.aliases?.length ? c.aliases.map((a) => `<code class="inline">${esc(prefix)}${esc(a)}</code>`).join(' ') : '—',
    esc(c.description),
    c.name === 'groupinfo' ? 'groups' : 'everywhere',
  ])

  return {
    html: `
      <div class="notice info" style="margin-bottom:14px">
        Commands are matched on the prefix <code class="inline">${esc(prefix)}</code>. Words without it are ignored,
        so the bot never answers ordinary chat.
      </div>
      ${sectionHead('Built-in commands', `${list.length} commands`)}
      ${table(['Command', 'Aliases', 'What it does', 'Where'], rows)}`,
  }
}

// ── 8. plans / subscription ─────────────────────────────────────────────────
export async function plans(ctx) {
  const [catalog, current, billing] = await Promise.all([
    ctx.api('/api/plans'),
    ctx.api('/api/me'),
    ctx.api('/api/me/payments'),
  ])

  const cards = catalog.plans.map((p) => `
    <div class="panel plan-card ${current.plan.id === p.id ? 'current' : ''}">
      <div>
        <b style="font-size:14px">${esc(p.name)}</b>
        ${current.plan.id === p.id ? '<span class="pill open" style="margin-left:8px">current</span>' : ''}
      </div>
      <div class="price">${p.price ? `$${p.price}` : 'Free'}<span>${p.price ? ` / ${esc(p.interval)}` : ''}</span></div>
      <div style="font-size:12.5px;color:var(--muted)">${p.maxBots} bot(s) · ${esc(p.messages)}</div>
      <ul>${p.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
      <div class="spacer"></div>
      <button class="small ${current.plan.id === p.id ? '' : 'primary'}"
        data-plan="${esc(p.id)}" ${current.plan.id === p.id ? 'disabled' : ''}>
        ${current.plan.id === p.id ? 'Current plan' : p.price ? `Switch to ${esc(p.name)}` : 'Downgrade'}
      </button>
    </div>`)

  const paymentRows = billing.payments.map((p) => [
    `<span class="mono">${esc(p.id)}</span>`,
    esc(p.plan),
    `$${p.amount} ${esc(p.currency)}`,
    `<span class="pill ${p.status === 'paid' ? 'open' : p.status === 'refunded' ? 'idle' : 'pairing'}">${esc(p.status)}</span>`,
    fmtDate(p.createdAt),
  ])

  return {
    html: `
      <div class="grid three">${cards.join('')}</div>

      <div class="section">
        ${sectionHead('Usage', 'Against the current plan')}
        <div class="grid three">
          ${stat('Bots', `${current.limits.bots} / ${current.limits.maxBots}`)}
          ${stat('Messages', current.plan.messages)}
          ${stat('Devices signed in', current.activeSessions)}
        </div>
      </div>

      ${billing.provider === 'none' ? `
        <div class="notice warning" style="margin-top:16px">
          No payment provider is connected to this deployment. Switching to a paid plan records an invoice with the
          status <b>pending</b> — the plan becomes active and an administrator settles it from
          <b>Admin → Plans &amp; payments</b>. Nothing is charged automatically.
        </div>` : ''}

      <div class="section">
        ${sectionHead('Invoices', 'Most recent first')}
        ${paymentRows.length ? table(['Reference', 'Plan', 'Amount', 'Status', 'Created'], paymentRows)
          : empty('No invoices yet. The Free plan needs no payment details.')}
      </div>`,
    bind(root, c) {
      root.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-plan]')
        if (!btn) return
        btn.disabled = true
        try {
          await c.api('/api/me/plan', { method: 'POST', body: JSON.stringify({ plan: btn.dataset.plan }) })
          c.toast('Plan updated')
          c.refresh()
        } catch (err) { c.toast(err.message); btn.disabled = false }
      })
    },
  }
}

// ── 9. profile ──────────────────────────────────────────────────────────────
export async function profile(ctx) {
  const me = await ctx.api('/api/me')
  return {
    html: `
      <div class="grid two">
        <div class="panel pad">
          <h2>Account</h2>
          <p class="hint">Your username is permanent; it identifies the account at sign-in.</p>
          <dl class="kv">
            <dt>Username</dt><dd>${esc(me.user.username)}</dd>
            <dt>Role</dt><dd>${esc(me.user.role)}</dd>
            <dt>Plan</dt><dd><span class="pill ${planTone(me.plan.id)}">${esc(me.plan.name)}</span></dd>
            <dt>Joined</dt><dd>${fmtDate(me.user.createdAt)}</dd>
            <dt>Last sign-in</dt><dd>${fmtDate(me.user.lastLoginAt)}</dd>
            <dt>Bots</dt><dd>${me.limits.bots} of ${me.limits.maxBots}</dd>
          </dl>
        </div>

        <div class="panel pad">
          <h2>Recovery email</h2>
          <p class="hint">Used for password resets when SMTP is configured on the server.</p>
          <form id="profileForm">
            <div class="field">
              <label for="email">Email address</label>
              <input type="email" id="email" value="${esc(me.user.email || '')}" placeholder="you@example.com" />
            </div>
            <button class="primary" type="submit" id="saveProfile" style="width:auto">Save changes</button>
          </form>
          <div class="meta">Changing the email does not change your username or password.</div>
        </div>
      </div>

      <div class="section">
        ${sectionHead('Danger zone', 'These actions affect the account, not the bots')}
        <div class="panel pad">
          <div class="actions" style="margin-top:0">
            <a class="nav-item" style="display:inline-flex" href="#/security">Account security</a>
            <a class="nav-item" style="display:inline-flex" href="#/plans">Manage plan</a>
          </div>
        </div>
      </div>`,
    bind(root, c) {
      root.querySelector('#profileForm')?.addEventListener('submit', async (e) => {
        e.preventDefault()
        const btn = root.querySelector('#saveProfile')
        btn.disabled = true
        try {
          await c.api('/api/me', { method: 'PUT', body: JSON.stringify({ email: root.querySelector('#email').value }) })
          c.toast('Profile updated')
          c.refresh()
        } catch (err) { c.toast(err.message) }
        finally { btn.disabled = false }
      })
    },
  }
}

// ── 10. account security ────────────────────────────────────────────────────
export async function security(ctx) {
  const me = await ctx.api('/api/me')
  return {
    html: `
      <div class="grid two">
        <div class="panel pad">
          <h2>Change password</h2>
          <p class="hint">Changing it signs out every other device, including this one.</p>
          <form id="passwordForm">
            <div class="field">
              <label for="current">Current password</label>
              <input type="password" id="current" autocomplete="current-password" required />
            </div>
            <div class="field">
              <label for="next">New password</label>
              <input type="password" id="next" autocomplete="new-password" required />
            </div>
            <div class="field">
              <label for="next2">Confirm new password</label>
              <input type="password" id="next2" autocomplete="new-password" required />
            </div>
            <button class="primary" type="submit" id="savePassword">Update password</button>
          </form>
        </div>

        <div class="panel pad">
          <h2>Sessions</h2>
          <p class="hint">Every browser signed in to this account.</p>
          <dl class="kv">
            <dt>Active sessions</dt><dd>${me.activeSessions}</dd>
            <dt>Last sign-in</dt><dd>${fmtDate(me.user.lastLoginAt)}</dd>
            <dt>Reset flow</dt><dd>${me.user.email ? 'email on file' : 'no recovery email set'}</dd>
          </dl>
          <div class="actions">
            <a class="nav-item" style="display:inline-flex" href="#/profile">Add a recovery email</a>
            <button class="small" id="signOutEverywhere">Sign out of this device</button>
          </div>
          <div class="meta">Password resets are single-use and expire after 30 minutes.</div>
        </div>
      </div>`,
    bind(root, c) {
      root.querySelector('#passwordForm')?.addEventListener('submit', async (e) => {
        e.preventDefault()
        const next = root.querySelector('#next').value
        if (next !== root.querySelector('#next2').value) return c.toast('The two new passwords do not match')
        const btn = root.querySelector('#savePassword')
        btn.disabled = true
        try {
          await c.api('/api/me/password', {
            method: 'POST',
            body: JSON.stringify({ current: root.querySelector('#current').value, next }),
          })
          c.toast('Password updated — signing in again is required')
          setTimeout(() => c.api('/api/auth/logout', { method: 'POST' }).finally(() => location.reload()), 800)
        } catch (err) { c.toast(err.message); btn.disabled = false }
      })

      root.querySelector('#signOutEverywhere')?.addEventListener('click', async () => {
        await c.api('/api/auth/logout', { method: 'POST' }).catch(() => {})
        location.reload()
      })
    },
  }
}
