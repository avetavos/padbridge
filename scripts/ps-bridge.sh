#!/usr/bin/env bash
# Builds what PadBridge needs to reach a PlayStation, outside this repository:
#   chiaki-ng (AGPL-3.0), the open Remote Play client, with the two patches of playgta:
#     controller input over loopback UDP, and the console's own H.264 and Opus out over RTSP
#   and with scripts/chiaki/padbridge.cpp, our commands for signing in to PSN and choosing a console
#   MediaMTX, which hands that stream to the play window as WebRTC
# Both are fetched at pinned versions and built here; none of their code is kept in PadBridge.
# scripts/chiaki/ is ours, and is the one part of this repository under the licence of chiaki-ng.
# macOS with Homebrew only; for Windows GitHub builds the same, see .github/workflows/ps-bridge-windows.yml.
# Installs Qt 6 and the other packages chiaki-ng needs from Homebrew.
set -euo pipefail

MEDIAMTX="v1.23.0"
# No space in this path: the build of chiaki-ng passes it on unquoted.
OUT="${PADBRIDGE_PS_BRIDGE:-$HOME/Library/PadBridge/ps-bridge}"

[[ "$(uname)" == Darwin ]] || { echo "Only macOS: for Windows see .github/workflows/ps-bridge-windows.yml" >&2; exit 1; }
SRC="$OUT/playgta"
"$(dirname "$0")/chiaki/sources.sh" "$SRC"
"$SRC/scripts/build-chiaki.sh"
# No icon in the Dock and no menu bar for chiaki-ng: the player sees PadBridge only.
for bundle in "$SRC"/vendor/chiaki-ng/build/gui/*.app; do plutil -replace LSUIElement -bool true "$bundle/Contents/Info.plist"; done
"$SRC/scripts/build-mediamtx.sh" "$MEDIAMTX"
echo "==> Ready in $OUT"
