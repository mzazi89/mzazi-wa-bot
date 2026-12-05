import { collection, document } from './store.js'
import { listEvents, recordEvent } from './eventLog.js'
import { getSettings, saveSettings, forgetSettings, defaults } from './settings.js'
import { commandList } from './commands.js'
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

const announcements = collection('announcements', [])
const payments = collection('payments', [])
const systemSettings = document('system-settings', {
  signupOpen: config.allowSignup,
  defaultPrefix: config.prefix,
  maintenance: false,
  supportEmail: 'support@mzazi.shop',
})

const planOf = (id) => PLANS.find((p) => p.id === id) || PLANS[0]

/** Everything the user-facing pages need about one bot, with defaults filled in. */
function botView(session, settings) {
  const json = session.toJSON()
  return { ...json, settings }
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
    const user = findUser(req.user.id)
    const sessions = manager.list(user.id)
    res.json({
      user,
      plan: planOf(user.plan),
      limits: { maxBots: planOf(user.plan).maxBots, bots: sessions.length },
      activeSessions: activeSessionCount(user.id),
      sessions,
      announcements: (await announcements.all()).filter((a) => a.active).slice(-3).reverse(),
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
    const list = (await payments.all()).filter((p) => p.userId === req.user.id).reverse()
    res.json({ payments: list, provider: process.env.PAYMENT_PROVIDER ? 'connected' : 'none' })
  })

  app.post('/api/me/plan', guard, async (req, res) => {
    try {
      const plan = PLANS.find((p) => p.id === req.body?.plan)
      if (!plan) return res.status(400).json({ error: 'Unknown plan.' })

      const user = await updateUser(req.user.id, { plan: plan.id })
      let payment = null
      if (plan.price > 0) {
        payment = await payments.push({
          id: `pay_${Date.now().toString(36)}`,
          userId: req.user.id,
          username: req.user.username,
          plan: plan.id,
          amount: plan.price,
          currency: 'USD',
          // No payment provider is wired up: the invoice waits for manual settlement.
          status: 'pending',
          createdAt: Date.now(),
        })
      }
      await recordEvent({ type: 'billing', message: `${req.user.username} switched to the ${plan.name} plan`, userId: req.user.id })
      res.json({ user, plan, payment, provider: process.env.PAYMENT_PROVIDER ? 'connected' : 'none' })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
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
    res.json({
      sessions,
      connected: sessions.filter((s) => s.connected).length,
      pairing: sessions.filter((s) => s.status === 'pairing').length,
      events,
      plan: planOf(findUser(req.user.id).plan),
      announcements: (await announcements.all()).filter((a) => a.active).reverse(),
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

  app.get('/api/sessions/:id/logs', guard, async (req, res) => {
    const session = manager.get(req.params.id, req.user.id)
    if (!session) return res.status(404).json({ error: 'Bot not found.' })
    const events = await listEvents({ sessionId: session.id, limit: Number(req.query.limit || 80) })
    res.json({ bot: botView(session, await getSettings(session.id)), events })
  })

  // ── announcements (visible to everyone signed in) ──────────────────────────
  app.get('/api/announcements', guard, async (req, res) => {
    res.json({ announcements: (await announcements.all()).filter((a) => a.active).reverse() })
  })

  // ── admin ─────────────────────────────────────────────────────────────────
  app.get('/api/admin/overview', admin, async (req, res) => {
    const users = listUsers()
    const sessions = manager.list()
    const allPayments = await payments.all()
    res.json({
      users: users.length,
      admins: users.filter((u) => u.role === 'admin').length,
      suspended: users.filter((u) => u.suspended).length,
      bots: sessions.length,
      connected: sessions.filter((s) => s.connected).length,
      pairing: sessions.filter((s) => s.status === 'pairing').length,
      revenuePending: allPayments.filter((p) => p.status === 'pending').reduce((n, p) => n + p.amount, 0),
      revenuePaid: allPayments.filter((p) => p.status === 'paid').reduce((n, p) => n + p.amount, 0),
      plans: PLANS.map((p) => ({ ...p, subscribers: users.filter((u) => (u.plan || 'free') === p.id).length })),
      events: await listEvents({ limit: 20 }),
    })
  })

  app.get('/api/admin/users', admin, (req, res) => res.json({ users: listUsers() }))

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
    res.json({ sessions: manager.list().map((s) => ({ ...s, owner: s.owner })) })
  })

  app.get('/api/admin/pairing-logs', admin, async (req, res) => {
    res.json({ logs: await listEvents({ type: 'pairing', limit: 200 }) })
  })

  app.get('/api/admin/payments', admin, async (req, res) => {
    res.json({ payments: (await payments.all()).reverse(), provider: process.env.PAYMENT_PROVIDER ? 'connected' : 'none' })
  })

  app.patch('/api/admin/payments/:id', admin, async (req, res) => {
    const status = req.body?.status
    if (!['pending', 'paid', 'refunded'].includes(status)) {
      return res.status(400).json({ error: 'Status must be pending, paid or refunded.' })
    }
    const payment = await payments.update((p) => p.id === req.params.id, { status, settledAt: Date.now() })
    if (!payment) return res.status(404).json({ error: 'Payment not found.' })
    await recordEvent({ type: 'billing', message: `Payment ${payment.id} marked ${status} by ${req.user.username}`, userId: req.user.id })
    res.json({ payment })
  })

  app.get('/api/admin/announcements', admin, async (req, res) => {
    res.json({ announcements: (await announcements.all()).reverse() })
  })

  app.post('/api/admin/announcements', admin, async (req, res) => {
    const { title, body, level } = req.body || {}
    if (!title || !body) return res.status(400).json({ error: 'Title and message are required.' })
    const announcement = await announcements.push({
      id: `ann_${Date.now().toString(36)}`,
      title: String(title).slice(0, 120),
      body: String(body).slice(0, 1200),
      level: ['info', 'success', 'warning'].includes(level) ? level : 'info',
      active: true,
      createdAt: Date.now(),
      author: req.user.username,
    })
    await recordEvent({ type: 'admin', message: `Announcement "${announcement.title}" published`, userId: req.user.id })
    res.status(201).json({ announcement })
  })

  app.patch('/api/admin/announcements/:id', admin, async (req, res) => {
    const patch = {}
    if (req.body.title !== undefined) patch.title = String(req.body.title).slice(0, 120)
    if (req.body.body !== undefined) patch.body = String(req.body.body).slice(0, 1200)
    if (req.body.active !== undefined) patch.active = Boolean(req.body.active)
    const announcement = await announcements.update((a) => a.id === req.params.id, patch)
    if (!announcement) return res.status(404).json({ error: 'Announcement not found.' })
    res.json({ announcement })
  })

  app.delete('/api/admin/announcements/:id', admin, async (req, res) => {
    await announcements.remove((a) => a.id === req.params.id)
    res.json({ ok: true })
  })

  app.get('/api/admin/settings', admin, async (req, res) => {
    res.json({ settings: await systemSettings.get(), plans: PLANS })
  })

  app.put('/api/admin/settings', admin, async (req, res) => {
    const body = req.body || {}
    const patch = {}
    if (body.signupOpen !== undefined) patch.signupOpen = Boolean(body.signupOpen)
    if (body.maintenance !== undefined) patch.maintenance = Boolean(body.maintenance)
    if (body.defaultPrefix !== undefined) patch.defaultPrefix = String(body.defaultPrefix).slice(0, 3)
    if (body.supportEmail !== undefined) patch.supportEmail = String(body.supportEmail).slice(0, 160)
    const settings = await systemSettings.set(patch)
    await recordEvent({ type: 'admin', level: 'warning', message: `System settings updated by ${req.user.username}`, userId: req.user.id })
    res.json({ settings })
  })

  app.get('/api/admin/logs', admin, async (req, res) => {
    const type = req.query.type
    res.json({ logs: await listEvents({ type: type && type !== 'all' ? type : undefined, limit: 200 }) })
  })

}

/** Blocks everything except health and admin while maintenance mode is on. */
export async function maintenanceGuard(req, res, next) {
  const { maintenance } = await systemSettings.get()
  if (!maintenance) return next()
  if (req.path.startsWith('/admin') || req.path === '/health' || req.path.startsWith('/auth')) return next()
  res.status(503).json({ error: 'The service is in maintenance mode. Please try again shortly.' })
}

export async function removeBotExtras(sessionId) {
  await forgetSettings(sessionId)
}
