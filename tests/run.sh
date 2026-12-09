#!/usr/bin/env bash
# Standard-Testlauf in Headless-Chrome:
#   tests/synthetic.html    Analyse-Pipeline, Metriken, Bewertung, manuelle Korrektur
#   tests/layout-test.html  Tabellen/Diagramme bei 400 px (Handy) und 960 px, Canvas-Grenzen
#   tests/m5-smoke.html     App lädt ohne Fehler, Standbild-Editor mit Pointer-/Tastatur-Ereignissen
#   tests/m7-flow.html      echte App: Video (im Speicher erzeugt) + Replay-Landmarken → Analyse → Speichern → Neuladen → Liste
# Aufruf (Git Bash, aus beliebigem Ordner):  bash tests/run.sh
# Optional: PORT=8766 bash tests/run.sh
# Optional nur bestimmte Testseite(n) (Pfad relativ zum Projektordner, z. B. eine Kopie im scratchpad):
#   bash tests/run.sh scratchpad/synthetic-fail.html
# Exit-Code 0 = alle Prüfungen aller Seiten bestanden, sonst 1.

set -u

# Projektordner = Ordner über diesem Skript
PROJECT="$(cd "$(dirname "$0")/.." && pwd)"
if [ $# -gt 0 ]; then PAGES=("$@"); else PAGES=(tests/synthetic.html tests/layout-test.html tests/m5-smoke.html tests/m7-flow.html); fi
PORT="${PORT:-8765}"
SCRATCH="$PROJECT/scratchpad"          # steht in .gitignore
PROFILE="$SCRATCH/chrome-test-profile" # eigenes Chrome-Profil nur für Tests
DUMP="$SCRATCH/synthetic-dom.html"

CHROME="/c/Program Files/Google/Chrome/Application/chrome.exe"
[ -x "$CHROME" ] || CHROME="/c/Program Files (x86)/Google/Chrome/Application/chrome.exe"
[ -x "$CHROME" ] || CHROME="$LOCALAPPDATA/Google/Chrome/Application/chrome.exe"
if [ ! -x "$CHROME" ]; then
  echo "Chrome nicht gefunden." >&2
  exit 1
fi

mkdir -p "$SCRATCH"
# HTTP-Cache des Test-Profils leeren: Sonst lädt Chrome evtl. alte JS/CSS-Dateien
# (http.server sendet Last-Modified, lange unveränderte Dateien gelten dann als „frisch“).
rm -rf "$PROFILE/Default/Cache" "$PROFILE/Default/Code Cache"
SERVER_PID=""

# Aufräumen – läuft auch bei Fehler oder Strg+C
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null
    wait "$SERVER_PID" 2>/dev/null
  fi
  # Nur die Test-Chrome-Instanz beenden: Filter auf den Profilpfad im scratchpad.
  # Der normal genutzte Chrome hat diesen Pfad nicht in der Kommandozeile.
  local filter
  filter="$(cygpath -w "$PROFILE")"
  powershell.exe -NoProfile -NonInteractive -Command "
    Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" |
      Where-Object { \$_.CommandLine -like '*scratchpad*' -and \$_.CommandLine -like '*$filter*' } |
      ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }
  " 2>/dev/null
}
trap cleanup EXIT

# Port schon belegt? Dann nicht starten (sonst testet man evtl. einen fremden Server)
if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "Port $PORT ist schon belegt. Anderen Port wählen: PORT=8766 bash tests/run.sh" >&2
  exit 1
fi

# 1) Server nur an 127.0.0.1 binden
python -m http.server "$PORT" --bind 127.0.0.1 --directory "$(cygpath -w "$PROJECT")" >/dev/null 2>&1 &
SERVER_PID=$!

# Warten, bis der Server antwortet (max. ~10 s)
for _ in $(seq 1 50); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
  sleep 0.2
done

# 2) Jede Testseite in Headless-Chrome (eigenes Profil), DOM nach dem Lauf ausgeben;
# 3) Titel und fehlgeschlagene Prüfungen ausgeben. Eine fehlgeschlagene Seite -> Exit-Code 1.
STATUS=0
for PAGE in "${PAGES[@]}"; do
  if [ ! -f "$PROJECT/$PAGE" ]; then
    echo "Testseite nicht gefunden: $PAGE" >&2
    STATUS=1
    continue
  fi

  "$CHROME" --headless=new --disable-gpu --no-first-run --no-default-browser-check \
    --user-data-dir="$(cygpath -w "$PROFILE")" \
    --virtual-time-budget=20000 --dump-dom \
    "http://127.0.0.1:$PORT/$PAGE" > "$DUMP" 2>/dev/null

  python -I - "$(cygpath -w "$DUMP")" "$PAGE" <<'PY' || STATUS=1
import html, re, sys
sys.stdout.reconfigure(encoding="utf-8")  # sonst Umlaute/„–“ kaputt in Git Bash
dom = open(sys.argv[1], encoding="utf-8", errors="replace").read()
m = re.search(r"<title>(.*?)</title>", dom, re.S)
title = html.unescape(m.group(1).strip()) if m else "(kein Titel – Seite nicht geladen?)"
print(f"{title}   [{sys.argv[2]}]")
fails = re.findall(r'<tr class="fail">(.*?)</tr>', dom, re.S)
for row in fails:
    tds = [html.unescape(re.sub(r"<.*?>", "", td)).strip()
           for td in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
    name, expected, actual = (tds + ["", "", ""])[:3]
    print(f"  ✗ {name}\n      erwartet: {expected}\n      ist:      {actual}")
sys.exit(0 if title.startswith("PASS") else 1)
PY
done
exit $STATUS
