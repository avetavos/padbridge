#!/usr/bin/env bash
# Makes the bridge for Windows fit to be given to players. chiaki-ng is AGPL-3.0, and Qt, FFmpeg and others in it are
# LGPL or GPL: whoever hands out the programs hands out the licences, and offers the source of exactly these.
#   pack.sh <bridge> <source>
#   <bridge> gets licenses/, and README.txt with what is in it
#   <source> gets the source of every part, as it was built
# Runs in MSYS2 where .github/workflows/ps-bridge-windows.yml has built everything.
set -euo pipefail
BRIDGE="$1" SOURCE="$2"
CHIAKI=playgta/vendor/chiaki-ng
mkdir -p "$BRIDGE/licenses" "$SOURCE/msys2"
LIST="$(mktemp)"
part() { printf '  %-34s %-52s %s\n' "$1" "$2" "$3" >> "$LIST"; }          # what, licence, its source in <source>

# Built here.
part "chiaki-ng (chiaki.exe)" "AGPL-3.0-only with the OpenSSL exception" chiaki-ng.tar.gz
tar -czf "$SOURCE/chiaki-ng.tar.gz" --exclude=.git playgta
for name in nanopb jerasure gf-complete curl; do
  mkdir -p "$BRIDGE/licenses/$name"
  find "$CHIAKI/third-party/$name" -maxdepth 1 -type f \( -iname 'LICENSE*' -o -iname 'COPYING*' \) -exec cp -t "$BRIDGE/licenses/$name" {} +
  part "$name, inside chiaki.exe" "see licenses/$name" chiaki-ng.tar.gz
done
part "MediaMTX $MEDIAMTX (mediamtx.exe)" "MIT; the Go modules inside: see licenses/mediamtx" mediamtx.tar.gz
tar -czf "$SOURCE/mediamtx.tar.gz" --exclude=.git mediamtx mediacommon
mkdir -p "$BRIDGE/licenses/mediamtx"
(cd mediamtx/vendor && find . -type f \( -iname 'LICENSE*' -o -iname 'LICENCE*' -o -iname 'COPYING*' -o -iname 'NOTICE*' -o -iname 'PATENTS*' \) -exec cp --parents -t "$OLDPWD/$BRIDGE/licenses/mediamtx" {} +)
part "FFmpeg $FFMPEG (av*.dll)" "LGPL-2.1-or-later" "ffmpeg-$FFMPEG.tar.xz"
mkdir -p "$BRIDGE/licenses/ffmpeg" && cp "ffmpeg-$FFMPEG/COPYING.LGPLv2.1" "$BRIDGE/licenses/ffmpeg/"
cp "ffmpeg-$FFMPEG.tar.xz" ffmpeg.patch "$SOURCE/"
# How: this workflow, and our own part of chiaki-ng.
tar -czf "$SOURCE/padbridge.tar.gz" .github/workflows/ps-bridge-windows.yml scripts/chiaki

# Built by MSYS2. Each file of the bridge is a copy of one in its tree, and pacman knows whose: a file that nobody owns
# stops this script. The last line is what is inside other files and has none of its own.
owned() {
  (cd "$BRIDGE" && find . -type f -not -path './licenses/*') | sed 's|^\./||' | while read -r file; do
    case "$file" in
      chiaki.exe | mediamtx.exe | avcodec-*.dll | avformat-*.dll | avutil-*.dll | libcrypto-3-x64.dll | libssl-3-x64.dll | LICENSE.* | NOTICE) ;;
      qml/*) echo "/ucrt64/share/qt6/$file" ;;
      */*) echo "/ucrt64/share/qt6/plugins/$file" ;;
      *) echo "/ucrt64/bin/$file" ;;
    esac
  done
  printf '/ucrt64/%s\n' lib/crt2.o lib/libglslang.a lib/libSPIRV-Tools.a include/ffnvcodec/dynlink_loader.h include/vulkan/vulkan.h
}
of() { sed -n "/^%$1%\$/,/^\$/{/^%/d;/^\$/d;p}" "$2" | paste -sd '|' | sed 's/|/, /g'; }   # a field of pacman's own record
WANTED="$(mktemp)" BARE="$(mktemp)" PACKAGES="$(owned | xargs -d '\n' pacman -Qqo | sort -u)"
for package in $PACKAGES; do
  version="$(pacman -Q "$package" | cut -d' ' -f2)"
  record="/var/lib/pacman/local/$package-$version/desc"
  base="$(of BASE "$record")"
  name="${base#mingw-w64-}"
  echo "$base-$version.src.tar.zst" >> "$WANTED"
  pacman -Qlq "$package" | grep -E '/share/licenses/.*[^/]$' | while read -r text; do
    to="$BRIDGE/licenses/$name/${text#*/share/licenses/*/}"
    mkdir -p "$(dirname "$to")" && cp "$text" "$to"
  done || echo "$name $base-$version.src.tar.zst" >> "$BARE"
  part "$name $version" "$(of LICENSE "$record" | sed 's/spdx://g')" "msys2/$base-$version.src.tar.zst"
