import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from './config.js'

/** Minimal JSON document store: one file per collection under DATA_DIR. */
export function collection(name, fallback = []) {
  const file = () => path.join(config.dataDir, `${name}.json`)
  let cache = null

  async function read() {
    if (cache) return cache
    try {
      cache = JSON.parse(await readFile(file(), 'utf8'))
    } catch {
      cache = structuredClone(fallback)
    }
    return cache
  }

  async function write(value) {
    cache = value
    await mkdir(config.dataDir, { recursive: true })
    await writeFile(file(), JSON.stringify(value, null, 2))
    return value
  }

  return {
    all: () => read(),
    async set(value) {
      return write(value)
    },
    async push(item) {
      const list = await read()
      list.push(item)
      await write(list)
      return item
    },
    async update(predicate, patch) {
      const list = await read()
      const next = list.map((item) => (predicate(item) ? { ...item, ...patch } : item))
      await write(next)
      return next.find(predicate)
    },
    async remove(predicate) {
      const list = await read()
      await write(list.filter((item) => !predicate(item)))
    },
  }
}

/** Single JSON object (settings, counters). */
export function document(name, defaults = {}) {
  const file = () => path.join(config.dataDir, `${name}.json`)
  let cache = null

  async function read() {
    if (cache) return cache
    try {
      cache = { ...defaults, ...JSON.parse(await readFile(file(), 'utf8')) }
    } catch {
      cache = structuredClone(defaults)
    }
    return cache
  }

  return {
    get: read,
    async set(patch) {
      const next = { ...(await read()), ...patch }
      cache = next
      await mkdir(config.dataDir, { recursive: true })
      await writeFile(file(), JSON.stringify(next, null, 2))
      return next
    },
  }
}
