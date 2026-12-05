import { query } from './db.js'
import { listEvents, recordEvent } from './eventLog.js'
import { getSettings, saveSettings, forgetSettings, defaults } from './settings.js'
import { commandList, runCommand, isCommand } from './commands.js'
import { config } from './config.js'
import {
  findUser, listUsers, updateUser, changePassword, activeSessionCount,
} from './auth.js'

export const PLANS = [
  {
    id: 'free',
    name: 'Free',
    price: 0,
    interval: 'month',
    maxBots: 1,
    messages: '500 messages / month',
    features: ['1 WhatsApp number', 'Pairing-code login', 'All built-in commands'],
  },
  {
    id: 'starter',
    name: 'Starter',
    price: 7,
    interval: 'month',
    maxBots: 3,
    messages: '5,000 messages / month',
    features: ['3 WhatsApp numbers', 'Live console', 'Group commands', 'Priority restarts'],
  },
  {
    id: 'pro',
    name: 'Pro',
    price: 19,
    interval: 'month',
    maxBots: 10,
    messages: '50,000 messages / month',
    features: ['10 WhatsApp numbers', 'Team access', 'Announcement broadcasts', 'Email support'],
  },
]

const planOf = (id) => PLANS.find((p) => p.id === id) || PLANS[0]

const mapAnnouncement = (r) => ({
  id: r.id, title: r.title, body: r.body, level: r.level,
  active: r.active, createdAt: Number(r.created_at), author: r.author,
})

const mapPayment = (r) => ({
  id: r.id, userId: r.user_id, username: r.username, plan: r.plan,
  amount: Number(r.amount), currency: r.currency, status: r.status,
  createdAt: Number(r.created_at), settledAt: r.settled_at ? Number(r.settled_at) : null,
})

// ── system settings (key/value rows) ────────────────────────────────────────
const SETTINGS_DEFAULTS = () => ({
  signupOpen: config.allowSignup,
  defaultPrefix: config.prefix,
  maintenance: false,
  supportEmail: 'support@mzazi.shop',
})

async function getSystemSettings() {
  const { rows } = await query('select key, value from system_settings')
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  return { ...SETTINGS_DEFAULTS(), ...stored }
}

async function setSystemSettings(patch) {
  for (const [key, value] of Object.entries(patch).filter(([, v]) => v !== undefined)) {
    await query(
      `insert into system_settings (key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = excluded.value`,
      [key, JSON.stringify(value)]
    )
  }
  return getSystemSettings()
}

