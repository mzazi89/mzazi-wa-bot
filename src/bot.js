import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from 'mzazibaileys'
import { config } from './config.js'
import { logger, log } from './logger.js'
import { loadCommands } from './commands/index.js'
import { createHandler } from './handler.js'
import { humanUptime } from './utils.js'

const commands = await loadCommands()
const startedAt = Date.now()

const WATCHDOG_MS = 15_000
const HEARTBEAT_MS = Math.max(1, Number(process.env.HEARTBEAT_MINUTES || 5)) * 60_000

let sock = null
let restarting = false
let attempts = 0
let connectedAt = null
let pairingRequested = false

// ── group metadata cache ────────────────────────────────────────────────────
// Without it, encrypting a reply in a group costs an extra groupMetadata round
// trip before the message can be sent at all.
const groupCache = new Map()
const cachedGroupMetadata = async (jid) => {
  const hit = groupCache.get(jid)
  if (hit && Date.now() - hit.ts < config.groupCacheTtlMs) return hit.meta
  const meta = await sock.groupMetadata(jid)
  groupCache.set(jid, { meta, ts: Date.now() })
  return meta
}

// ── connection ──────────────────────────────────────────────────────────────
async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir)

  // Pairing code is the only login method: a phone number is required the first
  // time. Once session/ holds valid credentials it is no longer needed.
  if (!state.creds.registered && !config.phoneNumber) {
    log('PHONE_NUMBER is required to log in with a pairing code.')
    log('Add it to .env — digits only, including the country code, e.g. PHONE_NUMBER=254712345678')
    process.exit(1)
  }

  if (config.phoneNumber && (config.phoneNumber.length < 10 || config.phoneNumber.length > 15)) {
    log(`PHONE_NUMBER has ${config.phoneNumber.length} digits — expected 10 to 15 including the country code`)
  }

  const { version } = await fetchLatestBaileysVersion()

  const socket = makeWASocket({
    version,
    cachedGroupMetadata,
    auth: {
      creds: state.creds,
      // Keeps the signal keys in memory but writes them through to disk.
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    logger,
    // A stable browser identity makes WhatsApp keep the same linked-device entry.
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    // Fail fast instead of hanging on a half-dead socket. With 15s, a dropped
    // connection is detected and rebuilt in about 20s instead of 35s.
    keepAliveIntervalMs: 15_000,
    connectTimeoutMs: 20_000,
    defaultQueryTimeoutMs: 20_000,
    retryRequestDelayMs: 250,
    maxMsgRetryCount: 3,
  })

  sock = socket

  const { handleMessage } = createHandler({ sock: socket, commands, startedAt })

  socket.ev.on('creds.update', saveCreds)

  // Keep the group cache warm instead of refetching on every reply.
  const refreshGroup = async (id) => {
    try {
      groupCache.set(id, { meta: await socket.groupMetadata(id), ts: Date.now() })
    } catch {
      groupCache.delete(id)
    }
  }
  socket.ev.on('groups.update', (events) => {
    for (const e of events) void refreshGroup(e.id)
  })
  socket.ev.on('group-participants.update', (e) => void refreshGroup(e.id))

  socket.ev.on('connection.update', async (update) => {
    // Ignore events from a socket that has already been replaced.
    if (socket !== sock) return

    const { connection, lastDisconnect, qr } = update

    // The first QR event means "this device still needs to be linked", which is
    // exactly when a pairing code can be requested. The QR itself is not shown.
    if (qr) void requestPairing()

    if (connection === 'open') {
      attempts = 0
      connectedAt = Date.now()
      log(`connected as ${socket.user?.name || ''} (${socket.user?.id || 'unknown'})`)
      log(`loaded ${commands.size} command aliases — prefix "${config.prefix}"`)
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode

      if (statusCode === DisconnectReason.loggedOut) {
        log('logged out — WhatsApp unlinked this device.')
        log('Delete the session folder, restart, and enter a fresh pairing code.')
        process.exit(3) // the supervisor stops on 3 instead of looping
      }

      if (statusCode === DisconnectReason.restartRequired) {
        scheduleRestart('restart required by WhatsApp', 500)
        return
      }

      const wait = Math.min(3_000 * 2 ** Math.min(attempts, 3), 30_000)
      scheduleRestart(`connection closed (code ${statusCode ?? 'unknown'})`, wait)
    }
  })

  socket.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return

    // Handle the batch concurrently: waiting for one reply must not delay the
    // next command that arrived in the same upsert.
    await Promise.allSettled(
      messages.map((msg) =>
        handleMessage(msg).catch((err) => log('message handler error:', err?.message || err))
      )
    )
  })

  async function requestPairing() {
    if (pairingRequested || socket.authState.creds.registered) return
    pairingRequested = true

    const customCode = config.pairingCode.length === 8 ? config.pairingCode : undefined
    if (config.pairingCode && !customCode) {
      log(`PAIRING_CODE must be exactly 8 characters (got ${config.pairingCode.length}), using the default`)
    }

    try {
      // undefined -> the fork's branded default, "MZAZIBOT"
      const code = await socket.requestPairingCode(config.phoneNumber, customCode)
      log('')
      log(`  Pairing code: ${code}`)
      log('')
      log('On the phone that owns this number:')
      log('  WhatsApp > Linked devices > Link a device > Link with phone number instead')
      log('  then type the code above.')
      log('')
    } catch (err) {
      log('could not request a pairing code:', err?.message || err)
      pairingRequested = false
    }
  }
}

/**
 * Single exit point for every recovery path: close whatever socket we have and
 * build a fresh one. Guarded so a burst of close events cannot spawn parallel
 * sockets, which would fight each other for the same session.
 */
function scheduleRestart(reason, waitMs) {
  if (restarting) return
  restarting = true
  attempts += 1
  connectedAt = null

  const old = sock
  sock = null
  Promise.resolve(old?.end(undefined)).catch(() => {})

  log(`reconnecting in ${Math.round(waitMs / 1000)}s — ${reason}`)

  setTimeout(async () => {
    restarting = false
    try {
      await start()
    } catch (err) {
      log('could not start the socket:', err?.message || err)
      scheduleRestart('start failed', Math.min(2_000 * attempts, 15_000))
    }
  }, waitMs)
}

const isOpen = () => {
  const ws = sock?.ws
  if (!ws) return false
  return ws.isOpen === true || ws.readyState === 1 || ws.readyState === 'open'
}

/**
 * Catches the case the library does not: a socket that is neither open nor
 * closed (half-dead, frozen network, suspended host). Rebuilds it.
 */
setInterval(() => {
  if (restarting || !sock) return
  if (!sock.user) return // still pairing, nothing to watch yet
  if (!isOpen()) scheduleRestart('socket is not open', 1_000)
}, WATCHDOG_MS)

/** Proof of life in the log — a gap in these lines means the process was frozen or killed. */
setInterval(() => {
  const up = connectedAt ? humanUptime((Date.now() - connectedAt) / 1000) : 'not connected'
  log(`heartbeat — up ${up}, ws open: ${isOpen()}, pid ${process.pid}`)
}, HEARTBEAT_MS)

// ── process level safety net ────────────────────────────────────────────────
process.on('unhandledRejection', (err) => {
  log('unhandled rejection:', err?.message || err)
})

process.on('uncaughtException', (err) => {
  log('uncaught exception:', err?.stack || err)
  // Keep the process alive; the watchdog rebuilds the socket if it broke.
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    log(`${signal} received — shutting down`)
    await sock?.end(undefined).catch(() => {})
    process.exit(0)
  })
}

log(`${config.botName} starting — session: ${config.sessionDir}`)
await start()
