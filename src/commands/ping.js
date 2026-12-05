export default {
  name: 'ping',
  description: 'Check that the bot is alive',
  async run({ reply, startedAt }) {
    const ms = Date.now() - startedAt
    await reply(`Pong! round-trip ${ms} ms`)
  },
}
