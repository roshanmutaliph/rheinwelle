#!/bin/bash
# Doppelklick auf dem Mac startet die App und öffnet den Browser.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js fehlt. Bitte von https://nodejs.org die LTS-Version (22 oder neuer) installieren."
  read -n 1 -s -r -p "Taste drücken zum Schließen …"
  exit 1
fi
( sleep 2; open "http://localhost:8080" ) &
node server.js
