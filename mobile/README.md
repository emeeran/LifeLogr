# LifeLogr Mobile (Android)

Tauri v2 Android shell around the shared Vue SPA with an **on-device SQLite
store** (no Python backend on the phone — see `PRD-mobile.md` §5, architecture
Option D). Sync to the paired desktop is E2E-encrypted (P4, contract in
`docs/plans/sync-protocol.md`).

## Layout

```
mobile/
├── PRD-mobile.md            # owner's PRD — scope, FRs, risks
├── scripts/build-frontend.sh  # frontend build recipe (stamps VITE_APP_PLATFORM=mobile)
└── src-tauri/
    ├── src/store/           # on-device SQLite (rusqlite bundled, FTS5)
    ├── src/commands/        # Tauri command surface (= the REST shapes)
    ├── tauri.conf.json      # frontendDist ../../frontend/dist, mobile CSP
    └── gen/android/         # committed Android project (build outputs ignored)
```

The frontend's mobile seam: `frontend/src/utils/runtime.ts` (runtime +
capability flags) and `frontend/src/api/mobile/router.ts` (REST path →
`invoke()` mapping; un-routed paths throw `ApiError 404` — that is the
desktop-feature gate).

The canonical store DDL is `docs/schema/mobile-store.sql` — single source of
truth, compiled into the app via `include_str!`.

## Toolchain (one-time)

```bash
# env (also appended to ~/.zshrc by setup)
export ANDROID_HOME=$HOME/Android/Sdk
export NDK_HOME=$ANDROID_HOME/ndk/26.3.11579264
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
export PATH=$PATH:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools

rustup target add aarch64-linux-android   # tauri android init adds the rest
```

## Build & install

```bash
cd mobile
cargo tauri android build --apk --debug      # → gen/android/app/build/outputs/apk/
adb install -r mobile/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

Debug builds are unsigned-but-installable (debug keystore). Release signing
(keystore + `cargo tauri android build --apk`) is documented at P5.

Logs: `adb logcat | grep -i lifelogr` (or `--pid` of the WebKit/WebView
process). Crashes beyond the app log live in `adb logcat -b crash`.

## Tests

```bash
cd mobile/src-tauri && cargo test            # store CRUD, FTS, tombstones, merge
cd frontend && npx vitest run src/api/mobile  # router table + error contract
```

## On-device smoke checklist

Run after each phase gate (PRD §10 exit criteria):

- [ ] Cold start < 2 s; no CSP violations in logcat
- [ ] New entry in ≤ 2 taps (FAB → type → Save)
- [ ] Entry survives kill + relaunch (drafts write-through, store durable)
- [ ] Trash: soft delete → browse → restore; purge removes media files
- [ ] Search (FTS5) returns hits; quoted operators in query can't break it
- [ ] (P2) photo attach offline → thumbnail renders from `media://`
- [ ] (P2) voice record → play back after relaunch
- [ ] (P3) reminder fires with app swiped away; fires after reboot; catch-up on relaunch
- [ ] (P3) app lock engages on background, biometric unlocks
- [ ] (P4) pairing via QR; kill-and-resume sync mid-transfer loses nothing
- [ ] (P4) simultaneous phone+desktop edit → visible merge marker, never silent loss
- [ ] Network audit: zero hosts contacted besides the paired desktop

## Memory discipline

This machine and the phone both OOM easily: thumbnails-by-default everywhere
(`media://thumb/{id}`), full blobs only on explicit open, no unbounded
galleries (see the 2026-11-19 OOM fixes on the desktop side — same rules,
double enforcement on mobile).
