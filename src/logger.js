import pino from 'pino'
import { config } from './config.js'

export const logger = pino({ level: config.logLevel })

export const stamp = () => new Date().toISOString().slice(11, 19)

export function log(...args) {
  console.log(`[${stamp()}]`, ...args)
}
