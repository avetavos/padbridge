#!/usr/bin/env bash
# Builds what PadBridge needs to reach a PlayStation, outside this repository:
#   chiaki-ng (AGPL-3.0), the open Remote Play client, with the two patches of playgta:
#     controller input over loopback UDP, and the console's own H.264 and Opus out over RTSP
#   MediaMTX, which hands that stream to the play window as WebRTC
# Both are fetched at pinned versions and built here; none of their code is kept in PadBridge.
# macOS with Homebrew only. Installs Qt 6 and the other packages chiaki-ng needs from Homebrew.
set -euo pipefail

PLAYGTA="https://github.com/germanfndez/playgta.git"
PLAYGTA_COMMIT="54daa04f2a8f7cdccb3a1d88a3b8846c8ba53631"
MEDIAMTX="v1.23.0"
# No space in this path: the build of chiaki-ng passes it on unquoted.
OUT="${PADBRIDGE_PS_BRIDGE:-$HOME/Library/PadBridge/ps-bridge}"

[[ "$(uname)" == Darwin ]] || { echo "Only macOS for now" >&2; exit 1; }
SRC="$OUT/playgta"
mkdir -p "$SRC"
[[ -d "$SRC/.git" ]] || { git init -q "$SRC"; git -C "$SRC" remote add origin "$PLAYGTA"; }
if [[ "$(git -C "$SRC" rev-parse HEAD 2>/dev/null)" != "$PLAYGTA_COMMIT" ]]; then
  git -C "$SRC" fetch -q --depth 1 origin "$PLAYGTA_COMMIT"
  git -C "$SRC" checkout -q --force "$PLAYGTA_COMMIT"
fi
# chiaki-ng is fetched here, at the commit playgta pins, before its script does: with the Vulkan
# headers Homebrew has now, one line of it does not compile (pLayer is no longer const there).
CHIAKI="$SRC/vendor/chiaki-ng"
CHIAKI_COMMIT="$(sed -n 's/^CHIAKI_COMMIT="\(.*\)"$/\1/p' "$SRC/scripts/build-chiaki.sh")"
[[ -d "$CHIAKI/.git" ]] || { git init -q "$CHIAKI"; git -C "$CHIAKI" remote add origin https://github.com/chiaki-ng/chiaki-ng.git; }
if [[ "$(git -C "$CHIAKI" rev-parse HEAD 2>/dev/null)" != "$CHIAKI_COMMIT" ]]; then
  git -C "$CHIAKI" fetch -q --depth 1 origin "$CHIAKI_COMMIT"
  git -C "$CHIAKI" checkout -q --force "$CHIAKI_COMMIT"
fi
sed -i '' 's/reinterpret_cast<const CAMetalLayer\*>(layer)/reinterpret_cast<decltype(surfaceInfo.pLayer)>(layer)/' "$CHIAKI/gui/src/qmlmainwindow.cpp"
"$SRC/scripts/build-chiaki.sh"
"$SRC/scripts/build-mediamtx.sh" "$MEDIAMTX"
echo "==> Ready in $OUT"
