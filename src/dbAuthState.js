import { BufferJSON, initAuthCreds } from 'mzazibaileys'
import { query } from './db.js'

/**
 * Baileys auth state stored in Postgres instead of a folder of JSON files.
 * `creds` is one row, every Signal key is its own row keyed `${type}-${id}`, so
 * a redeploy or a container restart cannot lose a pairing.
 */
export async function usePostgresAuthState(botId) {
  const read = async (key) => {
    const { rows } = await query('select value from wa_auth where bot_id = $1 and key = $2', [botId, key])
    if (!rows.length) return null
    return JSON.parse(JSON.stringify(rows[0].value), BufferJSON.reviver)
  }

  const write = async (key, value) => {
    const json = JSON.stringify(value, BufferJSON.replacer)
    await query(
      `insert into wa_auth (bot_id, key, value) values ($1, $2, $3::jsonb)
       on conflict (bot_id, key) do update set value = excluded.value`,
      [botId, key, json]
    )
  }

  const remove = async (key) => {
    await query('delete from wa_auth where bot_id = $1 and key = $2', [botId, key])
  }

  const creds = (await read('creds')) || initAuthCreds()

  const keys = {
    get: async (type, ids) => {
      const out = {}
      if (!ids.length) return out
      const names = ids.map((id) => `${type}-${id}`)
      const { rows } = await query(
        'select key, value from wa_auth where bot_id = $1 and key = any($2::text[])',
        [botId, names]
      )
      const byKey = new Map(rows.map((r) => [r.key, r.value]))
      for (const id of ids) {
        const raw = byKey.get(`${type}-${id}`)
        out[id] = raw === undefined ? undefined : JSON.parse(JSON.stringify(raw), BufferJSON.reviver)
      }
      return out
    },

    set: async (data) => {
      const deletions = []
      const upserts = []
      for (const [type, entries] of Object.entries(data)) {
        for (const [id, value] of Object.entries(entries || {})) {
          if (value === null || value === undefined) deletions.push(`${type}-${id}`)
          else upserts.push([`${type}-${id}`, JSON.stringify(value, BufferJSON.replacer)])
        }
      }
      if (deletions.length) {
        await query('delete from wa_auth where bot_id = $1 and key = any($2::text[])', [botId, deletions])
      }
      for (const [key, json] of upserts) {
        await query(
          `insert into wa_auth (bot_id, key, value) values ($1, $2, $3::jsonb)
           on conflict (bot_id, key) do update set value = excluded.value`,
          [botId, key, json]
        )
      }
    },
  }

  return {
    state: { creds, keys },
    saveCreds: () => write('creds', creds),
    /** Used when a bot is deleted: drop every credential row with it. */
    clear: async () => query('delete from wa_auth where bot_id = $1', [botId]),
  }
}
