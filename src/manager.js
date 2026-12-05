import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { Session } from './session.js'
import { log } from './logger.js'

const FILE = 'sessions.json'

/**
 * Owns every Session in the process, persists their metadata and keeps them
 * alive. The auth material stays in data/sessions/<id>/auth so a restart of the
 * container does not force anyone to pair again.
 */
export class SessionManager {
  constructor({ dataDir, commands, watchdogMs = 15_000 }) {
    this.dataDir = dataDir
    this.commands = commands
    this.sessions = new Map()
    this.watchdogMs = watchdogMs
  }

  get storeFile() {
    return path.join(this.dataDir, FILE)
  }

  async load() {
    await mkdir(path.join(this.dataDir, 'sessions'), { recursive: true })

    let records = []
    try {
      records = JSON.parse(await readFile(this.storeFile, 'utf8'))
    } catch {
      records = []
    }

    for (const r of records) {
      const session = new Session({
        id: r.id,
        name: r.name,
        phoneNumber: r.phoneNumber,
        dataDir: this.dataDir,
        commands: this.commands,
      })
      session.createdAt = r.createdAt || Date.now()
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

    log(`loaded ${this.sessions.size} session(s) from ${this.dataDir}`)
    return this
  }

  list() {
    return [...this.sessions.values()].map((s) => s.toJSON())
  }

  get(id) {
    return this.sessions.get(id)
  }

  async #persist() {
    const records = [...this.sessions.values()].map((s) => ({
      id: s.id,
      name: s.name,
      phoneNumber: s.phoneNumber,
      createdAt: s.createdAt,
    }))
    await writeFile(this.storeFile, JSON.stringify(records, null, 2))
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

  async create({ name, phoneNumber }) {
    const phone = SessionManager.normalisePhone(phoneNumber)
    if (phone.length < 10 || phone.length > 15) {
      throw Object.assign(new Error('Enter the number with its country code, 10–15 digits (e.g. 254712345678).'), { status: 400 })
    }
    if ([...this.sessions.values()].some((s) => s.phoneNumber === phone)) {
      throw Object.assign(new Error('That number already has a session.'), { status: 409 })
    }

    const id = this.#uniqueId(name || phone)
    const session = new Session({
      id,
      name: (name || '').trim() || `+${phone}`,
      phoneNumber: phone,
      dataDir: this.dataDir,
      commands: this.commands,
    })

    this.sessions.set(id, session)
    await this.#persist()

    session.start().catch((err) => {
      session.status = 'error'
      session.error = err?.message || String(err)
      log(`[${session.id}] failed to start:`, session.error)
    })

    return session
  }

  async restart(id) {
    const session = this.#require(id)
    await session.restart()
    return session
  }

  async remove(id) {
    const session = this.#require(id)
    await session.logout()
    this.sessions.delete(id)
    await rm(path.join(this.dataDir, 'sessions', id), { recursive: true, force: true })
    await this.#persist()
  }

  #require(id) {
    const session = this.sessions.get(id)
    if (!session) throw Object.assign(new Error('Session not found.'), { status: 404 })
    return session
  }
}
