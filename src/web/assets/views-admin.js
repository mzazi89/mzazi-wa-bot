import {
  esc, fmtDate, relTime, statusPill, stat, table, empty, sectionHead,
} from './ui.js'

const levelPill = (level) => `<span class="pill ${level === 'warning' ? 'error' : level === 'success' ? 'open' : 'idle'}">${esc(level)}</span>`

// ── 1. admin overview ───────────────────────────────────────────────────────
export async function overview(ctx) {
  const data = await ctx.api('/api/admin/overview')

  const planRows = data.plans.map((p) => [
    `<b>${esc(p.name)}</b>`,
    p.price ? `$${p.price}/mo` : 'Free',
    String(p.subscribers),
    `${p.maxBots} bots`,
  ])

  return {
    html: `
      <div class="grid four">
        ${stat('Accounts', data.users, `${data.admins} admin · ${data.suspended} suspended`)}
        ${stat('Bot sessions', data.bots, `${data.connected} connected`)}
        ${stat('Awaiting code', data.pairing, data.pairing ? 'action needed' : 'none pending')}
        ${stat('Pending revenue', `$${data.revenuePending}`, `$${data.revenuePaid} settled`)}
      </div>

      <div class="section">
        ${sectionHead('Plan distribution', 'Accounts per plan')}
        ${table(['Plan', 'Price', 'Accounts', 'Limit'], planRows)}
      </div>

      <div class="section">
        ${sectionHead('Latest system events', 'Newest first',
          `<a class="nav-item" style="display:inline-flex" href="#/admin/logs">All logs</a>`)}
        ${data.events.length ? `<div class="panel pad"><div class="list">
          ${data.events.map((e) => `
            <div class="list-item">
              <div class="time">${relTime(e.at)}</div>
              <div style="flex:1">
                <b style="font-size:12.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)">${esc(e.type)}</b>
                <div style="font-size:13px">${esc(e.message)}</div>
              </div>
              ${levelPill(e.level)}
            </div>`).join('')}
        </div></div>` : empty('No system events yet.')}
      </div>`,
  }
}

// ── 2. users management ─────────────────────────────────────────────────────
export async function users(ctx) {
  const { users: list } = await ctx.api('/api/admin/users')

  const rows = list.map((u) => [
    `<b>${esc(u.username)}</b>${u.id === ctx.user.id ? ' <span class="pill idle">you</span>' : ''}`,
    esc(u.email || '—'),
    `<span class="pill ${u.role === 'admin' ? 'open' : 'idle'}">${esc(u.role)}</span>`,
    `<span class="pill ${u.plan === 'pro' ? 'pairing' : u.plan === 'starter' ? 'open' : 'idle'}">${esc(u.plan || 'free')}</span>`,
    u.suspended ? '<span class="pill error">suspended</span>' : '<span class="pill open">active</span>',
    fmtDate(u.createdAt),
    `<span style="display:flex;gap:6px;flex-wrap:wrap">
       <button class="small" data-role="${esc(u.id)}" data-next="${u.role === 'admin' ? 'user' : 'admin'}"
         ${u.id === ctx.user.id ? 'disabled' : ''}>${u.role === 'admin' ? 'Make user' : 'Make admin'}</button>
       <button class="small danger" data-suspend="${esc(u.id)}" data-next="${u.suspended ? 'false' : 'true'}"
         ${u.id === ctx.user.id ? 'disabled' : ''}>${u.suspended ? 'Reinstate' : 'Suspend'}</button>
     </span>`,
  ])

  return {
    html: `
      <div class="grid three">
        ${stat('Accounts', list.length)}
        ${stat('Admins', list.filter((u) => u.role === 'admin').length)}
        ${stat('Suspended', list.filter((u) => u.suspended).length)}
      </div>
      <div class="notice info" style="margin:14px 0">
        Suspending an account blocks sign-in immediately; its bots keep running until you remove them under
        <a href="#/admin/sessions" style="color:inherit;text-decoration:underline">Bot sessions</a>.
      </div>
      ${sectionHead('All accounts', 'Oldest first')}
      ${table(['Username', 'Email', 'Role', 'Plan', 'Status', 'Joined', 'Actions'], rows)}`,
    bind(root, c) {
      root.addEventListener('click', async (e) => {
        const role = e.target.closest('[data-role]')
        const suspend = e.target.closest('[data-suspend]')
        const target = role || suspend
        if (!target) return
        target.disabled = true
        try {
          const body = role
            ? { role: role.dataset.next }
            : { suspended: suspend.dataset.next === 'true' }
          await c.api(`/api/admin/users/${role ? role.dataset.role : suspend.dataset.suspend}`, {
            method: 'PATCH', body: JSON.stringify(body),
          })
          c.toast('Account updated')
          c.refresh()
        } catch (err) { c.toast(err.message); target.disabled = false }
      })
    },
  }
}

