#!/usr/bin/env bash
# Fetches the source of the bridge to a PlayStation into the folder named, at pinned versions:
#   playgta, for its two patches of chiaki-ng (chiaki/*.patch, not applied here)
#   chiaki-ng in vendor/chiaki-ng, at the commit playgta pins, with our commands in it (padbridge.cpp)
# The same for every system: scripts/ps-bridge.sh builds it on a Mac, .github/workflows/ps-bridge-windows.yml for Windows.
set -euo pipefail

PLAYGTA_COMMIT="54daa04f2a8f7cdccb3a1d88a3b8846c8ba53631"
SRC="$1"
CHIAKI="$SRC/vendor/chiaki-ng"

fetch() {   # <folder> <address> <commit>
  [[ -d "$1/.git" ]] || { git init -q "$1"; git -C "$1" remote add origin "$2"; }
  if [[ "$(git -C "$1" rev-parse HEAD 2>/dev/null)" != "$3" ]]; then
    git -C "$1" fetch -q --depth 1 origin "$3"
    git -C "$1" checkout -q --force "$3"
  fi
}
fetch "$SRC" https://github.com/germanfndez/playgta.git "$PLAYGTA_COMMIT"
fetch "$CHIAKI" https://github.com/chiaki-ng/chiaki-ng.git "$(sed -n 's/^CHIAKI_COMMIT="\(.*\)"$/\1/p' "$SRC/scripts/build-chiaki.sh")"

# With the Vulkan headers Homebrew has now, one line does not compile (pLayer is no longer const there).
perl -pi -e 's/reinterpret_cast<const CAMetalLayer\*>\(layer\)/reinterpret_cast<decltype(surfaceInfo.pLayer)>(layer)/' "$CHIAKI/gui/src/qmlmainwindow.cpp"
# Our own commands for chiaki-ng, under its licence: signing in to PSN, the consoles of the account and registering
# one, with no window of chiaki-ng. The file goes in whole, and main.cpp gets the lines that reach it: the picture the
# player chose, the word "padbridge" as a command, no window when asked, and for a stream without a window our ear on
# its stdin (PadBridgeWatch() in that file).
MAIN="$CHIAKI/gui/src/main.cpp"
cp "$(dirname "$0")/padbridge.cpp" "$CHIAKI/gui/src/padbridge.cpp"
grep -q padbridge.cpp "$CHIAKI/gui/CMakeLists.txt" || echo 'target_sources(chiaki PRIVATE src/padbridge.cpp)' >> "$CHIAKI/gui/CMakeLists.txt"
grep -q PadBridgeCommand "$MAIN" || perl -pi -e 's/^(\s*)if\(args\[0\] == "list"\)$/$1if(args[0] == "padbridge") { extern int PadBridgeCommand(QCoreApplication &, const QStringList &, Settings *); return PadBridgeCommand(app, args, &settings); }\n$&/' "$MAIN"
grep -q PadBridgePicture "$MAIN" || perl -pi -e 's/^(\s*)if\(args\[0\] == "padbridge"\)/$1\{ extern void PadBridgePicture(Settings *); PadBridgePicture(&settings); PadBridgePicture(&alt_settings); \}\n$&/' "$MAIN"
grep -q PADBRIDGE_NO_WINDOW "$MAIN" || perl -pi -e 's/^(\s*)main_window\.show\(\);$/$1if(!qEnvironmentVariableIsSet("PADBRIDGE_NO_WINDOW")) main_window.show();/' "$MAIN"
grep -q PadBridgeWatch "$MAIN" || perl -pi -e 's/^(\s*)(QmlMainWindow main_window\(connect_info\);)$/$1$2\n$1if(qEnvironmentVariableIsSet("PADBRIDGE_NO_WINDOW")) { extern void PadBridgeWatch(QCoreApplication &, QmlMainWindow &); PadBridgeWatch(app, main_window); }/' "$MAIN"
[[ "$(grep -c 'PadBridgeCommand\|PadBridgePicture\|PADBRIDGE_NO_WINDOW' "$MAIN")" == 5 ]] || { echo "chiaki-ng has changed where PadBridge reaches into it" >&2; exit 1; }
# A window that is never shown has nothing to draw on: chiaki-ng keeps its pictures waiting and asks itself to draw them
# again at once, back and forth between two threads. That took a whole core for as long as a stream ran.
WINDOW="$CHIAKI/gui/src/qmlmainwindow.cpp"
perl -0pi -e 's/(void QmlMainWindow::scheduleUpdate\(bool force, UpdateRequestReason reason\)\n\{\n)(?!    if \(qEnv)/$1    if (qEnvironmentVariableIsSet("PADBRIDGE_NO_WINDOW")) return;   \/\/ never shown\n/' "$WINDOW"
grep -q 'PADBRIDGE_NO_WINDOW' "$WINDOW" || { echo "chiaki-ng has changed how its window asks to draw" >&2; exit 1; }
