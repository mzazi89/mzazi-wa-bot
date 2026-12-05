export default {
  name: 'echo',
  description: 'Repeat the text you send: .echo hello',
  async run({ reply, text }) {
    if (!text) return reply('Usage: .echo <text>')
    await reply(text)
  },
}
