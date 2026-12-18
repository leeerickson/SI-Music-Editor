#!/bin/sh
# Builds app/modules/si-mp3.wasm: LAME 3.100 (LGPL-2.0-or-later, https://lame.sourceforge.io) with si-mp3.c on top.
# Needs clang with the wasm32 target and wasi-libc (Ubuntu 24.04: apt-get install clang lld wasi-libc
# libclang-rt-18-dev-wasm32). The LAME source is downloaded and checked against its published SHA-256.
set -e
cd "$(dirname "$0")"
CC=${CC:-clang}
URL=https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz
SUM=ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e
mkdir -p build
[ -f build/lame-3.100.tar.gz ] || curl -sSfL -o build/lame-3.100.tar.gz "$URL"
echo "$SUM  build/lame-3.100.tar.gz" | sha256sum -c -
[ -d build/lame-3.100 ] || tar xzf build/lame-3.100.tar.gz -C build
L=build/lame-3.100
SRC="bitstream.c encoder.c fft.c gain_analysis.c id3tag.c lame.c newmdct.c presets.c psymodel.c quantize.c quantize_pvt.c
  reservoir.c set_get.c tables.c takehiro.c util.c vbrquantize.c VbrTag.c version.c"
FILES=""; for f in $SRC; do FILES="$FILES $L/libmp3lame/$f"; done
$CC --target=wasm32-wasi -O2 -mexec-model=reactor -DHAVE_CONFIG_H -I. -I$L/include -I$L/libmp3lame \
  -Wno-everything -Wl,--no-entry -Wl,--strip-all -Wl,-z,stack-size=1048576 -Wl,--initial-memory=16777216 -Wl,--max-memory=134217728 \
  -o ../../app/modules/si-mp3.wasm si-mp3.c $FILES -lm
echo "si-mp3.wasm: $(wc -c < ../../app/modules/si-mp3.wasm) bytes"
