/**
 * Web entry point: dashboard + pairing page on $PORT.
 * This is the command Render runs (`node server.js`).
 */
import './src/env.js'

const { startServer } = await import('./src/server.js')
await startServer()
