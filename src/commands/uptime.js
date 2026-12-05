export default {
  name: 'uptime',
  description: 'How long the bot has been running',
  async run({ reply, humanUptime }) {
    await reply(`Up ${humanUptime(process.uptime())}`)
  },
}
