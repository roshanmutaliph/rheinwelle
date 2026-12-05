#!/bin/bash
# Rheinwelle – Einrichtung als Server auf einem Mac
#
# Aufruf im Terminal (einmal kopieren, einfügen, Enter):
#   curl -fsSL https://raw.githubusercontent.com/roshanmutaliph/rheinwelle/main/mac/einrichten.sh | bash
#
# Was passiert:
#   1. Node.js wird in ~/Rheinwelle/node abgelegt (ohne Admin-Rechte, nichts wird systemweit installiert)
#   2. Die App wird von GitHub nach ~/Rheinwelle/app geladen
#   3. Daten-Ordner: Google Drive → „Meine Ablage/Rheinwelle“ (sonst ~/Rheinwelle/daten)
#   4. Hintergrunddienst: startet beim Anmelden von selbst, startet nach Absturz neu
#      und hält den Mac am Netzteil wach (caffeinate)
# Erneut ausführen = Update. Eure Daten bleiben dabei erhalten.

set -euo pipefail

# Alles in einer Funktion: bash liest so das ganze Skript, bevor es losläuft
# (wichtig beim Aufruf über „curl … | bash“).
main() {
REPO="roshanmutaliph/rheinwelle"
BASE="$HOME/Rheinwelle"
LABEL="de.rheinwelle.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PORT=8080
NODE_MAJOR=22

blau() { printf "\n\033[1;36m%s\033[0m\n" "$*"; }
ok()   { printf "  \033[32m✓\033[0m %s\n" "$*"; }
warn() { printf "  \033[33m!\033[0m %s\n" "$*"; }
fehler() { printf "\n\033[31m✗ %s\033[0m\n" "$*"; exit 1; }

[ "$(uname)" = "Darwin" ] || fehler "Dieses Skript ist für macOS."
mkdir -p "$BASE" "$BASE/logs"

# ---------------------------------------------------------------- 1. Node.js
blau "1/4  Node.js"
NODE=""
if command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge "$NODE_MAJOR" ]; then
  NODE="$(command -v node)"
  ok "vorhanden: $NODE ($(node -v))"
elif [ -x "$BASE/node/bin/node" ] && [ "$("$BASE/node/bin/node" -p 'process.versions.node.split(".")[0]')" -ge "$NODE_MAJOR" ]; then
  NODE="$BASE/node/bin/node"
  ok "vorhanden: $("$NODE" -v)"
else
  case "$(uname -m)" in
    arm64) ARCH=arm64 ;;
    *) ARCH=x64 ;;
  esac
  SUMS="$(curl -fsSL "https://nodejs.org/dist/latest-v${NODE_MAJOR}.x/SHASUMS256.txt")" || fehler "nodejs.org nicht erreichbar – Internetverbindung prüfen."
  FILE="$(printf '%s\n' "$SUMS" | awk -v a="darwin-$ARCH.tar.gz" '$2 ~ a"$" {print $2; exit}')"
  SHA="$(printf '%s\n' "$SUMS" | awk -v f="$FILE" '$2 == f {print $1}')"
  [ -n "$FILE" ] || fehler "Passende Node.js-Version nicht gefunden."
  TMP="$(mktemp -d)"
  echo "  lade $FILE …"
  curl -fsSL -o "$TMP/$FILE" "https://nodejs.org/dist/latest-v${NODE_MAJOR}.x/$FILE"
  echo "$SHA  $TMP/$FILE" | shasum -a 256 -c - >/dev/null || fehler "Prüfsumme von Node.js stimmt nicht – Download abgebrochen."
  rm -rf "$BASE/node" && mkdir -p "$BASE/node"
  tar -xzf "$TMP/$FILE" -C "$BASE/node" --strip-components 1
  rm -rf "$TMP"
  NODE="$BASE/node/bin/node"
  ok "installiert: $("$NODE" -v) in ~/Rheinwelle/node"
fi