export function mountRoutes(app, { manager, guard }) {
  const isAdmin = (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in to continue.' })
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Administrator access only.' })
    next()
  }
  const admin = [guard, isAdmin]

  // ── account ───────────────────────────────────────────────────────────────
  app.get('/api/me', guard, async (req, res) => {
    const user = await findUser(req.user.id)
    const sessions = manager.list(user.id)
    const { rows } = await query(
      'select * from announcements where active = true order by created_at desc limit 3'
    )
    res.json({
      user,
      plan: planOf(user.plan),
      limits: { maxBots: planOf(user.plan).maxBots, bots: sessions.length },
      activeSessions: await activeSessionCount(user.id),
      prefix: config.prefix,
      sessions,
      announcements: rows.map(mapAnnouncement),
    })
  })

  app.put('/api/me', guard, async (req, res) => {
    try {
      const user = await updateUser(req.user.id, { email: req.body?.email })
      res.json({ user })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.post('/api/me/password', guard, async (req, res) => {
    try {
      const user = await changePassword(req.user.id, req.body || {}, req.ip)
      await recordEvent({ type: 'security', level: 'warning', message: `Password changed for ${user.username}`, userId: user.id })
      res.json({ ok: true, user })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  // ── plans & billing ───────────────────────────────────────────────────────
  app.get('/api/plans', (req, res) => res.json({ plans: PLANS }))

  app.get('/api/me/payments', guard, async (req, res) => {
    const { rows } = await query(
      'select * from payments where user_id = $1 order by created_at desc',
      [req.user.id]
    )
    res.json({ payments: rows.map(mapPayment), provider: process.env.PAYMENT_PROVIDER ? 'connected' : 'none' })
  })

  app.post('/api/me/plan', guard, async (req, res) => {
    const plan = PLANS.find((p) => p.id === req.body?.plan)
    if (!plan) return res.status(400).json({ error: 'Unknown plan.' })

    const user = await updateUser(req.user.id, { plan: plan.id })
    let payment = null

    if (plan.price > 0) {
      const { rows } = await query(
        `insert into payments (id, user_id, username, plan, amount, currency, status, created_at)
         values ($1, $2, $3, $4, $5, 'USD', 'pending', $6) returning *`,
        [`pay_${Date.now().toString(36)}`, req.user.id, req.user.username, plan.id, plan.price, Date.now()]
      )
      payment = mapPayment(rows[0])
    }

    await recordEvent({ type: 'billing', message: `${req.user.username} switched to the ${plan.name} plan`, userId: req.user.id })
    res.json({ user, plan, payment, provider: process.env.PAYMENT_PROVIDER ? 'connected' : 'none' })
  })

  // ── bots ──────────────────────────────────────────────────────────────────
  app.get('/api/commands', guard, (req, res) => {
    res.json({ prefix: config.prefix, commands: commandList })
  })

  app.get('/api/overview', guard, async (req, res) => {
    const sessions = manager.list(req.user.id)
    const ids = new Set(sessions.map((s) => s.id))
    const events = (await listEvents({ userId: req.user.id, limit: 40 })).filter(
      (e) => !e.sessionId || ids.has(e.sessionId)
    )
    const { rows } = await query('select * from announcements where active = true order by created_at desc')
    res.json({
      sessions,
      connected: sessions.filter((s) => s.connected).length,
      pairing: sessions.filter((s) => s.status === 'pairing').length,
      events,
      plan: planOf((await findUser(req.user.id)).plan),
      announcements: rows.map(mapAnnouncement),
    })
  })

  app.get('/api/sessions/:id/settings', guard, async (req, res) => {
    const session = manager.get(req.params.id, req.user.id)
    if (!session) return res.status(404).json({ error: 'Bot not found.' })
    res.json({ settings: await getSettings(session.id), defaults: defaults() })
  })

  app.put('/api/sessions/:id/settings', guard, async (req, res) => {
    const session = manager.get(req.params.id, req.user.id)
    if (!session) return res.status(404).json({ error: 'Bot not found.' })
    const settings = await saveSettings(session.id, req.body || {})
    // A fresh socket is the simplest way to apply a new prefix or group rule.
    await session.restart().catch(() => {})
    await recordEvent({ type: 'settings', message: `Settings updated for ${session.name}`, sessionId: session.id, userId: req.user.id })
    res.json({ settings })
  })

  /**
   * Runs a command through the real dispatcher and returns the reply text,
   * without sending anything to WhatsApp. Separates "command is broken" from
   * "WhatsApp did not deliver the message".
   */
  app.post('/api/sessions/:id/test', guard, async (req, res) => {
    const session = manager.get(req.params.id, req.user.id)
    if (!session) return res.status(404).json({ error: 'Bot not found.' })

    const settings = await getSettings(session.id)
    const raw = String(req.body?.command || 'ping').trim()
    const name = raw.replace(/^[^a-z0-9]+/i, '').split(/\s+/)[0].toLowerCase()
    if (!isCommand(name)) return res.status(400).json({ error: `Unknown command "${name}".` })

    const parts = raw.replace(/^[^a-z0-9]+/i, '').split(/\s+/)
    const text = parts.slice(1).join(' ')
    const replies = []
    const started = Date.now()

    const ok = await runCommand({
      command: name,
      sock: session.sock || {
        groupMetadata: async () => ({ subject: 'Test group', desc: '', creation: 0, participants: [] }),
      },
      msg: { key: { remoteJid: `${req.user.id}@test`, fromMe: false }, pushName: req.user.username },
      jid: `${req.user.id}@test`,
      sender: `${req.user.id}@test`,
      isGroup: false,
      args: parts.slice(1),
      text,
      reply: async (body) => { replies.push(body) },
      startedAt: started,
      humanUptime: (sec) => `${Math.round(sec)}s`,
      settings,
    }).catch((err) => {
      replies.push(`error: ${err?.message || err}`)
      return false
    })

    res.json({
      ok: Boolean(ok),
      command: name,
      reply: replies.join('\n---\n') || '(no reply produced)',
      ms: Date.now() - started,
      prefix: settings.prefix,
    })
  })

  app.get('/api/sessions/:id/logs', guard, async (req, res) => {
    const session = manager.get(req.params.id, req.user.id)
    if (!session) return res.status(404).json({ error: 'Bot not found.' })
    const events = await listEvents({ sessionId: session.id, limit: Number(req.query.limit || 80) })
    res.json({
      bot: { ...session.toJSON(), settings: await getSettings(session.id) },
      events,
    })
  })

  app.get('/api/announcements', guard, async (req, res) => {
    const { rows } = await query('select * from announcements where active = true order by created_at desc')
    res.json({ announcements: rows.map(mapAnnouncement) })
  })

  // ── admin ─────────────────────────────────────────────────────────────────
  app.get('/api/admin/overview', admin, async (req, res) => {
    const users = await listUsers()
    const sessions = manager.list()
    const { rows: payRows } = await query('select * from payments')
    const invoices = payRows.map(mapPayment)

    res.json({
      users: users.length,
      admins: users.filter((u) => u.role === 'admin').length,
      suspended: users.filter((u) => u.suspended).length,
      bots: sessions.length,
      connected: sessions.filter((s) => s.connected).length,
      pairing: sessions.filter((s) => s.status === 'pairing').length,
      revenuePending: invoices.filter((p) => p.status === 'pending').reduce((n, p) => n + p.amount, 0),
      revenuePaid: invoices.filter((p) => p.status === 'paid').reduce((n, p) => n + p.amount, 0),
      plans: PLANS.map((p) => ({ ...p, subscribers: users.filter((u) => (u.plan || 'free') === p.id).length })),
      events: await listEvents({ limit: 20 }),
    })
  })

  app.get('/api/admin/users', admin, async (req, res) => {
    res.json({ users: await listUsers() })
  })

  app.patch('/api/admin/users/:id', admin, async (req, res) => {
    try {
      if (req.params.id === req.user.id && (req.body.role || req.body.suspended)) {
        return res.status(400).json({ error: 'You cannot change your own role or suspend yourself.' })
      }
      const user = await updateUser(req.params.id, req.body || {})
      await recordEvent({ type: 'admin', level: 'warning', message: `Account ${user.username} updated by ${req.user.username}`, userId: req.user.id })
      res.json({ user })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.get('/api/admin/sessions', admin, (req, res) => {
    res.json({ sessions: manager.list() })
  })

  app.get('/api/admin/pairing-logs', admin, async (req, res) => {
    res.json({ logs: await listEvents({ type: 'pairing', limit: 200 }) })
  })

  app.get('/api/admin/payments', admin, async (req, res) => {
    const { rows } = await query('select * from payments order by created_at desc')
    res.json({ payments: rows.map(mapPayment), provider: process.env.PAYMENT_PROVIDER ? 'connected' : 'none' })
  })

  app.patch('/api/admin/payments/:id', admin, async (req, res) => {
    const status = req.body?.status
    if (!['pending', 'paid', 'refunded'].includes(status)) {
      return res.status(400).json({ error: 'Status must be pending, paid or refunded.' })
    }
    const { rows } = await query(
      'update payments set status = $1, settled_at = $2 where id = $3 returning *',
      [status, Date.now(), req.params.id]
    )
    if (!rows.length) return res.status(404).json({ error: 'Payment not found.' })
    const payment = mapPayment(rows[0])
    await recordEvent({ type: 'billing', message: `Payment ${payment.id} marked ${status} by ${req.user.username}`, userId: req.user.id })
    res.json({ payment })
  })

  app.get('/api/admin/announcements', admin, async (req, res) => {
    const { rows } = await query('select * from announcements order by created_at desc')
    res.json({ announcements: rows.map(mapAnnouncement) })
  })

  app.post('/api/admin/announcements', admin, async (req, res) => {
    const { title, body, level } = req.body || {}
    if (!title || !body) return res.status(400).json({ error: 'Title and message are required.' })

    const { rows } = await query(
      `insert into announcements (id, title, body, level, active, created_at, author)
       values ($1, $2, $3, $4, true, $5, $6) returning *`,
      [
        `ann_${Date.now().toString(36)}`,
        String(title).slice(0, 120),
        String(body).slice(0, 1200),
        ['info', 'success', 'warning'].includes(level) ? level : 'info',
        Date.now(),
        req.user.username,
      ]
    )
    const announcement = mapAnnouncement(rows[0])
    await recordEvent({ type: 'admin', message: `Announcement "${announcement.title}" published`, userId: req.user.id })
    res.status(201).json({ announcement })
  })

  app.patch('/api/admin/announcements/:id', admin, async (req, res) => {
    const { rows } = await query(
      `update announcements set
         title  = coalesce($1, title),
         body   = coalesce($2, body),
         active = coalesce($3, active)
       where id = $4 returning *`,
      [
        req.body?.title !== undefined ? String(req.body.title).slice(0, 120) : null,
        req.body?.body !== undefined ? String(req.body.body).slice(0, 1200) : null,
        req.body?.active !== undefined ? Boolean(req.body.active) : null,
        req.params.id,
      ]
    )
    if (!rows.length) return res.status(404).json({ error: 'Announcement not found.' })
    res.json({ announcement: mapAnnouncement(rows[0]) })
  })

  app.delete('/api/admin/announcements/:id', admin, async (req, res) => {
    await query('delete from announcements where id = $1', [req.params.id])
    res.json({ ok: true })
  })

  app.get('/api/admin/settings', admin, async (req, res) => {
    res.json({ settings: await getSystemSettings(), plans: PLANS })
  })

  app.put('/api/admin/settings', admin, async (req, res) => {
    const body = req.body || {}
    const patch = {}
    if (body.signupOpen !== undefined) patch.signupOpen = Boolean(body.signupOpen)
    if (body.maintenance !== undefined) patch.maintenance = Boolean(body.maintenance)
    if (body.defaultPrefix !== undefined) patch.defaultPrefix = String(body.defaultPrefix).slice(0, 3)
    if (body.supportEmail !== undefined) patch.supportEmail = String(body.supportEmail).slice(0, 160)

    const settings = await setSystemSettings(patch)
    await recordEvent({ type: 'admin', level: 'warning', message: `System settings updated by ${req.user.username}`, userId: req.user.id })
    res.json({ settings })
  })

  app.get('/api/admin/logs', admin, async (req, res) => {
    const type = req.query.type
    res.json({ logs: await listEvents({ type: type && type !== 'all' ? type : undefined, limit: 200 }) })
  })
}

/** Blocks everything except health, auth and admin while maintenance mode is on. */
export async function maintenanceGuard(req, res, next) {
  const { maintenance } = await getSystemSettings()
  if (!maintenance) return next()
  if (req.path.startsWith('/admin') || req.path === '/health' || req.path.startsWith('/auth') || req.path === '/plans') return next()
  res.status(503).json({ error: 'The service is in maintenance mode. Please try again shortly.' })
}

export async function removeBotExtras(sessionId) {
  await forgetSettings(sessionId)
}
