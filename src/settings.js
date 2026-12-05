import { document } from './store.js'
import { config } from './config.js'

/**
 * Per-bot settings override the global defaults from .env, so two numbers can
 * behave differently (different prefix, one in groups and one not).
 */
const store = document('bot-settings', {})

export const defaults = () => ({
  prefix: config.prefix,
  readMessages: config.readMessages,
  sendPresence: config.sendPresence,
  respondToGroups: true,
  greeting: '',
})

export async function getSettings(sessionId) {
  const all = await store.get()
  return { ...defaults(), ...(all[sessionId] || {}) }
}

export async function saveSettings(sessionId, patch) {
  const all = await store.get()
  const clean = {}
  if (patch.prefix !== undefined) clean.prefix = String(patch.prefix).slice(0, 3)
  if (patch.readMessages !== undefined) clean.readMessages = Boolean(patch.readMessages)
  if (patch.sendPresence !== undefined) clean.sendPresence = Boolean(patch.sendPresence)
  if (patch.respondToGroups !== undefined) clean.respondToGroups = Boolean(patch.respondToGroups)
  if (patch.greeting !== undefined) clean.greeting = String(patch.greeting).slice(0, 280)

  const next = { ...(all[sessionId] || {}), ...clean }
  await store.set({ ...all, [sessionId]: next })
  return { ...defaults(), ...next }
}

export async function forgetSettings(sessionId) {
  const all = await store.get()
  const { [sessionId]: _removed, ...rest } = all
  await store.set(rest)
}
