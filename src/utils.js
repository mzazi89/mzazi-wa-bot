/** Small helpers shared by the bot and the commands. */

/** Unwrap ephemeral / view-once / edited-message containers. */
export function unwrap(message) {
  let m = message
  while (m) {
    if (m.ephemeralMessage) m = m.ephemeralMessage.message
    else if (m.viewOnceMessage) m = m.viewOnceMessage.message
    else if (m.viewOnceMessageV2) m = m.viewOnceMessageV2.message
    else if (m.documentWithCaptionMessage) m = m.documentWithCaptionMessage.message
    else if (m.editedMessage) m = m.editedMessage.message
    else break
  }
  return m
}

/** Best-effort plain text of any inbound message. */
export function extractText(message) {
  const m = unwrap(message) || {}
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedButtonId ||
    m.listResponseMessage?.singleSelectReply?.selectedRowId ||
    ''
  ).trim()
}

/** Phone number part of a JID: "254712345678:12@s.whatsapp.net" -> "254712345678" */
export function phoneOf(jid = '') {
  return jid.split('@')[0].split(':')[0]
}

/** "John" from pushName, or the phone number as a fallback. */
export function displayName(msg) {
  return msg.pushName?.trim() || phoneOf(msg.key?.participant || msg.key?.remoteJid || '')
}

/**
 * Splits "!ping" / ".echo hello world" into { command, args, rest }.
 * Returns an empty object when the text is not a command.
 */
export function parseCommand(text, prefix) {
  const raw = (text || '').trim()
  if (!raw) return {}

  if (!prefix) {
    const [name, ...args] = raw.split(/\s+/)
    return { command: name.toLowerCase(), args, rest: args.join(' ') }
  }

  if (!raw.startsWith(prefix)) return {}

  const [name, ...args] = raw.slice(prefix.length).trim().split(/\s+/)
  if (!name) return {}

  return { command: name.toLowerCase(), args, rest: args.join(' ') }
}

/** Human readable uptime, e.g. "2h 13m". */
export function humanUptime(seconds) {
  const s = Math.floor(seconds)
  const units = [
    ['d', Math.floor(s / 86400)],
    ['h', Math.floor((s % 86400) / 3600)],
    ['m', Math.floor((s % 3600) / 60)],
    ['s', s % 60],
  ]
  const parts = units.filter(([, v]) => v > 0).map(([u, v]) => `${v}${u}`)
  return parts.length ? parts.join(' ') : '0s'
}
