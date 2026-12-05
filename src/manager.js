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
        linkMode: r.link_mode || 'code',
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

  /**
   * Accepts what people actually type: +254 748 154 659, 254-748-154-659,
   * 0748154659 (local, leading zero) or 447911123456. A local number is prefixed
   * with DEFAULT_COUNTRY_CODE, which defaults to 254.
   */
  static normalisePhone(input) {
    let digits = String(input || '').replace(/[^0-9]/g, '')
    if (!digits) return ''

    const cc = String(process.env.DEFAULT_COUNTRY_CODE || '254').replace(/[^0-9]/g, '')
    if (digits.startsWith('00')) digits = digits.slice(2)
    else if (digits.startsWith('0') && digits.length <= 11) digits = cc + digits.slice(1)

    return digits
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

  async create({ name, phoneNumber, owner = null, mode = 'code' }) {
    const linkMode = mode === 'qr' ? 'qr' : 'code'
    // A QR link is the phone's job: no number is needed up front, it is read from
    // the credentials once the device is scanned.
    let phone = SessionManager.normalisePhone(phoneNumber)
    if (linkMode === 'code' && (phone.length < 10 || phone.length > 15)) {
      throw Object.assign(new Error('Enter the number with its country code, 10–15 digits (e.g. 254712345678 or 0748154659).'), { status: 400 })
    }
    if (linkMode === 'qr') phone = ''
    if (phone && [...this.sessions.values()].some((s) => s.phoneNumber === phone && s.owner === owner)) {
      throw Object.assign(new Error('That number already has a session.'), { status: 409 })
    }

    const id = this.#uniqueId(name || phone)
    const session = new Session({
      id,
      name: (name || '').trim() || (phone ? `+${phone}` : 'QR link'),
      phoneNumber: phone,
      dataDir: this.dataDir,
      owner,
      linkMode,
    })

    try {
      await query(
        'insert into bots (id, owner_id, name, phone, created_at, link_mode) values ($1, $2, $3, $4, $5, $6)',
        [id, owner, session.name, phone || `pending-${id}`, session.createdAt, linkMode]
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
