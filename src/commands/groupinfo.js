export default {
  name: 'groupinfo',
  description: 'Group name, member count and admins (groups only)',
  async run({ sock, reply, jid, isGroup }) {
    if (!isGroup) return reply('This command only works inside a group.')

    const meta = await sock.groupMetadata(jid)
    const admins = meta.participants.filter((p) => p.admin).map((p) => p.id)

    await reply(
      [
        `*${meta.subject}*`,
        meta.desc ? `\n${meta.desc}` : '',
        `\nMembers: ${meta.participants.length}`,
        `Admins: ${admins.length}`,
        `Created: ${new Date(Number(meta.creation) * 1000).toDateString()}`,
      ]
        .filter(Boolean)
        .join('\n')
    )
  },
}