// ── 3. bot sessions management ──────────────────────────────────────────────
export async function sessions(ctx) {
  const [{ sessions: bots }, { users: accounts }] = await Promise.all([
    ctx.api('/api/admin/sessions'),
    ctx.api('/api/admin/users'),
  ])
  const ownerName = (id) => accounts.find((u) => u.id === id)?.username || 'unknown'

  const rows = bots.map((b) => [
    `<b>${esc(b.name)}</b>`,
    `<span class="mono">+${esc(b.phoneNumber)}</span>`,
    esc(ownerName(b.owner)),
    statusPill(b.status),
    b.connectedAt ? relTime(b.connectedAt) : '—',
    b.createdAt ? fmtDate(b.createdAt) : '—',
  ])

  return {
    html: `
      <div class="grid four">
        ${stat('Bots', bots.length)}
        ${stat('Connected', bots.filter((b) => b.connected).length)}
        ${stat('Awaiting code', bots.filter((b) => b.status === 'pairing').length)}
        ${stat('Errors', bots.filter((b) => b.status === 'error' || b.status === 'logged_out').length)}
      </div>
      ${sectionHead('Every bot session on the platform', 'Across all accounts')}
      ${rows.length ? table(['Label', 'Number', 'Owner', 'Status', 'Connected', 'Created'], rows)
        : empty('No bot sessions have been created yet.')}`,
  }
}

// ── 4. pairing logs ─────────────────────────────────────────────────────────
export async function pairingLogs(ctx) {
  const [{ logs }, { sessions: bots }] = await Promise.all([
    ctx.api('/api/admin/pairing-logs'),
    ctx.api('/api/admin/sessions'),
  ])
  const nameOf = (id) => bots.find((b) => b.id === id)?.name || id || '—'

  const rows = logs.map((l) => [
    `<span class="time mono">${new Date(l.at).toLocaleString()}</span>`,
    esc(nameOf(l.sessionId)),
    esc(l.message),
    levelPill(l.level),
  ])

  return {
    html: `
      ${sectionHead('Pairing activity', 'Every code requested and every device linked')}
      ${rows.length ? table(['When', 'Bot', 'Event', 'Level'], rows)
        : empty('No pairing activity recorded yet. Codes appear here as soon as someone requests one.')}`,
  }
}

// ── 5. plans & payments ─────────────────────────────────────────────────────
export async function payments(ctx) {
  const [{ payments: invoices, provider }, overviewData] = await Promise.all([
    ctx.api('/api/admin/payments'),
    ctx.api('/api/admin/overview'),
  ])

  const rows = invoices.map((p) => [
    `<span class="mono">${esc(p.id)}</span>`,
    esc(p.username || p.userId),
    esc(p.plan),
    `$${p.amount} ${esc(p.currency)}`,
    `<span class="pill ${p.status === 'paid' ? 'open' : p.status === 'refunded' ? 'idle' : 'pairing'}">${esc(p.status)}</span>`,
    fmtDate(p.createdAt),
    p.status === 'pending'
      ? `<span style="display:flex;gap:6px">
           <button class="small" data-pay="${esc(p.id)}" data-status="paid">Mark paid</button>
           <button class="small danger" data-pay="${esc(p.id)}" data-status="refunded">Refund</button>
         </span>`
      : '—',
  ])

  const planRows = overviewData.plans.map((p) => [
    `<b>${esc(p.name)}</b>`,
    p.price ? `$${p.price}/mo` : 'Free',
    `${p.maxBots} bot(s)`,
    esc(p.messages),
    String(p.subscribers),
  ])

  return {
    html: `
      <div class="grid three">
        ${stat('Pending', `$${overviewData.revenuePending}`, 'awaiting settlement')}
        ${stat('Settled', `$${overviewData.revenuePaid}`, 'marked paid')}
        ${stat('Provider', provider === 'none' ? 'Not connected' : 'Connected', provider === 'none' ? 'invoices are manual' : '')}
      </div>

      ${provider === 'none' ? `
        <div class="notice warning" style="margin:16px 0">
          No payment provider is configured. Plan switches create a <b>pending</b> invoice; settling it here only
          records the decision — no card is ever charged.
        </div>` : ''}

      <div class="section">
        ${sectionHead('Plan catalogue', 'Prices shown to users')}
        ${table(['Plan', 'Price', 'Bots', 'Messages', 'Accounts'], planRows)}
      </div>

      <div class="section">
        ${sectionHead('Invoices', 'Newest first')}
        ${rows.length ? table(['Reference', 'Account', 'Plan', 'Amount', 'Status', 'Created', 'Actions'], rows)
          : empty('No invoices yet.')}
      </div>`,
    bind(root, c) {
      root.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-pay]')
        if (!btn) return
        btn.disabled = true
        try {
          await c.api(`/api/admin/payments/${btn.dataset.pay}`, {
            method: 'PATCH', body: JSON.stringify({ status: btn.dataset.status }),
          })
          c.toast('Invoice updated')
          c.refresh()
        } catch (err) { c.toast(err.message); btn.disabled = false }
      })
    },
  }
}

