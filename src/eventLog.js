import { collection } from './store.js'

/**
 * Append-only activity log for the admin pages and the bot console.
 * Capped so the file cannot grow without bound.
 */
const MAX = 400
const events = collection('events', [])

export async function recordEvent({ type, level = 'info', message, sessionId = null, userId = null }) {
  const entry = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: Date.now(), type, level, message, sessionId, userId }
  const list = await events.all()
  list.push(entry)
  if (list.length > MAX) list.splice(0, list.length - MAX)
  await events.set(list)
  return entry
}

export async function listEvents({ type, sessionId, userId, limit = 100 } = {}) {
  const list = await events.all()
  return list
    .filter((e) => (!type || e.type === type) && (!sessionId || e.sessionId === sessionId) && (!userId || e.userId === userId))
    .slice(-limit)
    .reverse()
}
