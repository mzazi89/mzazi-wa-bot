import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { log } from '../logger.js'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * Loads every .js file in src/commands.
 * Each file must export default { name, aliases?, description, run() }.
 */
export async function loadCommands() {
  const registry = new Map()
  const files = (await readdir(here)).filter((f) => f.endsWith('.js') && f !== 'index.js')

  for (const file of files) {
    const mod = await import(pathToFileURL(path.join(here, file)).href)
    const command = mod.default

    if (!command?.name || typeof command.run !== 'function') {
      log(`skipping ${file}: missing default export { name, run }`)
      continue
    }

    for (const key of [command.name, ...(command.aliases || [])]) {
      if (registry.has(key)) log(`warning: command "${key}" is registered twice (${file})`)
      registry.set(key.toLowerCase(), command)
    }
  }

  return registry
}
