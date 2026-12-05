import path from 'node:path'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import makeWASocket, {
  Browsers,
  DisconnectReason,
  makeCacheableSignalKeyStore,
} from 'mzazibaileys'
import pino from 'pino'
import { createHandler } from './handler.js'
import { getWaVersion } from './version.js'
import { getSettings } from './settings.js'
import { usePostgresAuthState } from './dbAuthState.js'
import { query } from './db.js'
import { recordEvent } from './eventLog.js'
import { log } from './logger.js'

const baileysLogger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'error' })

/**
 * One WhatsApp account = one Session = one Baileys socket + one auth folder.
 * Everything is per-instance so many sessions can live in the same process.
 */
export class Session {
  constructor({ id, name, phoneNumber, dataDir, owner = null, linkMode = 'code' }) {
    this.id = id
    this.name = name || id
    this.phoneNumber = phoneNumber || ''
    this.owner = owner
    // 'code' = 8-character pairing code, 'qr' = scan the code with the camera
    this.linkMode = linkMode
    this.qr = null
    this.dir = path.join(dataDir, 'sessions', id)

    this.status = 'idle' // idle | connecting | pairing | open | reconnecting | logged_out | error
    this.pairingCode = null
    this.error = null
    this.connectedAt = null
    this.createdAt = Date.now()

    this.sock = null
    this.handler = null
    this.restarting = false
    this.attempts = 0
    this.stopped = false
    this.groupCache = new Map()
    // Ids already handled, so a replayed delivery cannot be answered twice.
    this.seen = new Set()
    /**
     * Messages that are synced to this device (everything you send from the
     * paired phone) arrive as 'append', possibly minutes later. Remember how far
     * we have read in the database so a reconnect never answers a command twice
     * and never silently skips one.
     */
    this.watermark = 0
    /** Newest message we have seen, used to ask WhatsApp for what came after. */
    this.lastKey = null
    this.lastTs = 0
    this.flushTimer = null
    this.refreshTimer = null
    this.lastActivity = Date.now()
    /** Timestamp of the last raw stanza from WhatsApp (keepalive pings included). */
    this.lastStanzaAt = Date.now()
  }