# ---------------------------------------------------------------- 2. App
blau "2/4  App von GitHub laden"
TMP="$(mktemp -d)"
curl -fsSL "https://github.com/$REPO/archive/refs/heads/main.tar.gz" | tar -xz -C "$TMP" || fehler "GitHub nicht erreichbar."
rm -rf "$BASE/app.alt" && { [ -d "$BASE/app" ] && mv "$BASE/app" "$BASE/app.alt" || true; }
mv "$TMP"/*-main "$BASE/app"
rm -rf "$TMP" "$BASE/app.alt"
ok "Version $("$NODE" -p "require('$BASE/app/package.json').version") in ~/Rheinwelle/app"

# ---------------------------------------------------------------- 3. Daten-Ordner
blau "3/4  Daten-Ordner"
LOCAL_DATA="$BASE/daten"
DATA="$LOCAL_DATA"
DRIVE=""
for d in "$HOME"/Library/CloudStorage/GoogleDrive-*; do
  [ -d "$d" ] || continue
  for sub in "Meine Ablage" "My Drive"; do
    if [ -d "$d/$sub" ]; then DRIVE="$d/$sub"; break 2; fi
  done
done
if [ -n "$DRIVE" ]; then
  DATA="$DRIVE/Rheinwelle"
  mkdir -p "$DATA"
  # Daten aus einer früheren Einrichtung ohne Drive übernehmen (nichts überschreiben)
  if [ -d "$LOCAL_DATA" ]; then
    for f in "$LOCAL_DATA"/*; do [ -e "$f" ] && [ ! -e "$DATA/$(basename "$f")" ] && cp -p "$f" "$DATA/"; done
  fi
  ok "Google Drive: ${DATA/#$HOME/~}"
else
  mkdir -p "$DATA"
  warn "Google Drive für Desktop nicht gefunden – Daten liegen erst einmal in ~/Rheinwelle/daten."
  warn "Drive installieren (google.com/drive/download), anmelden, dann dieses Skript noch einmal ausführen."
fi

# ---------------------------------------------------------------- 4. Hintergrunddienst
blau "4/4  Hintergrunddienst einrichten"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-s</string>
    <string>$NODE</string>
    <string>$BASE/app/server.js</string>
  </array>
  <key>WorkingDirectory</key><string>$BASE/app</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>DATA_DIR</key><string>$DATA</string>
    <key>FALLBACK_DATA_DIR</key><string>$LOCAL_DATA</string>
    <key>PORT</key><string>$PORT</string>
    <key>AIS_PROVIDER</key><string>openwaters</string>
    <key>TZ</key><string>Europe/Berlin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$BASE/logs/server.log</string>
  <key>StandardErrorPath</key><string>$BASE/logs/server.log</string>
</dict>
</plist>
PLISTEOF
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
sleep 1
launchctl bootstrap "gui/$(id -u)" "$PLIST"
ok "Dienst gestartet (startet bei jeder Anmeldung von selbst)"

# Abkürzung auf dem Schreibtisch für spätere Updates
cat > "$HOME/Desktop/Rheinwelle aktualisieren.command" <<'CMDEOF'
#!/bin/bash
curl -fsSL https://raw.githubusercontent.com/roshanmutaliph/rheinwelle/main/mac/einrichten.sh | bash
CMDEOF
chmod +x "$HOME/Desktop/Rheinwelle aktualisieren.command"

# ---------------------------------------------------------------- Prüfen
printf "\n  warte auf den Server "
HEALTH=""
for i in $(seq 1 30); do
  HEALTH="$(curl -fsS "http://localhost:$PORT/api/health" 2>/dev/null || true)"
  [ -n "$HEALTH" ] && break
  printf "."; sleep 1
done
echo
[ -n "$HEALTH" ] || fehler "Server antwortet nicht. Protokoll: ~/Rheinwelle/logs/server.log"
ok "Server läuft"
if printf '%s' "$HEALTH" | grep -q '"dataWarning":"'; then
  warn "macOS lässt den Dienst nicht in Google Drive schreiben. Die Daten liegen vorerst in ~/Rheinwelle/daten."
  warn "Abhilfe: Systemeinstellungen → Datenschutz & Sicherheit → Festplattenvollzugriff → „+“ →"
  warn "  ⌘⇧G drücken, $NODE eingeben, hinzufügen. Danach dieses Skript noch einmal ausführen."
fi

# ---------------------------------------------------------------- Ruhezustand
echo
echo "  Der Dienst hält den Mac wach, solange er am Netzteil hängt."
echo "  Zusätzlich kann der Mac nach einem Stromausfall automatisch wieder starten."
printf "  Das einstellen? Dafür fragt macOS nach deinem Mac-Passwort. (j/n) "
ANS="n"
read -r ANS </dev/tty || true
if [ "$ANS" = "j" ] || [ "$ANS" = "J" ]; then
  sudo pmset -c sleep 0 disksleep 0 autorestart 1 womp 1 && ok "Ruhezustand am Netzteil aus, Neustart nach Stromausfall an"
fi

HOST="$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
blau "Fertig 🎉"
echo "  Auf diesem Mac:        http://localhost:$PORT"
echo "  Im selben WLAN:        http://$HOST.local:$PORT"
echo "  Daten:                 ${DATA/#$HOME/~}"
echo "  Protokoll:             ~/Rheinwelle/logs/server.log"
echo "  Update:                „Rheinwelle aktualisieren“ auf dem Schreibtisch doppelklicken"
echo
echo "  Wichtig: Netzteil dranlassen und den Deckel offen lassen (der Bildschirm darf ausgehen)."
echo "  Damit der Dienst nach einem Neustart von selbst läuft, muss dein Benutzer angemeldet sein:"
echo "  Systemeinstellungen → Benutzer:innen & Gruppen → Automatisch anmelden."
open "http://localhost:$PORT" >/dev/null 2>&1 || true
}

main "$@"
