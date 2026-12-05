/**
 * CLI entry point: one session, no web server.
 * Command: npm run start:cli
 */
import './src/env.js'

await import('./src/bot.js')
