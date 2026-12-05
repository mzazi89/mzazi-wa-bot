import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { log } from './logger.js'
import { SessionManager } from './manager.js'
import { recentInbound } from './inboundLog.js'
import {
  loadAuth, signup, login, logout, userFromToken, requestReset,
  resetPassword, pendingReset, userCount, findUser, authInternals,
} from './auth.js'
import { initDb, closeDb } from './db.js'
import { mountRoutes, maintenanceGuard, removeBotExtras, PLANS } from './routes.js'
import { recordEvent } from './eventLog.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const COOKIE = 'mzazi_session'

const cookies = (req) =>
  Object.fromEntries(
    String(req.headers.cookie || '')
      .split(';')
      .filter(Boolean)
      .map((c) => {
        const i = c.indexOf('=')
        return [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1))]
      })
  )

const originOf = (req) =>
  process.env.PUBLIC_URL || `${req.protocol}://${req.get('host') || 'localhost'}`

export async function createApp() {
  await initDb()
  const manager = new SessionManager({ dataDir: config.dataDir })
  await manager.load()
  await loadAuth()

  const app = express()
  app.set('trust proxy', 1)
  app.use(express.json({ limit: '32kb' }))
  app.use('/assets', express.static(path.join(here, 'web', 'assets'), { maxAge: '1h' }))
  app.use('/api', maintenanceGuard)

  const userOf = async (req) => userFromToken(cookies(req)[COOKIE] || req.get('x-session-token'))

  const guard = async (req, res, next) => {
    const user = await userOf(req)
    if (!user) return res.status(401).json({ error: 'Sign in to continue.' })
    req.user = user
    next()
  }

  const setCookie = (req, res, token) =>
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      maxAge: 30 * 24 * 60 * 60 * 1000,
    })

  // ── public ────────────────────────────────────────────────────────────────
  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      uptime: Math.round(process.uptime()),
      sessions: manager.sessions.size,
      connected: manager.list().filter((s) => s.connected).length,
    })
  })

  app.get('/api/auth/me', async (req, res) => {
    const user = await userOf(req)
    const accounts = await userCount()
    res.json({ user, allowSignup: config.allowSignup || accounts === 0 })
  })

  // ── auth ──────────────────────────────────────────────────────────────────
  app.post('/api/auth/signup', async (req, res) => {
    try {
      if (!config.allowSignup && (await userCount()) > 0) {
        return res.status(403).json({ error: 'Registration is closed on this server.' })
      }
      const user = await signup(req.body || {}, req.ip)
      const { token } = await login({ username: user.username, password: req.body.password }, req.ip)
      setCookie(req, res, token)
      res.status(201).json({ user })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.post('/api/auth/login', async (req, res) => {
    try {
      const { token, user } = await login(req.body || {}, req.ip)
      setCookie(req, res, token)
      res.json({ user })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.post('/api/auth/logout', async (req, res) => {
    await logout(cookies(req)[COOKIE])
    res.clearCookie(COOKIE)
    res.json({ ok: true })
  })

  app.post('/api/auth/forgot', async (req, res) => {
    try {
      await requestReset(req.body || {}, originOf(req), req.ip)
      // Identical answer for every input, and independent of whether the account
      // exists, so this endpoint cannot be used to enumerate usernames.
      res.json({ ok: true, delivery: process.env.SMTP_HOST ? 'email' : 'manual' })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.post('/api/auth/reset', async (req, res) => {
    try {
      const user = await resetPassword(req.body || {}, req.ip)
      res.json({ ok: true, user })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  /**
   * When SMTP is not configured the reset link cannot be emailed. The owner can
   * read it here by presenting ADMIN_TOKEN. Disabled unless that env is set.
   */
  app.get('/api/admin/reset-link', (req, res) => {
    if (!config.adminToken) return res.status(404).json({ error: 'Not found.' })
    if (req.get('x-admin-token') !== config.adminToken) return res.status(401).json({ error: 'Not authorised.' })
    const link = pendingReset(req.query.username)
    if (!link) return res.status(404).json({ error: 'No pending reset for that username.' })
    res.json({ link })
  })

  // ── sessions (scoped to the signed-in account) ────────────────────────────
  app.get('/api/sessions', guard, (req, res) => {
    res.json({ sessions: manager.list(req.user.id), prefix: config.prefix, botName: config.botName })
  })

  app.post('/api/sessions', guard, async (req, res) => {
    try {
      const { name, phoneNumber, mode } = req.body || {}
      const plan = PLANS.find((p) => p.id === (findUser(req.user.id)?.plan || 'free')) || PLANS[0]
      if (manager.list(req.user.id).length >= plan.maxBots) {
        return res.status(403).json({
          error: `The ${plan.name} plan allows ${plan.maxBots} bot(s). Upgrade to add another number.`,
        })
      }
      const session = await manager.create({ name, phoneNumber, owner: req.user.id, mode })
      await recordEvent({ type: 'bot', message: `Bot "${session.name}" created for +${session.phoneNumber}`, sessionId: session.id, userId: req.user.id })
      res.status(201).json({ session: session.toJSON() })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.get('/api/sessions/:id', guard, (req, res) => {
    const session = manager.get(req.params.id, req.user.id)
    if (!session) return res.status(404).json({ error: 'Session not found.' })
    res.json({ session: session.toJSON() })
  })

  app.post('/api/sessions/:id/restart', guard, async (req, res) => {
    try {
      const session = await manager.restart(req.params.id, req.user.id)
      res.json({ session: session.toJSON() })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.delete('/api/sessions/:id', guard, async (req, res) => {
    try {
      await manager.remove(req.params.id, req.user.id)
      await removeBotExtras(req.params.id)
      await recordEvent({ type: 'bot', message: `Bot ${req.params.id} unlinked`, userId: req.user.id })
      res.json({ ok: true })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.get('/api/diagnostics', guard, (req, res) => {
    const mine = new Set(manager.list(req.user.id).map((s) => s.id))
    res.json({
      sessions: manager.list(req.user.id),
      inbound: recentInbound().filter((e) => mine.has(e.session)),
      prefix: config.prefix,
      limits: authInternals,
    })
  })

  /**
   * Owner escape hatch: recent inbound decisions without a dashboard login.
   * Needs ADMIN_TOKEN, and shows only the last 30 events.
   */
  app.get('/api/admin/inbound', async (req, res) => {
    if (!config.adminToken) return res.status(404).json({ error: 'Not found.' })
    if (req.get('x-admin-token') !== config.adminToken) return res.status(401).json({ error: 'Not authorised.' })
    const { listEvents } = await import('./eventLog.js')
    const { recentInbound } = await import('./inboundLog.js')
    res.json({ inbound: recentInbound(), events: await listEvents({ type: 'message', limit: 30 }) })
  })

  /**
   * Owner diagnostic: sends a message through the live socket to the bot's own
   * number. A failure here means the device was unlinked, not that a command is
   * broken — which is otherwise invisible from outside.
   */
  app.post('/api/admin/selftest', async (req, res) => {
    if (!config.adminToken) return res.status(404).json({ error: 'Not found.' })
    if (req.get('x-admin-token') !== config.adminToken) return res.status(401).json({ error: 'Not authorised.' })

    const bot = manager.list()[0]
    if (!bot) return res.status(400).json({ error: 'No bot is paired on this service.' })
    const session = manager.get(bot.id)

    try {
      const to = `${bot.phoneNumber}@s.whatsapp.net`
      const text = typeof req.body?.text === 'string' && req.body.text ? req.body.text.slice(0, 120) : '.ping'
      const sent = await session.sock.sendMessage(to, { text })
      res.json({ ok: true, to, messageId: sent?.key?.id || null, status: session.status })
    } catch (err) {
      res.status(502).json({ ok: false, status: session.status, error: err?.message || String(err) })
    }
  })

  /**
   * Owner diagnostic: one bot sends a command to another bot's number, which is
   * an ordinary cross-account message — exactly what a phone does. Proves the
   * receive path end to end without touching either device.
   */
  app.post('/api/admin/cross-test', async (req, res) => {
    if (!config.adminToken) return res.status(404).json({ error: 'Not found.' })
    if (req.get('x-admin-token') !== config.adminToken) return res.status(401).json({ error: 'Not authorised.' })

    const bots = manager.list()
    if (bots.length < 2) return res.status(400).json({ error: 'Two paired bots are needed for this test.' })

    const text = typeof req.body?.text === 'string' && req.body.text ? req.body.text.slice(0, 60) : '.ping'
    const sender = req.body?.from ? manager.get(String(req.body.from)) : manager.get(bots[0].id)
    const target = req.body?.to ? manager.get(String(req.body.to)) : manager.get(bots[1].id)
    if (!sender || !target) return res.status(400).json({ error: 'Unknown bot id.' })

    try {
      const sent = await sender.sock.sendMessage(`${target.phoneNumber}@s.whatsapp.net`, { text })
      res.json({ ok: true, from: sender.phoneNumber, to: target.phoneNumber, text, messageId: sent?.key?.id || null })
    } catch (err) {
      res.status(502).json({ ok: false, error: err?.message || String(err) })
    }
  })

  /** Owner diagnostic: the last lines this process printed. */
  app.get('/api/admin/debug-logs', async (req, res) => {
    if (!config.adminToken) return res.status(404).json({ error: 'Not found.' })
    if (req.get('x-admin-token') !== config.adminToken) return res.status(401).json({ error: 'Not authorised.' })
    const { recentLogs } = await import('./logger.js')
    const bot = manager.list()[0]
    res.json({
      // Full session view: status, connectedAt and how long the socket has been
      // silent. A missing field here earlier made a silence check meaningless.
      bot: bot || null,
      logs: recentLogs(Number(req.query.limit || 150)),
    })
  })

  /** Owner diagnostic: ask WhatsApp for anything it has not pushed yet. */
  app.post('/api/admin/flush', async (req, res) => {
    if (!config.adminToken) return res.status(404).json({ error: 'Not found.' })
    if (req.get('x-admin-token') !== config.adminToken) return res.status(401).json({ error: 'Not authorised.' })
    const bot = manager.list()[0]
    if (!bot) return res.status(400).json({ error: 'No bot is paired.' })
    res.json(await manager.get(bot.id).flushHistory())
  })

  // ── feature pages (account, bots, plans, admin, announcements) ────────────
  mountRoutes(app, { manager, guard })

  // ── page ──────────────────────────────────────────────────────────────────
  app.get('/', (req, res) => res.sendFile(path.join(here, 'web', 'index.html')))

  app.use((err, req, res, _next) => {
    log('http error:', err?.message || err)
    res.status(500).json({ error: 'Internal error' })
  })

  return { app, manager }
}

export async function startServer() {
  const { app, manager } = await createApp()

  app.listen(config.port, () => {
    log(`${config.botName} web dashboard on http://localhost:${config.port}`)
    log(`data directory: ${config.dataDir} (${manager.sessions.size} session(s))`)
  })

  if (process.env.SELF_URL) {
    const url = `${process.env.SELF_URL.replace(/\/$/, '')}/api/health`
    const everyMs = Math.max(1, Number(process.env.SELF_PING_MINUTES || 3)) * 60_000
    setInterval(() => {
      fetch(url)
        .then((r) => { if (!r.ok) log(`self-ping: HTTP ${r.status}`) })
        .catch((err) => log('self-ping failed:', err?.message || err))
    }, everyMs).unref?.()
    log(`self-ping every ${everyMs / 60_000}m -> ${url}`)
  }

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      log(`${signal} received — closing sockets`)
      await Promise.allSettled([...manager.sessions.values()].map((s) => s.stop()))
      await closeDb()
      process.exit(0)
    })
  }

  return { app, manager }
}
