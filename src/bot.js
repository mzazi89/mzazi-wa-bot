/**
 * CLI entry point: one bot in the terminal, no web server.
 * The bot row and its WhatsApp credentials live in Postgres, exactly like the
 * web app, so pairing once is enough for both.
 */
import { initDb, query, closeDb } from './db.js'
import { Session } from './session.js'
import { config } from './config.js'
import { log } from './logger.js'
import { humanUptime } from './utils.js'

const BOT_ID = process.env.CLI_BOT_ID || 'cli'
const HEARTBEAT_MS = Math.max(1, Number(process.env.HEARTBEAT_MINUTES || 5)) * 60_000

await initDb()

const existing = await query('select count(*)::int as c from wa_auth where bot_id = $1 and key = $2', [BOT_ID, 'creds'])
const registered = existing.rows[0].c > 0

if (!registered && !config.phoneNumber) {
  log('PHONE_NUMBER is required to log in with a pairing code.')
  log('Add it to .env — digits only, including the country code, e.g. PHONE_NUMBER=254712345678')
  process.exit(1)
}

await query(
  `insert into bots (id, owner_id, name, phone, created_at) values ($1, null, $2, $3, $4)
   on conflict (id) do update set name = excluded.name, phone = excluded.phone`,
  [BOT_ID, config.botName, config.phoneNumber || 'cli', Date.now()]
)

const session = new Session({
  id: BOT_ID,
  name: config.botName,
  phoneNumber: config.phoneNumber,
  dataDir: config.dataDir,
  owner: null,
})

const watchdog = setInterval(() => session.check(), 15_000)
const heartbeat = setInterval(() => {
  const up = session.connectedAt ? humanUptime((Date.now() - session.connectedAt) / 1000) : 'not connected'
  log(`heartbeat — up ${up}, status ${session.status}`)
}, HEARTBEAT_MS)

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    log(`${signal} received — shutting down`)
    clearInterval(watchdog)
    clearInterval(heartbeat)
    await session.stop()
    await closeDb()
    process.exit(0)
  })
}

log(`${config.botName} starting — bot id "${BOT_ID}"`)
await session.start()
