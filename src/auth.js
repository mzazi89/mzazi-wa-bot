import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { db, query } from './db.js'
import { log } from './logger.js'

const scrypt = promisify(scryptCb)

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
const RESET_TTL_MS = 30 * 60 * 1000 // 30 minutes
const MIN_PASSWORD = 8

/** Plaintext reset link, only for the admin endpoint when SMTP is not set up. */
const manualResets = new Map()
/** Brute-force guard: key -> { count, resetAt, blockedUntil } (in-memory on purpose). */
const attempts = new Map()

export const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const newToken = () => randomBytes(32).toString('base64url')

// ── mapping ─────────────────────────────────────────────────────────────────
const toUser = (r) =>
  r && {
    id: r.id,
    username: r.username,
    email: r.email || null,
    role: r.role,
    plan: r.plan,
    suspended: Boolean(r.suspended),
    createdAt: Number(r.created_at),
    lastLoginAt: r.last_login_at ? Number(r.last_login_at) : null,
  }

// ── passwords ───────────────────────────────────────────────────────────────
async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const derived = await scrypt(password, salt, 64)
  return { salt, hash: derived.toString('hex') }
}

async function verifyPassword(password, user) {
  const derived = await scrypt(password, user.salt, 64)
  const stored = Buffer.from(user.hash, 'hex')
  return derived.length === stored.length && timingSafeEqual(derived, stored)
}

// ── validation & throttle ───────────────────────────────────────────────────
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/

function validate({ username, password }) {
  if (!USERNAME_RE.test(username || '')) {
    throw Object.assign(new Error('Username must be 3–32 characters: letters, numbers, dot, dash or underscore.'), { status: 400 })
  }
  if ((password || '').length < MIN_PASSWORD) {
    throw Object.assign(new Error(`Password must be at least ${MIN_PASSWORD} characters.`), { status: 400 })
  }
}

function throttle(key, max = 8, windowMs = 10 * 60 * 1000) {
  const now = Date.now()
  const entry = attempts.get(key)
  if (entry && entry.blockedUntil > now) {
    const secs = Math.ceil((entry.blockedUntil - now) / 1000)
    throw Object.assign(new Error(`Too many attempts. Try again in ${secs}s.`), { status: 429 })
  }
  if (!entry || entry.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + windowMs, blockedUntil: 0 })
    return
  }
  entry.count += 1
  if (entry.count > max) entry.blockedUntil = now + windowMs
}

const clearThrottle = (key) => attempts.delete(key)

// ── startup ─────────────────────────────────────────────────────────────────
export async function loadAuth() {
  const { rows } = await query('select count(*)::int as c from users')
  const { rows: live } = await query('select count(*)::int as c from auth_sessions where expires_at > $1', [Date.now()])
  log(`auth: ${rows[0].c} account(s), ${live[0].c} active session(s)`)
}

// ── accounts ────────────────────────────────────────────────────────────────
export async function signup({ username, password, email }, ip = '') {
  throttle(`signup:${ip}`, 5)
  validate({ username, password })

  const { salt, hash } = await hashPassword(password)
  const id = randomBytes(8).toString('hex')
  const client = await db().connect()

  try {
    await client.query('begin')
    // Serialise the "first account becomes admin" decision.
    await client.query('select pg_advisory_xact_lock(918273465)')
    const { rows: existing } = await client.query('select count(*)::int as c from users')
    const role = existing[0].c === 0 ? 'admin' : 'user'

    const { rows } = await client.query(
      `insert into users (id, username, email, salt, hash, role, plan, created_at)
       values ($1, $2, $3, $4, $5, $6, 'free', $7) returning *`,
      [id, username, email || '', salt, hash, role, Date.now()]
    )
    await client.query('commit')
    log(`auth: account created "${username}" (${role})`)
    return toUser(rows[0])
  } catch (err) {
    await client.query('rollback').catch(() => {})
    if (err.code === '23505') throw Object.assign(new Error('That username is taken.'), { status: 409 })
    throw err
  } finally {
    client.release()
  }
}

export async function login({ username, password }, ip = '') {
  const name = (username || '').toLowerCase()
  throttle(`login:${ip}:${name}`)

  const { rows } = await query('select * from users where lower(username) = $1', [name])
  const user = rows[0]

  if (!user) {
    await hashPassword(password || 'x') // keep the timing similar
    throw Object.assign(new Error('Wrong username or password.'), { status: 401 })
  }
  if (!(await verifyPassword(password || '', user))) {
    throw Object.assign(new Error('Wrong username or password.'), { status: 401 })
  }
  if (user.suspended) {
    throw Object.assign(new Error('This account is suspended. Contact the administrator.'), { status: 403 })
  }

  const now = Date.now()
  await query('update users set last_login_at = $1 where id = $2', [now, user.id])

  const token = newToken()
  await query('insert into auth_sessions (token_hash, user_id, expires_at) values ($1, $2, $3)', [
    sha256(token), user.id, now + SESSION_TTL_MS,
  ])
  clearThrottle(`login:${ip}:${name}`)

  return { token, user: toUser({ ...user, last_login_at: now }) }
}

export async function userFromToken(token) {
  if (!token) return null
  const { rows } = await query(
    `select u.* from auth_sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > $2`,
    [sha256(token), Date.now()]
  )
  if (!rows.length) return null
  return toUser(rows[0])
}

export async function logout(token) {
  if (!token) return
  await query('delete from auth_sessions where token_hash = $1', [sha256(token)])
}

