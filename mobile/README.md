# LifeLogr mobile (Android)

The Tauri v2 Android app from the [Android build plan](../docs/plans/2026-12-04-android-plan.md) —
one SPA, three runtimes: the same `frontend/` Vue app runs in the browser
(HTTP), the desktop shell (Tauri + FastAPI sidecar), and here in the Android
shell against the **on-device Rust store**.

## Layout

```
mobile/
├── Cargo.toml              # workspace; default member = the pure core
├── route-manifest.json     # the command inventory (contract-tested both sides)
├── scripts/build-frontend.sh   # VITE_APP_PLATFORM=mobile stamp + vite build
├── Makefile
└── src-tauri/
    ├── core/               # lifelogr-mobile-core — the store + commands
    │   ├── src/store.rs    #   SQLite (WAL/FK pragmas), user_version migrations
    │   ├── src/schema.rs   #   include_str! of docs/schema/mobile-store.sql
    │   ├── src/commands/   #   entries/drafts/system — FastAPI response shapes
    │   └── tests/          #   roundtrip (B3) + route-manifest contract
    ├── src/main.rs         # the shell: one typed #[tauri::command] per route
    ├── tauri.conf.json
    └── capabilities/
```

The **core** owns everything: the schema is `include_str!`-ed from
`docs/schema/mobile-store.sql` (single source of truth — the CI drift check
compares that file against the desktop ORM), the commands return the desktop
FastAPI JSON shapes verbatim so the SPA's stores render them unchanged, and
errors serialize as `{ status, detail }` which
`frontend/src/api/mobile/errors.ts` maps onto `ApiError`. The **shell** is a
thin layer: one typed wrapper per command in
`frontend/src/api/mobile/router.ts`, forwarding to
`core::commands::dispatch` with the same argument objects the tests build.

## Working on the core (no Android toolchain needed)

```bash
make test            # cargo test — FTS5, schema, round-trip, manifest contract
make check           # cargo fmt --check + clippy -D warnings
```

The bundled SQLite ships FTS5 (verified by `tests/roundtrip.rs` — the plan's
B2 spike risk). Every command runs against an in-memory store exactly as the
shell runs against the app's private database.

## Building the APK (Phase B4 — needs the Android toolchain)

One-time setup:

```bash
# JDK 17 + Android SDK (cmdline-tools) + NDK; rust android target
rustup target add aarch64-linux-android
cargo install tauri-cli --version '^2'   # or: npm i -g @tauri-apps/cli

# Generate the Android project + adaptive icons (gitignored under gen/)
cd src-tauri && cargo tauri android init && cargo tauri icon ../../desktop/src-tauri/icons/icon.png

# Build / run on a connected device (adb debugging on)
cargo tauri android build            # -> universal APK under gen/android
cargo tauri android dev              # live-reload dev build on the device
```

Dev-server mode (`--dev`) runs `vite --host`; a USB device reaches it via
`adb reverse tcp:5173 tcp:5173`.

## Conventions

- Follow the repo-wide `AGENTS.md` (conventional commits, no AI co-author
  trailers, feature branches). The schema and `_SYNC_TABLES` lockstep rules
  apply to `docs/schema/mobile-store.sql` edits.
- Adding a command: implement it in `core/src/commands/`, register it in
  `dispatch` + `COMMANDS`, add the row to `route-manifest.json`, and add the
  typed wrapper + `generate_handler!` entry in `src-tauri/src/main.rs`. The
  Rust-side contract test fails until the first three agree (the vitest
  check against `router.ts` lands with Phase C, per the plan §8).
- **FTS5 update triggers differ per build**: the phone's bundled SQLite
  requires the FTS5 `'delete'` command with OLD values (delete-by-rowid on
  a content-changed row returns SQLITE_CORRUPT), while the desktop's
  pysqlite3 rejects the command form. `mobile-store.sql` and
  `backend/app/core/fts.py` each use their own working form — the shared
  contract is "the index tracks insert/soft-delete/restore/update", not
  the trigger bodies.
