import { query } from './db.js'

/**
 * Activity log in Postgres. Feeds the bot console and the admin log page.
 * Trimmed to the newest 1000 rows so it cannot grow without bound.
 */
export async function recordEvent({ type, level = 'info', message, sessionId = null, userId = null }) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  await query(
    `insert into events (id, at, type, level, message, session_id, user_id)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [id, Date.now(), type, level, message, sessionId, userId]
  )
  if (Math.random() < 0.02) {
    await query(
      `delete from events where id in (
         select id from events order by at desc offset 1000
       )`
    ).catch(() => {})
  }
  return { id, at: Date.now(), type, level, message, sessionId, userId }
}

export async function listEvents({ type, sessionId, userId, limit = 100 } = {}) {
  const conditions = []
  const values = []
  const add = (clause, value) => {
    values.push(value)
    conditions.push(clause(values.length))
  }

  if (type) add((n) => `type = $${n}`, type)
  if (sessionId) add((n) => `session_id = $${n}`, sessionId)
  if (userId) add((n) => `user_id = $${n}`, userId)

  values.push(Math.min(Number(limit) || 100, 500))
  const where = conditions.length ? `where ${conditions.join(' and ')}` : ''

  const { rows } = await query(
    `select * from events ${where} order by at desc limit $${values.length}`,
    values
  )
  return rows.map((r) => ({
    id: r.id,
    at: Number(r.at),
    type: r.type,
    level: r.level,
    message: r.message,
    sessionId: r.session_id,
    userId: r.user_id,
  }))
}