// ── 6. announcements ────────────────────────────────────────────────────────
export async function announcements(ctx) {
  const { announcements: list } = await ctx.api('/api/admin/announcements')

  const rows = list.map((a) => [
    `<b>${esc(a.title)}</b><div style="color:var(--muted);font-size:12.5px">${esc(a.body)}</div>`,
    `<span class="pill ${a.level === 'warning' ? 'pairing' : a.level === 'success' ? 'open' : 'idle'}">${esc(a.level)}</span>`,
    a.active ? '<span class="pill open">live</span>' : '<span class="pill idle">hidden</span>',
    esc(a.author || '—'),
    fmtDate(a.createdAt),
    `<span style="display:flex;gap:6px">
       <button class="small" data-toggle="${esc(a.id)}" data-next="${a.active ? 'false' : 'true'}">${a.active ? 'Hide' : 'Publish'}</button>
       <button class="small danger" data-del="${esc(a.id)}">Delete</button>
     </span>`,
  ])

  return {
    html: `
      <form class="panel pad" id="annForm">
        <h2>New announcement</h2>
        <p class="hint">Shown on every user's dashboard while it is live.</p>
        <div class="field">
          <label for="annTitle">Title</label>
          <input type="text" id="annTitle" maxlength="120" placeholder="Scheduled maintenance on Sunday" required />
        </div>
        <div class="field">
          <label for="annBody">Message</label>
          <input type="text" id="annBody" maxlength="1200" placeholder="Between 02:00 and 03:00 UTC bots will reconnect." required />
        </div>
        <div class="field" style="max-width:220px">
          <label for="annLevel">Tone</label>
          <select id="annLevel" style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--panel-2);color:var(--text)">
            <option value="info">Info</option>
            <option value="success">Success</option>
            <option value="warning">Warning</option>
          </select>
        </div>
        <button class="primary" type="submit" id="annBtn" style="width:auto">Publish</button>
      </form>

      <div class="section">
        ${sectionHead('Published announcements', `${list.length} total`)}
        ${rows.length ? table(['Message', 'Tone', 'Visibility', 'Author', 'Created', 'Actions'], rows)
          : empty('No announcements yet.')}
      </div>`,
    bind(root, c) {
      root.querySelector('#annForm')?.addEventListener('submit', async (e) => {
        e.preventDefault()
        const btn = root.querySelector('#annBtn')
        btn.disabled = true
        try {
          await c.api('/api/admin/announcements', {
            method: 'POST',
            body: JSON.stringify({
              title: root.querySelector('#annTitle').value,
              body: root.querySelector('#annBody').value,
              level: root.querySelector('#annLevel').value,
            }),
          })
          c.toast('Announcement published')
          c.refresh()
        } catch (err) { c.toast(err.message); btn.disabled = false }
      })

      root.addEventListener('click', async (e) => {
        const toggle = e.target.closest('[data-toggle]')
        const del = e.target.closest('[data-del]')
        try {
          if (toggle) {
            await c.api(`/api/admin/announcements/${toggle.dataset.toggle}`, {
              method: 'PATCH', body: JSON.stringify({ active: toggle.dataset.next === 'true' }),
            })
            c.toast('Visibility updated')
            c.refresh()
          }
          if (del) {
            if (!confirm('Delete this announcement?')) return
            await c.api(`/api/admin/announcements/${del.dataset.del}`, { method: 'DELETE' })
            c.toast('Announcement deleted')
            c.refresh()
          }
        } catch (err) { c.toast(err.message) }
      })
    },
  }
}

