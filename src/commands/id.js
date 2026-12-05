import { phoneOf } from '../utils.js'

export default {
  name: 'id',
  description: 'Show the chat and sender JIDs (handy for debugging)',
  async run({ reply, jid, sender, isGroup, msg }) {
    await reply(
      [
        `chat: ${jid}`,
        `sender: ${sender}`,
        `type: ${isGroup ? 'group' : 'private'}`,
        `fromMe: ${msg.key.fromMe ? 'yes' : 'no'}`,
        `phone: ${phoneOf(sender)}`,
      ].join('\n')
    )
  },
}
