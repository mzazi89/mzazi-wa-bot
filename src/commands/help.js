import { config } from '../config.js'

export default {
  name: 'help',
  aliases: ['menu', 'h'],
  description: 'Show the list of commands',
  async run({ reply, commands }) {
    const seen = new Set()
    const lines = [...commands.values()]
      .filter((c) => (seen.has(c.name) ? false : seen.add(c.name)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => `${config.prefix}${c.name} — ${c.description || 'no description'}`)

    await reply(
      [`*${config.botName}*`, '', ...lines, '', `Prefix: "${config.prefix}"`].join('\n')
    )
  },
}
