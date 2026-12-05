import pino from 'pino'
import { Writable } from 'node:stream'
import { config } from './config.js'

/**
 * Everything this process says — our own lines and the library's pino output —
 * is also kept in a ring buffer. Without it, diagnosing a silent socket means
 * guessing, because the host's log viewer is not always reachable.
 */
const buffer = []
const MAX = 400

const push = (line) => {
  buffer.push(line)
  if (buffer.length > MAX) buffer.shift()
}

export const recentLogs = (limit = 150) => buffer.slice(-limit)

export const logger = pino(
  { level: config.logLevel },
  new Writable({
    write(chunk, _enc, cb) {
      push(String(chunk).trimEnd())
      cb()
    },
  })
)

export const stamp = () => new Date().toISOString().slice(11, 19)

export function log(...args) {
  const line = `[${stamp()}] ${args
    .map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a) } catch { return String(a) } })()))
    .join(' ')}`
  push(line)
  console.log(line)
}
