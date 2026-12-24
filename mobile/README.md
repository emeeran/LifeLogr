# LifeSuvadi mobile (Android)

The Tauri v2 Android app from the [Android build plan](../docs/plans/2026-12-04-android-plan.md) —
the Vue app in `ui/` running against the **on-device Rust store**. (It was the
web UI too until the React app in `web/` replaced it there; "the desktop" below
is the backend on the computer.)

## Layout

```
mobile/
├── Cargo.toml              # workspace; default member = the pure core
├── route-manifest.json     # the command inventory (contract-tested both sides)
├── ui/                    # the Vue 3 SPA (npm; see ui/README.md)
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
`ui/src/api/mobile/errors.ts` maps onto `ApiError`. The **shell** is a
thin layer: one typed wrapper per command in
`ui/src/api/mobile/router.ts`, forwarding to
`core::commands::dispatch` with the same argument objects the tests build.

## Working on the core (no Android toolchain needed)

```bash
make test            # cargo test — FTS5, schema, round-trip, manifest contract
make check           # cargo fmt --check + clippy -D warnings
# Live checks against a REAL, isolated desktop backend (see each file's header):
LIFELOGR_E2E_API=http://127.0.0.1:8791 cargo test --test live_desktop_e2e -- --ignored
cargo run --example dev_bridge -- /tmp/phone.db 8899 http://127.0.0.1:5173   # mobile SPA in a browser on the real core (prints a per-run token)
```

The bundled SQLite ships FTS5 (verified by `tests/roundtrip.rs` — the plan's
B2 spike risk). Every command runs against an in-memory store exactly as the
shell runs against the app's private database.

## Building the APK (Phase B4 — needs the Android toolchain)

Verified end to end on 2026-12-04 (the first `LifeSuvadi-0.21.2-arm64.apk` came out of
these exact steps). One-time setup:

```bash
# JDK 17 + Android SDK (cmdline-tools) + NDK; rust android target
rustup target add aarch64-linux-android
npm i -g @tauri-apps/cli

export JAVA_HOME=...        # JDK 17
export ANDROID_HOME=...     # the SDK
export NDK_HOME=$ANDROID_HOME/ndk/<version>
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin:$PATH"
# NDK 29 ships API-suffixed clang only; the bare names must exist. Resolve
# the prebuilt dir FIRST — a glob in the symlink target leaves a literal.
NDK_BIN=$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin
ln -sf $NDK_BIN/aarch64-linux-android24-clang $NDK_BIN/aarch64-linux-android-clang
# And point cargo's linker at the NDK clang; build-tools carries the
# signers (zipalign/apksigner), so put both on PATH:
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$NDK_BIN/aarch64-linux-android24-clang
export PATH="$ANDROID_HOME/build-tools/36.1.0/bin:$PATH"

# Generate the Android Studio project (gitignored outputs stay out; the
# generated sources ARE committed so CI can build without regenerating).
cd src-tauri && tauri android init

# Build (runs the mobile frontend build + the Rust cross-compile + gradle):
tauri android build --apk --target aarch64
# → gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk

# Release APKs must be signed to install — generate a keystore ONCE and keep
# it forever (Android refuses updates signed with a different key):
keytool -genkeypair -v -keystore lifelogr-release.keystore -alias lifelogr \
  -keyalg RSA -keysize 2048 -validity 10000
APK=gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk
zipalign -f 4 $APK LifeSuvadi.apk
apksigner sign --ks lifelogr-release.keystore LifeSuvadi.apk

