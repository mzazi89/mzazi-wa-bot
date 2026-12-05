import path from 'node:path'

const bool = (value, fallback = false) => {
  if (value === undefined) return fallback
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase())
}

export const config = {
  botName: process.env.BOT_NAME || 'Mzazi Bot',

  // Web dashboard / pairing page
  port: Number(process.env.PORT || 3000),
  // Auth: accounts live in DATA_DIR/users.json. The first signup is always
  // allowed; after that ALLOW_SIGNUP=false closes registration.
  allowSignup: String(process.env.ALLOW_SIGNUP ?? 'true').toLowerCase() !== 'false',

  // Optional: lets the owner read a password-reset link when SMTP is not set up.
  adminToken: process.env.ADMIN_TOKEN || '',

  // Accounts, bots, WhatsApp credentials and settings all live in Postgres.
  databaseUrl: process.env.DATABASE_URL || '',

  // Only used for the per-bot lock file; credentials are in the database.
  dataDir: path.resolve(process.env.DATA_DIR || 'data'),

  // Command prefix. Use '' to let the bot answer every private message.
  prefix: process.env.PREFIX ?? '.',

  // Where the WhatsApp credentials are stored. Keep this out of git.
  sessionDir: path.resolve(process.env.SESSION_DIR || 'session'),

  // Login: pairing code only. This is the number the code is generated for.
  // Digits only, with the country code, no + or spaces — e.g. 254712345678.
  phoneNumber: (process.env.PHONE_NUMBER || '').replace(/[^0-9]/g, ''),

  // Optional custom 8-char pairing code (letters + numbers).
  // Empty -> the fork's branded default, "MZAZIBOT".
  pairingCode: process.env.PAIRING_CODE || '',

  // Mark incoming messages as read. Sent in the background, never awaited.
  readMessages: bool(process.env.READ_MESSAGES, true),

  // "typing…" presence updates. Each one is an extra round trip to WhatsApp, so
  // it is off by default — turn it on only if you want the indicator.
  sendPresence: bool(process.env.SEND_PRESENCE, false),

  // Group metadata cache lifetime (ms). Without this, every group reply pays for
  // a groupMetadata fetch before the message can be encrypted.
  groupCacheTtlMs: Number(process.env.GROUP_CACHE_TTL_MS || 300_000),

  // Ignore messages sent in groups unless the bot is mentioned or prefixed.
  logLevel: process.env.LOG_LEVEL || 'warn',
}
