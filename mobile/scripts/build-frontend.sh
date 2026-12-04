#!/usr/bin/env bash
# Mobile frontend build — Tauri's beforeBuildCommand/beforeDevCommand.
#
# Stamps VITE_APP_PLATFORM=mobile (the SPA's third runtime switch in
# frontend/src/utils/runtime.ts: the invoke() store adapter instead of HTTP)
# and VITE_APP_VERSION from tauri.conf.json, then runs the same vite build
# with the mobile bundle target (es2020/chrome90 — Android 11 devices often
# still run a Chromium 83-90 System WebView, and es2022 is a parse error
# there, which would blank-screen the whole app).
#
# Tauri runs hook commands with a CWD that depends on how the CLI was
# invoked, so this script locates itself and never trusts the inherited CWD.
set -euo pipefail

MOBILE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VER="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$MOBILE_DIR/src-tauri/tauri.conf.json" | head -1)"

MODE="${1:-build}"

echo "Building mobile frontend (VITE_APP_PLATFORM=mobile, VITE_APP_VERSION=$VER, mode=$MODE)"
cd "$MOBILE_DIR/../frontend"

if [ "$MODE" = "--dev" ]; then
  # Dev server for `tauri android dev`. Loopback-only: a USB device reaches
  # it through `adb reverse tcp:5173 tcp:5173`, which needs no network and
  # never exposes the dev proxy (and its trusted-Host backend) to LAN peers.
  VITE_APP_PLATFORM=mobile VITE_APP_VERSION="$VER" npx vite
else
  VITE_APP_PLATFORM=mobile VITE_APP_VERSION="$VER" npm run build
fi
