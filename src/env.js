// Must be imported before 'mzazibaileys' anywhere in the process: the fork reads
// these at module load / socket creation time.
import 'dotenv/config'

const defaults = {
  MZAZI_BANNER: '0',
  // A bot should not make your account join a group or follow a channel.
  MZAZI_AUTO_JOIN_GROUP: '',
  MZAZI_AUTO_FOLLOW_CHANNEL: '',
}

for (const [key, value] of Object.entries(defaults)) {
  if (process.env[key] === undefined) process.env[key] = value
}
