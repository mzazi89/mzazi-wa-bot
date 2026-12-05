import { query } from './db.js'
import { config } from './config.js'

/** Global defaults, overridable per bot in Postgres. */
export const defaults = () => ({
  prefix: config.prefix,
  readMessages: config.readMessages,
  sendPresence: config.sendPresence,
  respondToGroups: true,
  greeting: '',
})

export async function getSettings(botId) {
  const { rows } = await query('select data from bot_settings where bot_id = $1', [botId])
  return { ...defaults(), ...(rows[0]?.data || {}) }
}

export async function saveSettings(botId, patch) {
  const clean = {}
  if (patch.prefix !== undefined) clean.prefix = String(patch.prefix).slice(0, 3)
  if (patch.readMessages !== undefined) clean.readMessages = Boolean(patch.readMessages)
  if (patch.sendPresence !== undefined) clean.sendPresence = Boolean(patch.sendPresence)
  if (patch.respondToGroups !== undefined) clean.respondToGroups = Boolean(patch.respondToGroups)
  if (patch.greeting !== undefined) clean.greeting = String(patch.greeting).slice(0, 280)

  const { rows } = await query(
    `insert into bot_settings (bot_id, data) values ($1, $2::jsonb)
     on conflict (bot_id) do update set data = bot_settings.data || excluded.data
     returning data`,
    [botId, JSON.stringify(clean)]
  )
  return { ...defaults(), ...(rows[0]?.data || {}) }
}

export async function forgetSettings(botId) {
  await query('delete from bot_settings where bot_id = $1', [botId])
}
