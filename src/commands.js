import { config } from './config.js'

/**
 * Every command lives in one switch.
 *
 *   case "menu":
 *     await reply('...')
 *     break
 *
 * Aliases are just extra case labels falling through to the same block.
 * `isCommand()` is what the handler asks before doing any work, so an unknown
 * word in the chat is ignored silently.
 */
export const commandList = [
  { name: 'help', aliases: ['menu', 'h'], description: 'Show the list of commands' },
  { name: 'ping', description: 'Check that the bot is alive' },
  { name: 'uptime', description: 'How long the bot has been running' },
  { name: 'echo', description: 'Repeat the text you send: .echo hello' },
  { name: 'id', description: 'Show the chat and sender JIDs (handy for debugging)' },
  { name: 'groupinfo', description: 'Group name, member count and admins (groups only)' },
]

const names = new Set(commandList.flatMap((c) => [c.name, ...(c.aliases || [])]))

export function isCommand(name) {
  return names.has(name)
}

export async function runCommand(ctx) {
  const { command, reply, text, msg, jid, sender, isGroup, sock, startedAt, receivedAt, humanUptime } = ctx

  switch (command) {
    // ── help / menu ────────────────────────────────────────────────────────
    case 'help':
    case 'menu':
    case 'h': {
      const lines = commandList
        .map((c) => `${config.prefix}${c.name} — ${c.description}`)
        .join('\n')
      await reply([`*${config.botName}*`, '', lines, '', `Prefix: "${config.prefix}"`].join('\n'))
      break
    }

    // ── ping ───────────────────────────────────────────────────────────────
    case 'ping': {
      const sentAt = Number(msg?.messageTimestamp || 0) * 1000
      const delivery = sentAt ? `${Date.now() - sentAt} ms` : 'unknown'
      const handled = receivedAt ? `${Date.now() - receivedAt} ms` : '—'
      await reply(`Pong!\nDelivery: ${delivery}\nHandled in: ${handled}`)
      break
    }

    // ── uptime ─────────────────────────────────────────────────────────────
    case 'uptime': {
      await reply(`Up ${humanUptime(process.uptime())}`)
      break
    }

    // ── echo ───────────────────────────────────────────────────────────────
    case 'echo': {
      await reply(text || `Usage: ${config.prefix}echo <text>`)
      break
    }

    // ── id ─────────────────────────────────────────────────────────────────
    case 'id': {
      await reply(
        [
          `chat: ${jid}`,
          `sender: ${sender}`,
          `type: ${isGroup ? 'group' : 'private'}`,
          `fromMe: ${msg.key.fromMe ? 'yes' : 'no'}`,
          `phone: ${sender.split('@')[0].split(':')[0]}`,
        ].join('\n')
      )
      break
    }

    // ── groupinfo ──────────────────────────────────────────────────────────
    case 'groupinfo': {
      if (!isGroup) {
        await reply('This command only works inside a group.')
        break
      }
      const meta = await sock.groupMetadata(jid)
      const admins = meta.participants.filter((p) => p.admin).length
      await reply(
        [
          `*${meta.subject}*`,
          meta.desc ? `\n${meta.desc}` : '',
          `\nMembers: ${meta.participants.length}`,
          `Admins: ${admins}`,
          `Created: ${new Date(Number(meta.creation) * 1000).toDateString()}`,
        ]
          .filter(Boolean)
          .join('\n')
      )
      break
    }

    default:
      return false
  }

  return true
}
