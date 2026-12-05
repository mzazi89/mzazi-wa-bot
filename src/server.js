import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { log } from './logger.js'
import { loadCommands } from './commands/index.js'
import { SessionManager } from './manager.js'
import { recentInbound } from './inboundLog.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const COOKIE = 'mzazi_token'

const readToken = (req) =>
  req.get('x-dashboard-token') ||
  req.query.token ||
  (req.headers.cookie || '')
    .split(';')
    .map((c) => c.trim().split('='))
    .find(([k]) => k === COOKIE)?.[1] ||
  ''

export async function createApp() {
  const commands = await loadCommands()
  const manager = new SessionManager({ dataDir: config.dataDir, commands })
  await manager.load()

  const app = express()
  app.set('trust proxy', 1)
  app.use(express.json({ limit: '32kb' }))

  const authorised = (req) => !config.dashboardToken || readToken(req) === config.dashboardToken

  const guard = (req, res, next) => {
    if (authorised(req)) return next()
    res.status(401).json({ error: 'Not authorised. Sign in with the dashboard token.' })
  }

  // ── public ────────────────────────────────────────────────────────────────
  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      uptime: Math.round(process.uptime()),
      sessions: manager.sessions.size,
      connected: manager.list().filter((s) => s.connected).length,
    })
  })

  app.get('/api/session', (req, res) => {
    res.json({ authenticated: authorised(req), requiresToken: Boolean(config.dashboardToken) })
  })

  app.post('/api/login', (req, res) => {
    if (config.dashboardToken && req.body?.token !== config.dashboardToken) {
      return res.status(401).json({ error: 'Wrong token.' })
    }
    res.cookie(COOKIE, config.dashboardToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      maxAge: 30 * 24 * 60 * 60 * 1000,
    })
    res.json({ ok: true })
  })

  app.post('/api/logout', (req, res) => {
    res.clearCookie(COOKIE)
    res.json({ ok: true })
  })

  // ── sessions ──────────────────────────────────────────────────────────────
  app.get('/api/sessions', guard, (req, res) => {
    res.json({ sessions: manager.list(), prefix: config.prefix, botName: config.botName })
  })

  app.post('/api/sessions', guard, async (req, res) => {
    try {
      const { name, phoneNumber } = req.body || {}
      const session = await manager.create({ name, phoneNumber })
      res.status(201).json({ session: session.toJSON() })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.get('/api/sessions/:id', guard, (req, res) => {
    const session = manager.get(req.params.id)
    if (!session) return res.status(404).json({ error: 'Session not found.' })
    res.json({ session: session.toJSON() })
  })

  app.post('/api/sessions/:id/restart', guard, async (req, res) => {
    try {
      const session = await manager.restart(req.params.id)
      res.json({ session: session.toJSON() })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.delete('/api/sessions/:id', guard, async (req, res) => {
    try {
      await manager.remove(req.params.id)
      res.json({ ok: true })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  app.get('/api/diagnostics', guard, (req, res) => {
    res.json({
      sessions: manager.list(),
      inbound: recentInbound(),
      prefix: config.prefix,
    })
  })

  // ── page ──────────────────────────────────────────────────────────────────
  app.get('/', (req, res) => res.sendFile(path.join(here, 'web', 'index.html')))

  app.use((err, req, res, _next) => {
    log('http error:', err?.message || err)
    res.status(500).json({ error: 'Internal error' })
  })

  return { app, manager, commands }
}

export async function startServer() {
  const { app, manager } = await createApp()

  if (!config.dashboardToken) {
    log('WARNING: DASHBOARD_TOKEN is empty — anyone who can reach this URL can pair a number.')
  }

  app.listen(config.port, () => {
    log(`${config.botName} web dashboard on http://localhost:${config.port}`)
    log(`data directory: ${config.dataDir} (${manager.sessions.size} session(s))`)
  })

  // Render's free plan sleeps a service after 15 minutes without inbound HTTP,
  // which kills the WhatsApp socket. Point SELF_URL at the public URL to keep it
  // awake; the request travels through Render's router, so it counts as traffic.
  if (process.env.SELF_URL) {
    const url = `${process.env.SELF_URL.replace(/\/$/, '')}/api/health`
    const everyMs = Math.max(1, Number(process.env.SELF_PING_MINUTES || 10)) * 60_000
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
      process.exit(0)
    })
  }

  return { app, manager }
}
