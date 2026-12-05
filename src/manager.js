import { query } from './db.js'
import { Session } from './session.js'
import { log } from './logger.js'

/**
 * Owns every Session in the process, persists their metadata and keeps them
 * alive. The auth material stays in data/sessions/<id>/auth so a restart of the
 * container does not force anyone to pair again.
 */
export class SessionManager {
  constructor({ dataDir, watchdogMs = 15_000 }) {
    this.dataDir = dataDir
    this.sessions = new Map()
    this.watchdogMs = watchdogMs
  }

  async load() {
    const { rows } = await query('select * from bots order by created_at asc')

    for (const r of rows) {
      const session = new Session({
        id: r.id,
        name: r.name,
        phoneNumber: r.phone,
        dataDir: this.dataDir,
        owner: r.owner_id,
      })
      session.createdAt = Number(r.created_at)
      this.sessions.set(session.id, session)
    }

    // Start every session in the background: one slow number must not block boot.
    for (const session of this.sessions.values()) {
      session.start().catch((err) => {
        session.status = 'error'
        session.error = err?.message || String(err)
        log(`[${session.id}] failed to start:`, session.error)
      })
    }

    setInterval(() => {
      for (const session of this.sessions.values()) session.check()
    }, this.watchdogMs).unref?.()

    log(`loaded ${this.sessions.size} bot(s) from postgres`)
    return this
  }

  list(owner) {
    return [...this.sessions.values()]
      .filter((s) => !owner || s.owner === owner)
      .map((s) => s.toJSON())
  }

  get(id, owner) {
    const session = this.sessions.get(id)
    if (!session) return null
    if (owner && session.owner !== owner) return null
    return session
  }

  static normalisePhone(input) {
    return String(input || '').replace(/[^0-9]/g, '')
  }

  #uniqueId(base) {
    const slug =
      String(base || 'session')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 32) || 'session'

    let id = slug
    let n = 2
    while (this.sessions.has(id)) id = `${slug}-${n++}`
    return id
  }

  async create({ name, phoneNumber, owner = null }) {
    const phone = SessionManager.normalisePhone(phoneNumber)
    if (phone.length < 10 || phone.length > 15) {
      throw Object.assign(new Error('Enter the number with its country code, 10–15 digits (e.g. 254712345678).'), { status: 400 })
    }
    if ([...this.sessions.values()].some((s) => s.phoneNumber === phone && s.owner === owner)) {
      throw Object.assign(new Error('That number already has a session.'), { status: 409 })
    }

    const id = this.#uniqueId(name || phone)
    const session = new Session({
      id,
      name: (name || '').trim() || `+${phone}`,
      phoneNumber: phone,
      dataDir: this.dataDir,
      owner,
    })

    try {
      await query(
        'insert into bots (id, owner_id, name, phone, created_at) values ($1, $2, $3, $4, $5)',
        [id, owner, session.name, phone, session.createdAt]
      )
    } catch (err) {
      this.sessions.delete(id)
      if (err.code === '23505') throw Object.assign(new Error('That number is already linked to this account.'), { status: 409 })
      throw err
    }

    this.sessions.set(id, session)

    session.start().catch((err) => {
      session.status = 'error'
      session.error = err?.message || String(err)
      log(`[${session.id}] failed to start:`, session.error)
    })

    return session
  }

  async restart(id, owner) {
    const session = this.#require(id, owner)
    await session.restart()
    return session
  }

  async remove(id, owner) {
    const session = this.#require(id, owner)
    await session.logout()
    this.sessions.delete(id)
    // wa_auth and bot_settings cascade from bots.
    await query('delete from bots where id = $1', [id])
  }

  #require(id, owner) {
    const session = this.get(id, owner)
    if (!session) throw Object.assign(new Error('Session not found.'), { status: 404 })
    return session
  }
}