// ── 7. system settings ──────────────────────────────────────────────────────
export async function settings(ctx) {
  const [data, health] = await Promise.all([ctx.api('/api/admin/settings'), ctx.api('/api/health')])
  const s = data.settings

  return {
    html: `
      <form class="panel pad" id="sysForm">
        <h2>Platform settings</h2>
        <p class="hint">Applies to every account on this deployment.</p>

        <div class="list" style="margin:14px 0">
          <label class="switch list-item" style="cursor:pointer">
            <input type="checkbox" id="signupOpen" ${s.signupOpen ? 'checked' : ''} />
            <span><b>Open registration</b><br /><span style="color:var(--muted);font-size:12.5px">Off means only existing accounts can sign in.</span></span>
          </label>
          <label class="switch list-item" style="cursor:pointer">
            <input type="checkbox" id="maintenance" ${s.maintenance ? 'checked' : ''} />
            <span><b>Maintenance mode</b><br /><span style="color:var(--muted);font-size:12.5px">Bots keep running; the API answers 503 for users and admins keep access.</span></span>
          </label>
        </div>

        <div class="grid two">
          <div class="field">
            <label for="defaultPrefix">Default command prefix</label>
            <input type="text" id="defaultPrefix" maxlength="3" value="${esc(s.defaultPrefix)}" />
          </div>
          <div class="field">
            <label for="supportEmail">Support email</label>
            <input type="email" id="supportEmail" value="${esc(s.supportEmail)}" />
          </div>
        </div>

        <button class="primary" type="submit" id="sysBtn" style="width:auto">Save settings</button>
      </form>

      <div class="section">
        ${sectionHead('Runtime', 'Read-only facts about this process')}
        <div class="panel pad">
          <dl class="kv">
            <dt>Process uptime</dt><dd>${Math.floor(health.uptime / 60)} minutes</dd>
            <dt>Bots on this instance</dt><dd>${health.connected} connected of ${health.sessions}</dd>
            <dt>Plans configured</dt><dd>${data.plans.map((p) => p.name).join(', ')}</dd>
            <dt>Payment provider</dt><dd>${data.plans.length ? 'see Plans & payments' : '—'}</dd>
          </dl>
        </div>
      </div>`,
    bind(root, c) {
      root.querySelector('#sysForm')?.addEventListener('submit', async (e) => {
        e.preventDefault()
        const btn = root.querySelector('#sysBtn')
        btn.disabled = true
        try {
          await c.api('/api/admin/settings', {
            method: 'PUT',
            body: JSON.stringify({
              signupOpen: root.querySelector('#signupOpen').checked,
              maintenance: root.querySelector('#maintenance').checked,
              defaultPrefix: root.querySelector('#defaultPrefix').value,
              supportEmail: root.querySelector('#supportEmail').value,
            }),
          })
          c.toast('Settings saved')
          c.refresh()
        } catch (err) { c.toast(err.message) }
        finally { btn.disabled = false }
      })
    },
  }
}

// ── 8. system logs ──────────────────────────────────────────────────────────
export async function logs(ctx) {
  const types = ['all', 'upsert', 'message', 'connection', 'pairing', 'bot', 'settings', 'billing', 'security', 'admin']
  const filter = new URLSearchParams((location.hash.split('?')[1] || '')).get('type') || 'all'
  const { logs: entries } = await ctx.api(`/api/admin/logs?type=${encodeURIComponent(filter)}`)

  const rows = entries.map((e) => [
    `<span class="mono">${new Date(e.at).toLocaleString()}</span>`,
    `<span class="pill idle">${esc(e.type)}</span>`,
    levelPill(e.level),
    esc(e.message),
    esc(e.sessionId || '—'),
  ])

  return {
    html: `
      <div class="tabs">
        ${types.map((t) => `<button class="tab ${t === filter ? 'active' : ''}" data-filter="${t}">${t === 'all' ? 'All' : t}</button>`).join('')}
      </div>
      ${rows.length ? table(['When', 'Type', 'Level', 'Message', 'Bot'], rows)
        : empty('No log entries for this filter yet.')}
      <div class="pager">${entries.length} entries · newest first</div>`,
    bind(root, c) {
      root.addEventListener('click', (e) => {
        const tab = e.target.closest('[data-filter]')
        if (tab) c.go(`/admin/logs?type=${tab.dataset.filter}`)
      })
    },
  }
}
