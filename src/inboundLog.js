/**
 * Ring buffer of the last inbound events, exposed at /api/diagnostics.
 * Without it, "the bot ignored my message" is invisible: you cannot tell a
 * message that never arrived from one that arrived and was filtered out.
 */
const MAX = 30
const events = []

export function recordInbound(event) {
  events.push({ at: Date.now(), ...event })
  if (events.length > MAX) events.shift()
}

export function recentInbound() {
  return [...events].reverse()
}
