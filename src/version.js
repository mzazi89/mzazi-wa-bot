import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fetchLatestBaileysVersion } from 'mzazibaileys'
import { config } from './config.js'
import { log } from './logger.js'

const TTL_MS = 12 * 60 * 60 * 1000
const file = () => path.join(config.dataDir, 'wa-version.json')

/**
 * `fetchLatestBaileysVersion()` is an HTTP request to WhatsApp. Running it on
 * every (re)connect adds seconds — or a long timeout — to a cold start, which is
 * exactly when a reply matters most. Cache it and fall back to the version the
 * library ships with.
 */
export async function getWaVersion() {
  try {
    const cached = JSON.parse(await readFile(file(), 'utf8'))
    if (Date.now() - cached.at < TTL_MS && Array.isArray(cached.version)) {
      return { version: cached.version, cached: true }
    }
  } catch {
    /* no cache yet */
  }

  try {
    const { version } = await fetchLatestBaileysVersion()
    await mkdir(path.dirname(file()), { recursive: true }).catch(() => {})
    await writeFile(file(), JSON.stringify({ version, at: Date.now() })).catch(() => {})
    return { version, cached: false }
  } catch (err) {
    log('version fetch failed, using the bundled default:', err?.message || err)
    return { version: undefined, cached: false }
  }
}
