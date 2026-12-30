#!/usr/bin/env bash
# Launcher for the PyInstaller one-directory backend — the Tauri `externalBin`.
#
# The backend tree (dist/lifelogr-backend/) ships as a Tauri resource instead
# of a single file that unpacked 76–90 MB into /tmp on every start. The shell
# passes the resource directory in LIFELOGR_RESOURCE_DIR; without it (the
# packaged-app smoke script, a manual run) the Debian and the cargo-target
# layouts are tried, both relative to this file.
#
# `exec -a` keeps argv[0] pointing at this launcher, so everything that
# matches the sidecar by name — the shell's stop_backend, the reclaim-port
# check, scripts/sidecar-health-smoke.sh — keeps working unchanged.
set -u

self=$(readlink -f "$0")
dir=$(dirname "$self")
for candidate in \
    "${LIFELOGR_RESOURCE_DIR:+$LIFELOGR_RESOURCE_DIR/backend}/lifelogr-backend" \
    "$dir/../lib/LifeSuvadi/backend/lifelogr-backend" \
    "$dir/backend/lifelogr-backend"
do
    if [ -x "$candidate" ]; then
        exec -a "$self" "$candidate" "$@"
    fi
done

echo "lifelogr-backend: backend tree not found (looked around $self," \
     "and in LIFELOGR_RESOURCE_DIR=${LIFELOGR_RESOURCE_DIR:-<unset>})" >&2
exit 1