# Dev on a connected device (adb debugging on); live reload over
# `adb reverse tcp:5173 tcp:5173`:
tauri android dev
```

The frontend ships **embedded in the Rust library** (`tauri::generate_context!`),
served over the tauri custom protocol — the APK's `assets/` dir only carries
config for the Kotlin wrapper.

## Conventions

- Follow the repo-wide `AGENTS.md` (conventional commits, no AI co-author
  trailers, feature branches). The schema and `_SYNC_TABLES` lockstep rules
  apply to `docs/schema/mobile-store.sql` edits.
- Adding a command: implement it in `core/src/commands/`, register it in
  `dispatch` + `COMMANDS`, add the row to `route-manifest.json`, and add the
  typed wrapper + `generate_handler!` entry in `src-tauri/src/lib.rs`. The
  Rust-side contract test fails until the first three agree (the vitest
  check against `router.ts` lands with Phase C, per the plan §8).
- **FTS5 update triggers differ per build**: the phone's bundled SQLite
  requires the FTS5 `'delete'` command with OLD values (delete-by-rowid on
  a content-changed row returns SQLITE_CORRUPT), while the desktop's
  pysqlite3 rejects the command form. `mobile-store.sql` and
  `backend/app/core/fts.py` each use their own working form — the shared
  contract is "the index tracks insert/soft-delete/restore/update", not
  the trigger bodies.

## Sync engine (Phase E)

The phone half of `docs/design/sync-protocol.md` lives in
`src-tauri/core/src/sync/`:

| Module | Owns |
|---|---|
| `crypto.rs` | PBKDF2-HMAC-SHA256 (600k) pairing secret, HKDF session key, AES-256-GCM envelopes, HMAC proofs, scrypt/PBKDF2 entry-key derivation — all byte-exact ports of the desktop's Python, pinned by `tests/sync_roundtrip.rs` vectors |
| `transport.rs` | the `SyncTransport` trait — the engine's only I/O seam (reqwest in the shell, the fake desktop in tests) |
| `apply.rs` | uuid-keyed upserts in dependency order, desktop-int → local-id FK resolution, LWW skip, tombstone deletes |
| `push.rs` | the outbox drain: field-group changes, `id_map` adoption, merge markers on conflict |
| `media.rs` | manifest reconcile + lazy, budget-bounded file pulls (a file that fails is skipped, not fatal); `locate`/`save` for the shell's media protocol and the viewer's Save to phone |
| `mod.rs` | pairing/session lifecycle, the run cycle, the command dispatch (`sync::dispatch`) |

Pairing flow (Settings → Sync on the phone): the desktop shows a 6-digit
code in Settings → Data → Devices; type it with the desktop's LAN address.
The secret never crosses the wire — only HMAC proofs and HKDF output.

Conventions:

- **Mutations enqueue outbox ops** (`sync::push::enqueue_outbox`) inside the
  same transaction as the write — a new entries/notes write path must do
  this or its changes never reach the desktop. Field groups mirror the
  desktop's `_FIELD_GROUPS` (entries: content/meta/flags; notes:
  content/meta/flags).
- **Sync commands are a separate dispatch** (`sync::dispatch`, injected with
  a transport) — the store commands stay transport-free and host-testable.
  Both registries are pinned against `route-manifest.json` by the contract
  test.
- **Attachments are served by the shell's `media` URI protocol**
  (`http://media.localhost/{file|thumb}/{id}` in the webview, with Range
  support for A/V seeking). It resolves a phone media id through
  `sync_media_locate`: a pulled copy, a phone-captured file, or a pull from
  the desktop on first open. The phone keeps no thumbnails, so `/thumb`
  serves the file. The viewer's Download calls `sync_media_save`, which
  copies into the public `Download/LifeSuvadi` (falling back to the app's own
  folder where Android ≤ 10 refuses without a storage permission).
- The desktop's media manifest leaves out files missing on disk and files
  encrypted at rest (`LLM1`): the phone has no key for those.
- **Never hold the store lock across network I/O**: read state, drop the
  guard, call the transport, re-lock, apply. `Engine` follows this rule by
  construction.
- The KDFs are deliberately slow; `[profile.dev.package."*"]` optimizes
  dependencies so the test suite stays fast without giving up debug builds.

## Calendar events + Tasks (removed)

Calendar events and Tasks were removed from LifeSuvadi. The phone no longer
exposes their commands, pulls or pushes them, or schedules notifications
(the notification plugin is gone). Store migration v5 clears their leftover
sync bookkeeping (outbox ops, merge markers, tombstones, cursors). Stores
created by older builds keep their orphaned `events`/`tasks` tables, because
migrations only ever add; nothing reads those tables now.

Desktop side: `events`/`tasks` are gone from `_SYNC_TABLES`/`_FIELD_GROUPS`
and from `docs/schema/mobile-store.sql`. Phones built before the removal
still ask for them; the desktop answers their pull/bootstrap with an empty,
already-caught-up page (`_RETIRED_ENTITIES`) and rejects their pushes per-op
as "unsupported entity", so an un-upgraded phone keeps syncing everything else.
