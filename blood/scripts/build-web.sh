#!/bin/sh
# Builds build/lifelogr-server and build/web/. Needs clang and wasm-ld (or ANDROID_NDK_HOME, which ships one).
set -eu
root=$(cd -- "$(dirname -- "$0")/.." && pwd); cd "$root"
ndk="${ANDROID_NDK_HOME:-$(ls -d "$HOME"/Android/Sdk/ndk/* 2>/dev/null | sort -V | tail -1)}"
if [ -z "${BLOOD_WASM_LD:-}" ] && ! command -v wasm-ld >/dev/null; then
    BLOOD_WASM_LD="$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/wasm-ld"; export BLOOD_WASM_LD
    [ -x "$BLOOD_WASM_LD" ] || { echo "wasm-ld not found: install lld or set BLOOD_WASM_LD" >&2; exit 1; }
fi
scripts/gen-schema.sh --check
mkdir -p build/web
blood build lifelogr.server.main -o build/lifelogr-server & server=$!
blood build lifelogr.web --emit cdylib --target wasm32-unknown -o build/web/surface.wasm.new & wasm=$!
bad=0; wait "$server" || bad=1; wait "$wasm" || bad=1
[ "$bad" = 0 ] || exit 1
mv build/web/surface.wasm.new build/web/surface.wasm

# The browser host ships with the locked ui.web package; take it from that exact copy.
host=$(grep -rl --include=host.js 'openWindow' "${BLOOD_PKG_CACHE:-$HOME/.cache/blood/v1/pkgs}" | head -1)
js=$(dirname "$host")
[ -f "$js/host.js" ] || { echo "ui.web browser files not found: run blood pkg fetch" >&2; exit 1; }
# Cached packages are read-only; install sets normal modes so a rebuild can overwrite.
install -m 644 "$js/abi.js" "$js/trap.js" "$js/render.js" "$js/editor.js" build/web/
install -m 644 "$js/window.js" build/web/window_base.js
anchor="listen(window, 'resize', resize)"
[ "$(grep -cF "$anchor" "$js/host.js")" = 1 ] || { echo "ui.web host.js changed: update the redraw hook" >&2; exit 1; }
sed "s/listen(window, 'resize', resize)/&\n    listen(window, 'lifelogr-redraw', () => send(0))/" "$js/host.js" > build/web/host.js
shader=$(find "${BLOOD_PKG_CACHE:-$HOME/.cache/blood/v1/pkgs}" -name shaders.wgsl.inc | head -1)
[ -n "$shader" ] || { echo "UI shader not found" >&2; exit 1; }
install -m 644 "$shader" build/web/ui.wgsl
install -m 644 web/static/index.html web/static/window.js build/web/
