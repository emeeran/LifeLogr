#!/usr/bin/env bash
# Frontend build used as the mobile Tauri beforeBuildCommand.
#
# Mirrors desktop/scripts/build-frontend.sh (the single frontend-build recipe
# convention) but stamps the mobile platform flag and reads the version from
# mobile/src-tauri/Cargo.toml. Locates itself — never trusts inherited CWD.
set -euo pipefail

MOBILE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VER="$(grep '^version' "$MOBILE_DIR/src-tauri/Cargo.toml" | head -1 | sed 's/.*"\(.*\)".*/\1/')"

echo "Building frontend with VITE_APP_VERSION=$VER VITE_APP_PLATFORM=mobile"
cd "$MOBILE_DIR/../frontend"
VITE_APP_VERSION="$VER" VITE_APP_PLATFORM=mobile npm run build
