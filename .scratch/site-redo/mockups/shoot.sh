#!/usr/bin/env bash
# Rerunnable: draws every mockup to img/ with headless Chrome (muted, no window). Decision aids for
# task P10.SS1.SH1.T159; run from anywhere: bash .scratch/site-redo/mockups/shoot.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
chrome="${CHROME:-/c/Program Files/Google/Chrome/Application/chrome.exe}"
win() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else echo "$1"; fi; }
url() { local p; p="$(win "$here")"; echo "file:///${p//\\//}/$1"; }
profile="$(win "$here/../../../.fleet/site-redo/chrome")"
shot() { # shot <out.png> <page?query | https://...> <width> <height>
  local target="$2"
  case "$target" in https://*) ;; *) target="$(url "$target")" ;; esac
  "$chrome" --headless=new --disable-gpu --hide-scrollbars --mute-audio --allow-file-access-from-files \
    --user-data-dir="$profile" --window-size="$3,$4" --virtual-time-budget=8000 \
    --screenshot="$(win "$here/img/$1")" "$target" >/dev/null 2>&1
  echo "img/$1"
}
# The site as it is live today, for the "existing pages" choice.
shot current-home.png "https://cv.princerehman.com/FleetCommand/" 1440 1700
shot current-docs.png "https://cv.princerehman.com/FleetCommand/docs/" 1440 1200
shot combine-a-stage.png "combine-a-stage.html" 1440 1700
shot combine-b-terminal.png "combine-b-terminal.html" 1440 1700
shot combine-c-split.png "combine-c-split.html" 1440 880
shot docs-terminal.png "docs-terminal.html" 1440 900
shot hue-263-blue.png "combine-a-stage.html?hue=263" 1440 940
shot hue-145-green.png "combine-a-stage.html?hue=145" 1440 940
shot hue-45-amber.png "combine-a-stage.html?hue=45" 1440 940
shot mode-dark.png "combine-a-stage.html?mode=dark" 1440 940
shot mode-hybrid.png "combine-a-stage.html?mode=hybrid" 1440 940
