#!/usr/bin/env bash
# Builds what PadBridge needs to reach a PlayStation, outside this repository:
#   chiaki-ng (AGPL-3.0), the open Remote Play client, with the two patches of playgta:
#     controller input over loopback UDP, and the console's own H.264 and Opus out over RTSP
#   and with scripts/chiaki/padbridge.cpp, our commands for signing in to PSN and choosing a console
#   MediaMTX, which hands that stream to the play window as WebRTC
# Both are fetched at pinned versions and built here; none of their code is kept in PadBridge.
# scripts/chiaki/ is ours, and is the one part of this repository under the licence of chiaki-ng.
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
# Our own commands for chiaki-ng (scripts/chiaki/, under the licence of chiaki-ng): signing in to PSN, the
# consoles of the account and registering one, with no window of chiaki-ng. The file goes in whole, and
# main.cpp gets the lines that reach it: the word "padbridge" as a command, no window when asked, and for a
# stream without a window our ear on its stdin (PadBridgeWatch() in that file).
cp "$(cd "$(dirname "$0")" && pwd)/chiaki/padbridge.cpp" "$CHIAKI/gui/src/padbridge.cpp"
grep -q padbridge.cpp "$CHIAKI/gui/CMakeLists.txt" || echo 'target_sources(chiaki PRIVATE src/padbridge.cpp)' >> "$CHIAKI/gui/CMakeLists.txt"
grep -q PadBridgeCommand "$CHIAKI/gui/src/main.cpp" || perl -pi -e 's/^(\s*)if\(args\[0\] == "list"\)$/$1if(args[0] == "padbridge") { extern int PadBridgeCommand(QCoreApplication &, const QStringList &, Settings *); return PadBridgeCommand(app, args, &settings); }\n$&/' "$CHIAKI/gui/src/main.cpp"
grep -q PADBRIDGE_NO_WINDOW "$CHIAKI/gui/src/main.cpp" || perl -pi -e 's/^(\s*)main_window\.show\(\);$/$1if(!qEnvironmentVariableIsSet("PADBRIDGE_NO_WINDOW")) main_window.show();/' "$CHIAKI/gui/src/main.cpp"
grep -q PadBridgeWatch "$CHIAKI/gui/src/main.cpp" || perl -pi -e 's/^(\s*)(QmlMainWindow main_window\(connect_info\);)$/$1$2\n$1if(qEnvironmentVariableIsSet("PADBRIDGE_NO_WINDOW")) { extern void PadBridgeWatch(QCoreApplication &, QmlMainWindow &); PadBridgeWatch(app, main_window); }/' "$CHIAKI/gui/src/main.cpp"
[[ "$(grep -c 'PadBridgeCommand\|PADBRIDGE_NO_WINDOW' "$CHIAKI/gui/src/main.cpp")" == 4 ]] || { echo "chiaki-ng has changed where PadBridge reaches into it" >&2; exit 1; }
"$SRC/scripts/build-chiaki.sh"
# No icon in the Dock and no menu bar for chiaki-ng: the player sees PadBridge only.
for bundle in "$CHIAKI"/build/gui/*.app; do plutil -replace LSUIElement -bool true "$bundle/Contents/Info.plist"; done
"$SRC/scripts/build-mediamtx.sh" "$MEDIAMTX"
echo "==> Ready in $OUT"