// ── password reset ──────────────────────────────────────────────────────────
export async function requestReset({ username }, origin, ip = '') {
  throttle(`reset:${ip}`, 5)
  const { rows } = await query('select * from users where lower(username) = $1', [(username || '').toLowerCase()])
  const user = rows[0]
  if (!user) return { delivered: 'none' }

  const token = newToken()
  await query('update users set reset_hash = $1, reset_expires = $2 where id = $3', [
    sha256(token), Date.now() + RESET_TTL_MS, user.id,
  ])

  const link = `${origin || ''}/?reset=${token}`
  if (await sendResetEmail(user, link)) return { delivered: 'email' }

  manualResets.set(user.username.toLowerCase(), { link, expiresAt: Date.now() + RESET_TTL_MS })
  log(`auth: reset link for "${user.username}" (email not configured): ${link}`)
  return { delivered: 'manual' }
}

export function pendingReset(username) {
  const entry = manualResets.get((username || '').toLowerCase())
  if (!entry || entry.expiresAt < Date.now()) return null
  return entry.link
}

export async function resetPassword({ token, password }, ip = '') {
  throttle(`reset-submit:${ip}`, 8)
  if (!token) throw Object.assign(new Error('This reset link is invalid.'), { status: 400 })
  if ((password || '').length < MIN_PASSWORD) {
    throw Object.assign(new Error(`Password must be at least ${MIN_PASSWORD} characters.`), { status: 400 })
  }

  const { rows } = await query(
    'select * from users where reset_hash = $1 and reset_expires > $2',
    [sha256(token), Date.now()]
  )
  const user = rows[0]
  if (!user) {
    throw Object.assign(new Error('This reset link has expired. Request a new one.'), { status: 400 })
  }

  const { salt, hash } = await hashPassword(password)
  await query('update users set salt = $1, hash = $2, reset_hash = null, reset_expires = null where id = $3', [
    salt, hash, user.id,
  ])
  // Every existing sign-in dies with the old password.
  await query('delete from auth_sessions where user_id = $1', [user.id])
  manualResets.delete(user.username.toLowerCase())

  log(`auth: password reset for "${user.username}"`)
  return toUser(user)
}

// ── account management ──────────────────────────────────────────────────────
export async function findUser(id) {
  const { rows } = await query('select * from users where id = $1', [id])
  return rows.length ? toUser(rows[0]) : null
}

export async function listUsers() {
  const { rows } = await query('select * from users order by created_at asc')
  return rows.map(toUser)
}

export const userCount = async () => (await query('select count(*)::int as c from users')).rows[0].c

export async function updateUser(id, patch) {
  const sets = []
  const values = []
  const add = (column, value) => {
    values.push(value)
    sets.push(`${column} = $${values.length}`)
  }

  if (patch.email !== undefined) add('email', String(patch.email).slice(0, 160))
  if (patch.role && ['admin', 'user'].includes(patch.role)) add('role', patch.role)
  if (patch.suspended !== undefined) add('suspended', Boolean(patch.suspended))
  if (patch.plan) add('plan', String(patch.plan))

  if (!sets.length) return findUser(id)

  values.push(id)
  const { rows } = await query(
    `update users set ${sets.join(', ')} where id = $${values.length} returning *`,
    values
  )
  if (!rows.length) throw Object.assign(new Error('Account not found.'), { status: 404 })
  return toUser(rows[0])
}

export async function changePassword(id, { current, next }, ip = '') {
  throttle(`password:${ip}`, 6)
  const { rows } = await query('select * from users where id = $1', [id])
  const user = rows[0]
  if (!user) throw Object.assign(new Error('Account not found.'), { status: 404 })
  if (!(await verifyPassword(current || '', user))) {
    throw Object.assign(new Error('Current password is wrong.'), { status: 401 })
  }
  if ((next || '').length < MIN_PASSWORD) {
    throw Object.assign(new Error(`Password must be at least ${MIN_PASSWORD} characters.`), { status: 400 })
  }

  const { salt, hash } = await hashPassword(next)
  await query('update users set salt = $1, hash = $2 where id = $3', [salt, hash, id])
  await query('delete from auth_sessions where user_id = $1', [id])
  return toUser(user)
}

export async function activeSessionCount(userId) {
  const { rows } = await query(
    'select count(*)::int as c from auth_sessions where user_id = $1 and expires_at > $2',
    [userId, Date.now()]
  )
  return rows[0].c
}

/** Housekeeping: drop expired sign-in rows. */
export async function pruneAuthSessions() {
  await query('delete from auth_sessions where expires_at < $1', [Date.now()])
}

// ── optional email delivery ─────────────────────────────────────────────────
async function sendResetEmail(user, link) {
  if (!user.email || !process.env.SMTP_HOST) return false
  try {
    const nodemailer = await import('nodemailer').catch(() => null)
    if (!nodemailer) return false
    const transport = nodemailer.default.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: String(process.env.SMTP_SECURE || '') === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
    await transport.sendMail({
      from: process.env.SMTP_FROM || 'no-reply@localhost',
      to: process.env.SMTP_TO || user.email,
      subject: 'Reset your password',
      text: `Use this link within 30 minutes to set a new password:\n\n${link}\n\nIf you did not ask for this, ignore the email.`,
    })
    return true
  } catch (err) {
    log('auth: could not send the reset email:', err?.message || err)
    return false
  }
}

export const authInternals = { MIN_PASSWORD, RESET_TTL_MS, SESSION_TTL_MS }