done
# OpenSSL 3 is a former package of MSYS2, unpacked beside the others.
openssl="$(sed -E 's/^mingw-w64-ucrt-x86_64-(openssl-.*)-any\.pkg.*/\1/' <<< "$OPENSSL3")"
echo "mingw-w64-$openssl.src.tar.zst" >> "$WANTED"
part "${openssl/-/ }" "Apache-2.0" "msys2/mingw-w64-$openssl.src.tar.zst"
mkdir -p "$BRIDGE/licenses/openssl3" && cp -r openssl3/ucrt64/share/licenses/openssl/. "$BRIDGE/licenses/openssl3/"
sort -u "$WANTED" | (cd "$SOURCE/msys2" && xargs -P 6 -I '{}' curl -fsSL --retry 3 -o '{}' 'https://repo.msys2.org/mingw/sources/{}')
# A package that brings no licence has it in its source, which is an archive in an archive.
while read -r name file; do
  into="$(mktemp -d)" && tar -xf "$SOURCE/msys2/$file" -C "$into" --strip-components=1
  for archive in "$into"/*.t*z*; do [[ "$archive" == *.sig ]] || tar -xf "$archive" -C "$into"; done
  mkdir -p "$BRIDGE/licenses/$name"
  find "$into" -mindepth 2 -maxdepth 2 -type f \( -name 'LICENSE*' -o -name 'COPYING*' \) -exec cp -t "$BRIDGE/licenses/$name" {} +
  ls "$BRIDGE/licenses/$name"/* > /dev/null
done < "$BARE"

cat > "$BRIDGE/README.txt" <<TEXT
โฟลเดอร์นี้เป็นของ PadBridge ใช้เชื่อมต่อกับ PlayStation แอปเปิดโปรแกรมในนี้เอง ผู้เล่นไม่ต้องเปิด

The connector of PadBridge (https://github.com/avetavos/padbridge) to a PlayStation, for Windows
===============================================================================================

PadBridge starts two programs of this folder, each as a program of its own:

  chiaki.exe    chiaki-ng (https://github.com/chiaki-ng/chiaki-ng), free software under the GNU Affero General Public
                License, version 3, with the OpenSSL exception: LICENSE.chiaki-ng. This is not the original. It was
                changed by playgta (https://github.com/germanfndez/playgta, chiaki/) and by PadBridge in December 2026
                and January 2027: NOTICE says how.
  mediamtx.exe  MediaMTX (https://github.com/bluenviron/mediamtx), MIT: LICENSE.mediamtx. One limit in it was raised, and it
                has no web pages of its own.

Nobody of Sony made this or agreed to it. There is no warranty of any kind.

The source of everything here, as it was built, is PlayStation-connector-source-code.tar, on the page where this comes
from: https://github.com/avetavos/padbridge/releases. You may change it, build it and pass it on under these licences.

What is in this folder, its licence, and where its source is in that file
$(sort -fu "$LIST")
TEXT
sed 's/$/\r/' -i "$BRIDGE/README.txt"
cp "$BRIDGE/README.txt" "$SOURCE/"
cat "$LIST"
