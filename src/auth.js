import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from './config.js'
import { log } from './logger.js'

const scrypt = promisify(scryptCb)

const USERS_FILE = 'users.json'
const SESSIONS_FILE = 'auth-sessions.json'
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
const RESET_TTL_MS = 30 * 60 * 1000 // 30 minutes
const MIN_PASSWORD = 8

const usersFile = () => path.join(config.dataDir, USERS_FILE)
const sessionsFile = () => path.join(config.dataDir, SESSIONS_FILE)

/** id -> user record */
const users = new Map()
/** tokenHash -> { userId, expiresAt } */
const sessions = new Map()
/** username -> plaintext reset link, only when email delivery is not configured */
const manualResets = new Map()
/** brute-force guard: key -> { count, blockedUntil } */
const attempts = new Map()

export const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const newToken = () => randomBytes(32).toString('base64url')

// ── storage ─────────────────────────────────────────────────────────────────
async function persistUsers() {
  await mkdir(config.dataDir, { recursive: true })
  await writeFile(usersFile(), JSON.stringify([...users.values()], null, 2))
}

async function persistSessions() {
  await mkdir(config.dataDir, { recursive: true })
  await writeFile(sessionsFile(), JSON.stringify([...sessions], null, 2))
}

export async function loadAuth() {
  try {
    for (const user of JSON.parse(await readFile(usersFile(), 'utf8'))) users.set(user.id, user)
  } catch {
    /* first run */
  }
  try {
    const now = Date.now()
    for (const [hash, record] of JSON.parse(await readFile(sessionsFile(), 'utf8'))) {
      if (record.expiresAt > now) sessions.set(hash, record)
    }
  } catch {
    /* first run */
  }
  log(`auth: ${users.size} account(s), ${sessions.size} active session(s)`)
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

// ── validation ──────────────────────────────────────────────────────────────
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/

function validate({ username, password }) {
  if (!USERNAME_RE.test(username || '')) {
    throw Object.assign(new Error('Username must be 3–32 characters: letters, numbers, dot, dash or underscore.'), { status: 400 })
  }
  if ((password || '').length < MIN_PASSWORD) {
    throw Object.assign(new Error(`Password must be at least ${MIN_PASSWORD} characters.`), { status: 400 })
  }
}

const publicUser = (u) => ({
  id: u.id,
  username: u.username,
  email: u.email || null,
  role: u.role || 'user',
  plan: u.plan || 'free',
  suspended: Boolean(u.suspended),
  createdAt: u.createdAt,
  lastLoginAt: u.lastLoginAt || null,
})

// ── rate limiting ───────────────────────────────────────────────────────────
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

// ── accounts ────────────────────────────────────────────────────────────────
export async function signup({ username, password, email }, ip = '') {
  throttle(`signup:${ip}`, 5)
  validate({ username, password })

  const name = username.toLowerCase()
  if ([...users.values()].some((u) => u.username.toLowerCase() === name)) {
    throw Object.assign(new Error('That username is taken.'), { status: 409 })
  }

  const { salt, hash } = await hashPassword(password)
  const user = {
    id: randomBytes(8).toString('hex'),
    username,
    email: email || '',
    salt,
    hash,
    // Whoever registers first owns the instance.
    role: users.size === 0 ? 'admin' : 'user',
    plan: 'free',
    suspended: false,
    createdAt: Date.now(),
    lastLoginAt: null,
  }
  users.set(user.id, user)
  await persistUsers()
  log(`auth: account created "${user.username}"`)
  return publicUser(user)
}

export async function login({ username, password }, ip = '') {
  const name = (username || '').toLowerCase()
  throttle(`login:${ip}:${name}`)

  const user = [...users.values()].find((u) => u.username.toLowerCase() === name)
  // Same message and similar timing whether the account exists or not.
  if (!user) {
    await hashPassword(password || 'x')
    throw Object.assign(new Error('Wrong username or password.'), { status: 401 })
  }
  if (!(await verifyPassword(password || '', user))) {
    throw Object.assign(new Error('Wrong username or password.'), { status: 401 })
  }
  if (user.suspended) {
    throw Object.assign(new Error('This account is suspended. Contact the administrator.'), { status: 403 })
  }

  user.lastLoginAt = Date.now()
  await persistUsers()
  clearThrottle(`login:${ip}:${name}`)

  const token = newToken()
  sessions.set(sha256(token), { userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS })
  await persistSessions()
  return { token, user: publicUser(user) }
}

export function userFromToken(token) {
  if (!token) return null
  const record = sessions.get(sha256(token))
  if (!record) return null
  if (record.expiresAt < Date.now()) {
    sessions.delete(sha256(token))
    return null
  }
  const user = users.get(record.userId)
  return user ? publicUser(user) : null
}

export async function logout(token) {
  if (!token) return
  sessions.delete(sha256(token))
  await persistSessions()
}

// ── password reset ──────────────────────────────────────────────────────────
/**
 * Always resolves, whether or not the account exists, so the endpoint cannot be
 * used to discover usernames.
 */
export async function requestReset({ username }, origin, ip = '') {
  throttle(`reset:${ip}`, 5)
  const user = [...users.values()].find((u) => u.username.toLowerCase() === (username || '').toLowerCase())
  if (!user) return { delivered: 'none' }

  const token = newToken()
  user.resetHash = sha256(token)
  user.resetExpires = Date.now() + RESET_TTL_MS
  await persistUsers()

  const link = `${origin || ''}/?reset=${token}`

  if (await sendResetEmail(user, link)) return { delivered: 'email' }

  // No SMTP configured: keep the link for the admin endpoint instead.
  manualResets.set(user.username.toLowerCase(), { link, expiresAt: user.resetExpires })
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

  const hash = sha256(token)
  const user = [...users.values()].find((u) => u.resetHash && u.resetHash === hash)
  if (!user || !user.resetExpires || user.resetExpires < Date.now()) {
    throw Object.assign(new Error('This reset link has expired. Request a new one.'), { status: 400 })
  }

  const { salt, hash: newHash } = await hashPassword(password)
  user.salt = salt
  user.hash = newHash
  delete user.resetHash
  delete user.resetExpires
  await persistUsers()

  // Every existing session dies with the old password.
  for (const [key, record] of sessions) if (record.userId === user.id) sessions.delete(key)
  await persistSessions()
  manualResets.delete(user.username.toLowerCase())

  log(`auth: password reset for "${user.username}"`)
  return publicUser(user)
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
      to: user.email,
      subject: 'Reset your password',
      text: `Use this link within 30 minutes to set a new password:\n\n${link}\n\nIf you did not ask for this, ignore the email.`,
    })
    return true
  } catch (err) {
    log('auth: could not send the reset email:', err?.message || err)
    return false
  }
}

