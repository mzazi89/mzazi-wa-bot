import { BufferJSON, initAuthCreds } from 'mzazibaileys'
import { query } from './db.js'

/**
 * Baileys auth state stored in Postgres instead of a folder of JSON files.
 *
 * Every Signal operation asks for keys, and each ask used to be a database round
 * trip. Over a slow link (app in Singapore, database in Ohio) that made sending a
 * message take minutes, because a decrypt burst is dozens of lookups. Keys are
 * therefore cached in memory for the life of the socket, reads are batched into
 * one query per key type, and writes go out as a single statement per call.
 */
const CACHE_TTL_MS = 30 * 60 * 1000

export async function usePostgresAuthState(botId) {
  const cache = new Map() // `${type}-${id}` -> { value, at }

  const cacheGet = (name) => {
    const hit = cache.get(name)
    if (!hit) return undefined
    if (Date.now() - hit.at > CACHE_TTL_MS) {
      cache.delete(name)
      return undefined
    }
    return hit.value
  }
  const cacheSet = (name, value) => cache.set(name, { value, at: Date.now() })

  const decode = (raw) => JSON.parse(JSON.stringify(raw), BufferJSON.reviver)
  const encode = (value) => JSON.stringify(value, BufferJSON.replacer)

  const readCreds = async () => {
    const { rows } = await query('select value from wa_auth where bot_id = $1 and key = $2', [botId, 'creds'])
    return rows.length ? decode(rows[0].value) : null
  }

  const writeCreds = async (value) => {
    await query(
      `insert into wa_auth (bot_id, key, value) values ($1, 'creds', $2::jsonb)
       on conflict (bot_id, key) do update set value = excluded.value`,
      [botId, encode(value)]
    )
  }

  const creds = (await readCreds()) || initAuthCreds()

  const keys = {
    /** One query for the whole batch, then everything is served from cache. */
    get: async (type, ids) => {
      const out = {}
      const missing = []

      for (const id of ids) {
        const name = `${type}-${id}`
        if (cache.has(name)) out[id] = cacheGet(name)
        else missing.push(id)
      }

      if (missing.length) {
        const names = missing.map((id) => `${type}-${id}`)
        const { rows } = await query(
          'select key, value from wa_auth where bot_id = $1 and key = any($2::text[])',
          [botId, names]
        )
        const byKey = new Map(rows.map((r) => [r.key, decode(r.value)]))
        for (const id of missing) {
          const value = byKey.get(`${type}-${id}`)
          cacheSet(`${type}-${id}`, value)
          out[id] = value
        }
      }

      return out
    },

    /** One statement for all upserts, one for all deletions. */
    set: async (data) => {
      const upserts = []
      const deletions = []

      for (const [type, entries] of Object.entries(data)) {
        for (const [id, value] of Object.entries(entries || {})) {
          const name = `${type}-${id}`
          if (value === null || value === undefined) {
            deletions.push(name)
            cache.delete(name)
          } else {
            upserts.push([name, encode(value)])
            cacheSet(name, value)
          }
        }
      }

      if (deletions.length) {
        await query('delete from wa_auth where bot_id = $1 and key = any($2::text[])', [botId, deletions])
      }

      if (upserts.length) {
        await query(
          `insert into wa_auth (bot_id, key, value)
           select $1, u.key, u.value::jsonb from unnest($2::text[], $3::text[]) as u(key, value)
           on conflict (bot_id, key) do update set value = excluded.value`,
          [botId, upserts.map(([k]) => k), upserts.map(([, v]) => v)]
        )
      }
    },
  }

  return {
    state: { creds, keys },
    saveCreds: () => writeCreds(creds),
    clear: async () => {
      cache.clear()
      await query('delete from wa_auth where bot_id = $1', [botId])
    },
  }
}
