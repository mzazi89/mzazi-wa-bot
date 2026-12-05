#!/usr/bin/env bash
# Keeps the bot running: restarts it whenever the node process exits.
# Exit code 3 means "logged out" (see src/bot.js) — stop instead of looping.
set -u
cd "$(dirname "$0")/.."

while true; do
  echo "[supervisor] $(date '+%H:%M:%S') starting bot"
  node index.js >> bot.log 2>&1
  code=$?

  if [ "$code" -eq 3 ]; then
    echo "[supervisor] device was logged out — re-pair before starting again. Stopping."
    exit 3
  fi

  echo "[supervisor] bot exited with code $code — restarting in 5s"
  sleep 5
done