export const userCount = () => users.size

// ── account management (profile, security, admin) ───────────────────────────
export function findUser(id) {
  const user = users.get(id)
  return user ? publicUser(user) : null
}

export function listUsers() {
  return [...users.values()].map(publicUser).sort((a, b) => a.createdAt - b.createdAt)
}

export async function updateUser(id, patch) {
  const user = users.get(id)
  if (!user) throw Object.assign(new Error('Account not found.'), { status: 404 })
  if (patch.email !== undefined) user.email = String(patch.email).slice(0, 160)
  if (patch.role && ['admin', 'user'].includes(patch.role)) user.role = patch.role
  if (patch.suspended !== undefined) user.suspended = Boolean(patch.suspended)
  if (patch.plan) user.plan = patch.plan
  await persistUsers()
  return publicUser(user)
}

export async function changePassword(id, { current, next }, ip = '') {
  throttle(`password:${ip}`, 6)
  const user = users.get(id)
  if (!user) throw Object.assign(new Error('Account not found.'), { status: 404 })
  if (!(await verifyPassword(current || '', user))) {
    throw Object.assign(new Error('Current password is wrong.'), { status: 401 })
  }
  if ((next || '').length < MIN_PASSWORD) {
    throw Object.assign(new Error(`Password must be at least ${MIN_PASSWORD} characters.`), { status: 400 })
  }
  const { salt, hash } = await hashPassword(next)
  user.salt = salt
  user.hash = hash
  await persistUsers()

  // Keep the caller signed in, drop every other device.
  for (const [key, record] of sessions) if (record.userId === user.id) sessions.delete(key)
  await persistSessions()
  return publicUser(user)
}

export function activeSessionCount(userId) {
  return [...sessions.values()].filter((s) => s.userId === userId).length
}

export const authInternals = { MIN_PASSWORD, RESET_TTL_MS, SESSION_TTL_MS }