  /**
   * WhatsApp does not push messages you send from the paired phone to the other
   * linked devices — they are delivered with the next history sync, which only
   * happens when a connection opens. Rebuilding an idle socket therefore turns
   * "never" into "within a minute". Set REFRESH_SECONDS=0 to disable.
   */
  #startIdleRefresh(seconds) {
    clearInterval(this.refreshTimer)
    if (!seconds) return
    this.refreshTimer = setInterval(() => {
      if (this.status !== 'open' || this.restarting) return
      if (Date.now() - this.lastActivity < seconds * 1000) return
      this.#scheduleRestart('idle refresh to collect queued messages', 500)
    }, Math.min(seconds * 1000, 30_000))
  }

  /**
   * Ask the phone for messages it has not pushed to this device yet.
   * Everything you send from the paired phone arrives through this sync path,
   * so polling it is what turns "eventually" into "shortly".
   */
  async flushHistory(count = 25) {
    if (!this.lastKey || !this.sock?.user) return { ok: false, reason: 'no reference message yet' }
    try {
      await this.sock.fetchMessageHistory(count, this.lastKey, this.lastTs)
      return { ok: true, requestedFrom: this.lastTs }
    } catch (err) {
      return { ok: false, reason: err?.message || String(err) }
    }
  }

  #startFlushLoop(seconds) {
    clearInterval(this.flushTimer)
    if (!seconds) return
    this.flushTimer = setInterval(() => {
      if (this.status !== 'open' || this.restarting) return
      void this.flushHistory()
    }, seconds * 1000)
  }

  /**
   * The old design used a moving watermark and dropped anything older than it.
   * That silently ate real commands: a replay of other chats advanced the
   * watermark past a command that then arrived in a later batch. Now a *fixed*
   * floor is set once per boot (recent history only) and everything after it is
   * accepted; duplicates are stopped by message id instead.
   */
  async #loadWatermark() {
    const { rows: credRows } = await query(
      'select 1 from wa_auth where bot_id = $1 and key = $2 limit 1',
      [this.id, 'creds']
    )
    this.hasCreds = credRows.length > 0

    this.floor = Date.now() - 10 * 60_000
    this.watermark = this.floor

    const { rows } = await query(
      'select last_msg_id, last_msg_jid, last_seen_at from bots where id = $1',
      [this.id]
    )
    const row = rows[0] || {}
    if (row.last_msg_id && row.last_msg_jid) {
      this.lastKey = { remoteJid: row.last_msg_jid, fromMe: false, id: row.last_msg_id }
      this.lastTs = Number(row.last_seen_at) || 0
    }
  }

  async #advanceWatermark(ts, msg) {
    // Bookkeeping only: the newest message we have read, shown in the dashboard.
    if (!ts || ts <= this.watermark) return
    this.watermark = ts
    await query(
      'update bots set last_seen_at = $1, last_msg_id = coalesce($2, last_msg_id), last_msg_jid = coalesce($3, last_msg_jid) where id = $4',
      [ts, msg?.key?.id || null, msg?.key?.remoteJid || null, this.id]
    ).catch(() => {})
  }

  #seen(id) {
    if (!id) return false
    if (this.seen.has(id)) return true
    this.seen.add(id)
    if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value)
    return false
  }

  get authDir() {
    return path.join(this.dir, 'auth')
  }

  get lockFile() {
    return path.join(this.dir, 'session.lock')
  }

  /**
   * Two processes on the same auth folder fight over the Signal session: each
   * reconnect kicks the other, keys diverge and messages fail with "Bad MAC".
   * That looks exactly like a bot that keeps going to sleep. Refuse to start.
   */
  async #acquireLock() {
    await mkdir(this.dir, { recursive: true })
    try {
      const raw = JSON.parse(await readFile(this.lockFile, 'utf8'))
      if (raw.pid !== process.pid && isProcessAlive(raw.pid)) {
        throw Object.assign(
          new Error(`This session is already open in another process (pid ${raw.pid}). Stop that one first.`),
          { status: 409 }
        )
      }
    } catch (err) {
      if (err.status === 409) throw err
      // missing or unreadable lock file: safe to take over
    }
    await writeFile(this.lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }))
  }

  async #releaseLock() {
    try {
      const raw = JSON.parse(await readFile(this.lockFile, 'utf8'))
      if (raw.pid === process.pid) await rm(this.lockFile, { force: true })
    } catch {
      /* nothing to release */
    }
  }

  toJSON() {
    return {
      id: this.id,
      name: this.name,
      owner: this.owner,
      phoneNumber: this.phoneNumber,
      status: this.status,
      pairingCode: this.pairingCode,
      linkMode: this.linkMode,
      qrPending: Boolean(this.qr),
      connected: this.status === 'open',
      connectedAt: this.connectedAt,
      lastStanzaAt: this.lastStanzaAt,
      // Newest message this bot has actually read. It only moves when WhatsApp
      // delivers something, which makes a silent account obvious at a glance.
      lastSeenAt: this.watermark || null,
      silentFor: this.status === 'open' ? Date.now() - this.lastStanzaAt : null,
      createdAt: this.createdAt,
      error: this.error,
    }
  }

  // ── lifecycle ────────────────────────────────────────────────────────────
  async start() {
    if (this.stopped) return
    this.status = 'connecting'
    this.error = null
    await this.#acquireLock()

    // Credentials live in Postgres, so a redeploy cannot lose a pairing.
    const { state, saveCreds } = await usePostgresAuthState(this.id)
    const { version } = await getWaVersion()

    const cachedGroupMetadata = async (jid) => {
      const hit = this.groupCache.get(jid)
      if (hit && Date.now() - hit.ts < 300_000) return hit.meta
      const meta = await this.sock.groupMetadata(jid)
      this.groupCache.set(jid, { meta, ts: Date.now() })
      return meta
    }

    const socket = makeWASocket({
      version,
      cachedGroupMetadata,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      logger: baileysLogger,
      browser: ['Ubuntu', 'Brave', '1.65.0'],
      // The reference deployment (mzazi-xmd) runs with this set to true, and it
      // is the difference that matters: a device that never announces itself
      // available is not pushed new messages — it only receives replays when a
      // connection opens, which is exactly what our console kept showing.
      markOnlineOnConnect: true,
      generateHighQualityLinkPreview: false,
      keepAliveIntervalMs: 15_000,
      connectTimeoutMs: 20_000,
      defaultQueryTimeoutMs: 45_000,
      retryRequestDelayMs: 250,
      maxMsgRetryCount: 1,
    })

    const settings = await getSettings(this.id)
    await this.#loadWatermark()

    // Anything the bot sends is a valid anchor for on-demand history, so the
    // sync cursor exists even before the first inbound message.
    this.ownTexts = new Set()

    const sendOriginal = socket.sendMessage.bind(socket)
    socket.sendMessage = async (...args) => {
      const result = await sendOriginal(...args)
      const sentText = typeof args[1]?.text === 'string' ? args[1].text : ''
      if (sentText) {
        this.ownTexts.add(sentText.slice(0, 200))
        if (this.ownTexts.size > 40) this.ownTexts.delete(this.ownTexts.values().next().value)
      }
      const key = result?.key
      if (key?.id) {
        this.lastKey = { remoteJid: key.remoteJid, fromMe: true, id: key.id }
        this.lastTs = Date.now()
      }
      return result
    }

    this.sock = socket
    this.lastStanzaAt = Date.now()
    try {
      socket.ws?.on?.('message', () => { this.lastStanzaAt = Date.now() })
    } catch {
      /* the transport does not expose raw events on every version */
    }
    this.handler = createHandler({ sock: socket, startedAt: Date.now(), label: this.id, options: settings })

    socket.ev.on('creds.update', saveCreds)

    const refreshGroup = async (id) => {
      try {
        this.groupCache.set(id, { meta: await socket.groupMetadata(id), ts: Date.now() })
      } catch {
        this.groupCache.delete(id)
      }
    }
    socket.ev.on('groups.update', (events) => events.forEach((e) => void refreshGroup(e.id)))
    socket.ev.on('group-participants.update', (e) => void refreshGroup(e.id))

    socket.ev.on('connection.update', (update) => {
      if (this.sock !== socket) return
      const { connection, lastDisconnect, qr } = update

      if (qr) {
        if (this.linkMode === 'qr' && !socket.authState.creds.registered) {
          this.qr = qr
          this.status = 'pairing'
        } else if (this.phoneNumber) {
          void this.#requestPairing(socket)
        }
      }

      if (connection === 'open') {
        this.attempts = 0
        this.status = 'open'
        this.connectedAt = Date.now()
        this.pairingCode = null
        this.qr = null
        log(`[${this.id}] connected as ${socket.user?.name || ''} (${socket.user?.id || 'unknown'})`)
        this.#startFlushLoop(Number(process.env.FLUSH_SECONDS ?? 0))
        this.#startIdleRefresh(Number(process.env.REFRESH_SECONDS ?? 0))
        void recordEvent({ type: 'connection', level: 'success', message: `Linked as ${socket.user?.name || socket.user?.id || 'unknown'}`, sessionId: this.id, userId: this.owner })
      }

      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode
        this.connectedAt = null

        if (code === DisconnectReason.loggedOut) {
          this.status = 'logged_out'
          this.error = 'device was unlinked from the phone'
          log(`[${this.id}] logged out`)
          return
        }

        if (code === DisconnectReason.restartRequired) {
          this.#scheduleRestart('restart required', 500)
          return
        }

        this.#scheduleRestart(`connection closed (code ${code ?? 'unknown'})`, Math.min(3_000 * 2 ** Math.min(this.attempts, 3), 30_000))
      }
    })

    const ingest = async (batch, kind) => {
      // Live notifications are rare and precious: record their shape, so an
      // "it doesn't answer" report can be traced to a concrete message.
      if (kind === 'notify') {
        for (const m of batch.slice(0, 5)) {
          const shape = m.message ? Object.keys(m.message).join(',') : 'no-message'
          void recordEvent({
            type: 'notify',
            message: `id=${m.key?.id || '?'} jid=${m.key?.remoteJid || '?'} fromMe=${Boolean(m.key?.fromMe)} body=${shape}`,
            sessionId: this.id,
          }).catch(() => {})
        }
      }

      const fresh = batch.filter((m) => {
        if (this.#seen(m.key?.id)) return false
        const ts = Number(m.messageTimestamp || 0) * 1000
        if (!ts) return true
        // A fixed floor, not a moving watermark: a replay of other chats used to
        // push the watermark past a command that then arrived later and was
        // dropped as "old". Only the deep history is skipped now.
        return ts >= this.floor
      })
      if (!fresh.length) return


      await Promise.allSettled(
        fresh
          .filter((msg) => {
            const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || ''
            return !(msg.key?.fromMe && text && this.ownTexts?.has(text.slice(0, 200)))
          })
          .map((msg) =>
          this.handler
            .handleMessage(msg)
            .catch((err) => log(`[${this.id}] handler error:`, err?.message || err))
            .finally(() => {
              const ts = Number(msg.messageTimestamp || 0) * 1000
              this.#advanceWatermark(ts, msg)
              if (ts >= this.lastTs) {
                this.lastTs = ts
                this.lastKey = { remoteJid: msg.key.remoteJid, fromMe: Boolean(msg.key.fromMe), id: msg.key.id }
              }
            })
        )
      )
    }

    // Some syncs deliver straight into the history stream rather than upsert.
    socket.ev.on('messaging-history.set', async ({ messages }) => {
      if (!messages?.length) return
      await ingest(messages, 'append')
    })

    socket.ev.on('messages.upsert', async ({ messages, type }) => {
      // 'notify' is a live message; 'append' is a delayed/offline delivery, which
      // is what a phone-sent message looks like when the socket was busy or the
      // chat was already open on the primary device. Accept both, but only replay
      // recent 'append' entries so history is never answered twice.
      const fresh = messages.filter((m) => {
        if (this.#seen(m.key?.id)) return false
        if (type === 'notify') return true
        const ts = Number(m.messageTimestamp || 0) * 1000
        // 'append' is the sync path for messages sent from the paired phone.
        // Anything newer than what we already handled is new work.
        return ts > this.watermark
      })

      void recordEvent({
        type: 'upsert',
        message: `${type}: ${messages.length} message(s), ${fresh.length} accepted`,
        sessionId: this.id,
      }).catch(() => {})

      await ingest(fresh, type)
    })
  }

  #scheduleRestart(reason, waitMs) {
    if (this.stopped || this.restarting) return
    this.restarting = true
    this.attempts += 1
    this.status = 'reconnecting'
    log(`[${this.id}] reconnecting in ${Math.round(waitMs / 1000)}s — ${reason}`)

    const old = this.sock
    this.sock = null
    Promise.resolve(old?.end(undefined)).catch(() => {})

    setTimeout(async () => {
      this.restarting = false
      if (this.stopped) return
      try {
        await this.start()
      } catch (err) {
        this.status = 'error'
        this.error = err?.message || String(err)
        this.#scheduleRestart('start failed', 5_000)
      }
    }, waitMs)
  }

  async #requestPairing(socket) {
    // Never ask for a new code on a bot that is already linked. Doing so told
    // WhatsApp to start a fresh registration on a live session: the stream then
    // dropped with "restart required" and messages stopped arriving for minutes.
    if (this.hasCreds || socket.authState.creds.registered) return
    if (this.status === 'open') return
    if (this.pairingCode) return
    if (this.pairingAskedAt && Date.now() - this.pairingAskedAt < 5 * 60_000) return
    this.pairingAskedAt = Date.now()
    try {
      const custom = process.env.PAIRING_CODE?.length === 8 ? process.env.PAIRING_CODE : undefined
      const code = await socket.requestPairingCode(this.phoneNumber, custom)
      this.pairingCode = code
      this.status = 'pairing'
      log(`[${this.id}] pairing code for ${this.phoneNumber}: ${code}`)
      await recordEvent({ type: 'pairing', message: `Pairing code issued for +${this.phoneNumber}`, sessionId: this.id, userId: this.owner })
    } catch (err) {
      this.error = err?.message || String(err)
      log(`[${this.id}] pairing code failed:`, this.error)
    }
  }

  /** Called by the manager's watchdog. */
  check() {
    if (this.stopped || this.restarting || !this.sock) return
    if (!this.sock.user) return // still waiting for the pairing code to be entered
    const ws = this.sock.ws
    const open = ws?.isOpen === true || ws?.readyState === 1 || ws?.readyState === 'open'
    if (!open) return this.#scheduleRestart('socket is not open', 1_000)

    // WhatsApp pings every 15 s. Two silent minutes means the connection is a
    // shell: it reports "open" but no message will ever arrive through it.
    if (this.status === 'open' && Date.now() - this.lastStanzaAt > 120_000) {
      this.#scheduleRestart('no traffic from WhatsApp for 2 minutes', 1_000)
    }
  }

  async restart() {
    log(`[${this.id}] manual restart`)
    const old = this.sock
    this.sock = null
    this.status = 'connecting'
    this.pairingCode = null
    await Promise.resolve(old?.end(undefined)).catch(() => {})
    await this.start()
  }

  async stop() {
    this.stopped = true
    clearInterval(this.flushTimer)
    clearInterval(this.refreshTimer)
    const old = this.sock
    this.sock = null
    this.status = 'idle'
    await Promise.resolve(old?.end(undefined)).catch(() => {})
    await this.#releaseLock()
  }

  /** Full logout: unlink the device and delete the stored credentials. */
  async logout() {
    try {
      await this.sock?.logout()
    } catch {
      /* already unlinked */
    }
    await this.stop()
    await rm(this.dir, { recursive: true, force: true })
  }
}

function isProcessAlive(pid) {
  if (!pid || typeof pid !== 'number') return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}
