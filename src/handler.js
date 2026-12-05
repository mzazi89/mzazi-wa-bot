import { isJidGroup, jidNormalizedUser } from 'mzazibaileys'
import { config } from './config.js'
import { log } from './logger.js'
import { displayName, extractText, humanUptime, parseCommand } from './utils.js'

/**
 * Builds the message handler bound to one socket.
 * Kept separate from bot.js so it can be driven by tests with a real socket.
 */
export function createHandler({ sock, commands, startedAt = Date.now() }) {
  // IDs of messages this bot sent, so a reply of ours can never be treated as a
  // command (e.g. ".echo .ping" in your own chat).
  const sentIds = new Set()
  const rememberSent = (id) => {
    if (!id) return
    sentIds.add(id)
    if (sentIds.size > 100) sentIds.delete(sentIds.values().next().value)
  }

  /** True when the chat is this account's own "Message yourself" chat. */
  const isSelfChat = (jid) => {
    const own = [sock?.user?.id, sock?.user?.lid].filter(Boolean).map(jidNormalizedUser)
    return own.includes(jidNormalizedUser(jid))
  }

  async function handleMessage(msg) {
    if (!msg.message) return

    const jid = msg.key.remoteJid
    if (!jid || jid === 'status@broadcast') return

    // Normally ignore our own messages. Exception: the "Message yourself" chat,
    // which is how most people test a bot that runs on their own number.
    if (msg.key.fromMe && !isSelfChat(jid)) return
    if (sentIds.has(msg.key.id)) return

    const text = extractText(msg.message)
    if (!text) return // stickers, media without caption, reactions, receipts…

    const isGroup = isJidGroup(jid)
    // How stale the message already was when the socket received it. Large
    // numbers mean the delay is WhatsApp's sync to the linked device, not us.
    const sentAt = Number(msg.messageTimestamp || 0) * 1000
    const lag = sentAt ? `${Date.now() - sentAt} ms` : 'unknown'
    log(
      `incoming ${isGroup ? 'group' : 'chat'} ${jid}${msg.key.fromMe ? ' (self)' : ''} ` +
        `[delivery lag ${lag}]: "${text.slice(0, 60)}"`
    )

    const { command, args, rest } = parseCommand(text, config.prefix)
    if (!command) return

    const handler = commands.get(command)
    if (!handler) return

    const sender = msg.key.participant || jid
    const t0 = Date.now()
    const reply = async (body) => {
      const sent = await sock.sendMessage(jid, { text: body }, { quoted: msg })
      rememberSent(sent?.key?.id)
      return sent
    }

    // Cosmetic extras: fire and forget so they never sit in front of the reply.
    // Each of these is a separate round trip to WhatsApp.
    if (config.readMessages && !isGroup) {
      void sock.readMessages([msg.key]).catch(() => {})
    }
    if (config.sendPresence) {
      void sock.sendPresenceUpdate('composing', jid).catch(() => {})
    }

    log(`${displayName(msg)} (${sender}) -> ${command}`)

    await handler
      .run({
        sock,
        msg,
        jid,
        sender,
        isGroup,
        args,
        text: rest,
        reply,
        commands,
        startedAt,
        humanUptime,
      })
      .catch(async (err) => {
        log(`command "${command}" failed:`, err?.message || err)
        await reply(`Sorry, "${command}" failed: ${err?.message || 'unknown error'}`).catch(() => {})
      })

    if (config.sendPresence) {
      void sock.sendPresenceUpdate('paused', jid).catch(() => {})
    }

    log(`"${command}" answered in ${Date.now() - t0} ms`)
  }

  return { handleMessage, isSelfChat, sentIds }
}
