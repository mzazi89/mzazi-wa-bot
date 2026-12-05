import { isJidGroup, jidNormalizedUser } from 'mzazibaileys'
import { config } from './config.js'
import { log } from './logger.js'
import { displayName, extractText, humanUptime, parseCommand } from './utils.js'
import { recordInbound } from './inboundLog.js'
import { recordEvent } from './eventLog.js'
import { isCommand, runCommand } from './commands.js'

/**
 * Builds the message handler bound to one socket.
 * Kept separate from bot.js so it can be driven by tests with a real socket.
 */
export function createHandler({ sock, startedAt = Date.now(), label = '', options = {} }) {
  const prefix = options.prefix ?? config.prefix
  const readMessages = options.readMessages ?? config.readMessages
  const sendPresence = options.sendPresence ?? config.sendPresence
  const respondToGroups = options.respondToGroups ?? true
  // IDs of messages this bot sent, so a reply of ours can never be treated as a
  // command (e.g. ".echo .ping" in your own chat).
  const sentIds = new Set()
  const rememberSent = (id) => {
    if (!id) return
    sentIds.add(id)
    if (sentIds.size > 100) sentIds.delete(sentIds.values().next().value)
  }

  const ownIds = () => [sock?.user?.id, sock?.user?.lid].filter(Boolean).map(jidNormalizedUser)

  /**
   * True when the chat is this account's own "Message yourself" chat.
   * WhatsApp now addresses some chats with a LID (…@lid) instead of the phone
   * number, so a plain id comparison misses the self chat entirely.
   */
  const isSelfChat = (jid) => {
    const own = ownIds()
    if (own.includes(jidNormalizedUser(jid))) return true
    if (jid.endsWith('@lid') && sock?.user?.lid) return true
    return false
  }

  async function handleMessage(msg) {
    if (!msg.message) return

    const jid = msg.key.remoteJid
    if (!jid || jid === 'status@broadcast') return

    const text = extractText(msg.message)
    const sentAt = Number(msg.messageTimestamp || 0) * 1000
    const base = {
      session: label,
      jid,
      fromMe: Boolean(msg.key.fromMe),
      text: text.slice(0, 80),
      // How long the message waited before this process saw it. Big numbers here
      // mean the host was asleep or the socket was down — not a slow command.
      lagMs: sentAt ? Date.now() - sentAt : null,
    }

    const trace = (action) =>
      void recordEvent({
        type: 'message',
        level: action.startsWith('ignored') ? 'info' : 'success',
        message: `${isJidGroup(jid) ? 'group' : 'chat'} ${jid}: "${text.slice(0, 60)}" → ${action}`,
        sessionId: label,
        userId: null,
      }).catch(() => {})

    // Normally ignore our own messages. Exception: the "Message yourself" chat,
    // which is how most people test a bot that runs on their own number.
    if (msg.key.fromMe && !isSelfChat(jid)) {
      recordInbound({ ...base, action: 'ignored: own message in another chat', ownIds: ownIds() })
      trace(`ignored: own message (own ids: ${ownIds().join(', ') || 'none'})`)
      return
    }
    if (sentIds.has(msg.key.id)) {
      recordInbound({ ...base, action: 'ignored: message we sent' })
      return
    }

    if (!text) {
      recordInbound({ ...base, action: 'ignored: no text (media/sticker/reaction)' })
      return
    }

    if (isJidGroup(jid) && !respondToGroups) {
      recordInbound({ ...base, action: 'ignored: groups disabled in this bot settings' })
      trace('ignored: groups disabled in this bot settings')
      return
    }

    const isGroup = isJidGroup(jid)
    const lag = base.lagMs === null ? 'unknown' : `${base.lagMs} ms`
    log(
      `incoming ${isGroup ? 'group' : 'chat'} ${jid}${msg.key.fromMe ? ' (self)' : ''} ` +
        `[delivery lag ${lag}]: "${text.slice(0, 60)}"`
    )

    const { command, args, rest } = parseCommand(text, prefix)
    if (!command) {
      recordInbound({ ...base, action: `ignored: no "${prefix}" prefix` })
      trace(`ignored: no "${prefix}" prefix`)
      return
    }

    if (!isCommand(command)) {
      recordInbound({ ...base, command, action: 'ignored: unknown command' })
      trace(`ignored: unknown command "${command}"`)
      return
    }

    recordInbound({ ...base, command, action: 'running' })

    const sender = msg.key.participant || jid
    const t0 = Date.now()
    const reply = async (body) => {
      const sent = await sock.sendMessage(jid, { text: body }, { quoted: msg })
      rememberSent(sent?.key?.id)
      return sent
    }

    // Cosmetic extras: fire and forget so they never sit in front of the reply.
    // Each of these is a separate round trip to WhatsApp.
    // Guard the optional socket methods: during a reconnect Baileys can hand
    // back a socket without them, and a decorative call must never break a reply.
    if (readMessages && !isGroup && typeof sock.readMessages === 'function') {
      void Promise.resolve(sock.readMessages([msg.key])).catch(() => {})
    }
    if (sendPresence && typeof sock.sendPresenceUpdate === 'function') {
      void Promise.resolve(sock.sendPresenceUpdate('composing', jid)).catch(() => {})
    }

    log(`${displayName(msg)} (${sender}) -> ${command}`)

    await runCommand({
      command,
      sock,
      msg,
      jid,
      sender,
      isGroup,
      args,
      text: rest,
      reply,
      startedAt,
      receivedAt: t0,
      humanUptime,
    })
      .then(() => {
        recordInbound({ ...base, command, action: `replied in ${Date.now() - t0} ms` })
        trace(`replied in ${Date.now() - t0} ms`)
      })
      .catch(async (err) => {
        log(`command "${command}" failed:`, err?.message || err)
        recordInbound({ ...base, command, action: `error: ${err?.message || err}` })
        trace(`error: ${err?.message || err}`)
        await reply(`Sorry, "${command}" failed: ${err?.message || 'unknown error'}`).catch(() => {})
      })

    if (sendPresence && typeof sock.sendPresenceUpdate === 'function') {
      void Promise.resolve(sock.sendPresenceUpdate('paused', jid)).catch(() => {})
    }

    log(`"${command}" answered in ${Date.now() - t0} ms`)
  }

  return { handleMessage, isSelfChat, sentIds }
}
