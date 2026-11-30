#!/usr/bin/env bash
# Headless smoke test for a *packaged* LifeLogr backend sidecar binary.
#
# Usage:
#   scripts/sidecar-health-smoke.sh <path-to-lifelogr-backend> [port]
#
# Launches the binary the same way the Tauri shell does
# (desktop/src-tauri/src/main.rs `spawn_sidecar`):
#     lifelogr-backend --host 127.0.0.1 --port <port>
# with DATA_DIR pointing at a throwaway directory and APP_ENV=production, then:
#   1. polls http://127.0.0.1:<port>/health with bounded retries (no hang),
#   2. asserts the LifeLogr /health contract — "status":"ok" (compact or
#      spaced JSON, same contract as the shell's health_ok),
#   3. stops it (SIGTERM, escalating to SIGKILL — the same ladder the shell's
#      stop_backend uses), and
#   4. asserts no orphaned sidecar process and no leftover listener remain.
#
# The GUI window itself cannot run headless; the sidecar IS the /health server,
# so this is the packaged-app smoke. Used by the install-smoke job in
# .github/workflows/build.yml for both the .deb and the AppImage artifacts.
set -euo pipefail

BIN="${1:?usage: sidecar-health-smoke.sh <path-to-lifelogr-backend> [port]}"
PORT="${2:-18765}"   # desktop default (DIARI_PORT / CHOSEN_PORT in the shell)
DATA_DIR="$(mktemp -d /tmp/lifelogr-smoke.XXXXXX)"
LOG="$DATA_DIR/sidecar.log"
HEALTH_URL="http://127.0.0.1:$PORT/health"
SIDECAR_PIDS=()

[ -x "$BIN" ] || { echo "smoke: not an executable: $BIN" >&2; exit 1; }
# pgrep matches argv[0], so an absolute path keeps the pattern below anchored.
case "$BIN" in /*) ;; *) BIN="$PWD/$BIN" ;; esac

# Populate SIDECAR_PIDS[] with every pid whose argv[0] is the sidecar binary:
# the PyInstaller one-file bootloader we spawned PLUS the Python child it
# forks — the child owns the listening socket, so a parent-only kill would
# orphan it (see stop_backend in the Tauri shell). The `^` anchor keeps the
# pattern from matching this script, which takes the path as an argument.
# Pids are parsed through a here-string rather than process substitution:
# bash's `< <(...)` needs /dev/fd, which minimal containers can lack.
find_sidecar_pids() {
  local pat raw pid
  pat="^${BIN}([[:space:]]|$)"
  raw="$(pgrep -f "$pat" || true)"
  SIDECAR_PIDS=()
  while IFS= read -r pid; do
    if [ -n "$pid" ]; then
      SIDECAR_PIDS+=("$pid")
    fi
  done <<<"$raw"
}

stop_sidecar() {
  find_sidecar_pids
  [ "${#SIDECAR_PIDS[@]}" -eq 0 ] && return 0
  echo "smoke: stopping sidecar pid(s): ${SIDECAR_PIDS[*]}"
  # SIGTERM first so FastAPI's lifespan teardown runs (clean WAL checkpoint);
  # escalate to SIGKILL after ~5 s, like the shell's SIDECAR_GRACE ladder.
  kill -TERM "${SIDECAR_PIDS[@]}" 2>/dev/null || true
  for _ in $(seq 1 25); do
    find_sidecar_pids
    [ "${#SIDECAR_PIDS[@]}" -eq 0 ] && return 0
    sleep 0.2
  done
  echo "smoke: sidecar ignored SIGTERM — sending SIGKILL to ${SIDECAR_PIDS[*]}" >&2
  kill -KILL "${SIDECAR_PIDS[@]}" 2>/dev/null || true
  sleep 1
}

cleanup() {
  stop_sidecar
  rm -rf "$DATA_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM   # e.g. the workflow's `timeout` wrapper around this script

echo "smoke: launching $BIN on 127.0.0.1:$PORT (DATA_DIR=$DATA_DIR)"
# APP_ENV=production + DATA_DIR mirror the real launcher: config.py treats the
# env as a managed run and provisions a per-install SECRET_KEY into
# DATA_DIR/.secret_key, so production validation passes.
DATA_DIR="$DATA_DIR" APP_ENV=production \
  "$BIN" --host 127.0.0.1 --port "$PORT" >"$LOG" 2>&1 &

# Bounded readiness wait: --retry-connrefused covers the PyInstaller one-file
# extraction + FastAPI boot window; --max-time caps every single attempt so a
# wedged server cannot hang the job.
if ! curl -fsS --max-time 5 --retry 30 --retry-delay 1 --retry-connrefused \
  --retry-all-errors "$HEALTH_URL" >"$DATA_DIR/health.json"; then
  echo "smoke: FAILED — backend never became healthy at $HEALTH_URL" >&2
  echo "--- sidecar log ($LOG) ---" >&2
  sed 's/^/  | /' "$LOG" >&2 || true
  exit 1
fi
echo "smoke: /health -> $(cat "$DATA_DIR/health.json")"
# The LifeLogr /health contract (desktop shell's health_ok): HTTP 200 plus
# "status":"ok". FastAPI emits compact JSON; allow the spaced form a proxy
# could re-serialize to.
grep -Eq '"status": ?"ok"' "$DATA_DIR/health.json" || {
  echo "smoke: FAILED — /health body does not match the LifeLogr contract" >&2
  exit 1
}

stop_sidecar

# Nothing may survive: no sidecar process, and nothing still listening.
find_sidecar_pids
if [ "${#SIDECAR_PIDS[@]}" -gt 0 ]; then
  echo "smoke: FAILED — orphaned sidecar process(es): ${SIDECAR_PIDS[*]}" >&2
  exit 1
fi
if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
  echo "smoke: FAILED — something is still listening on 127.0.0.1:$PORT" >&2
  exit 1
fi
echo "smoke: OK — packaged sidecar served /health and exited cleanly"
