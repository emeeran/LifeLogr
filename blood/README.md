# LifeSuvadi in Blood

A port of LifeSuvadi to [Blood](https://github.com/anomalyco/blood), kept beside the existing app. It shares no data with it.
**It is not a replacement yet:** see "Not ported".

Blood 0.0.28 is pre-alpha and its makers promise no compatibility before 1.0. Keep nothing here you cannot lose.

## Run

Put `~/.blood/bin` on `PATH`, then from this folder:

    scripts/build-web.sh && build/lifelogr-server     # http://127.0.0.1:8790
    scripts/build-apk.sh                              # build/lifelogr-blood.apk (arm64, Android 9+)

The server takes `[DATA_DIR] [WEB_DIR] [PORT]`; data defaults to `~/.local/share/lifelogr-blood`.
The APK is signed with a debug key unless `LIFELOGR_KEYSTORE` and `LIFELOGR_KEYSTORE_PASS` are set. It installs as
`com.lifelogr.blood`, next to the real app.

## Check

    blood check && blood lint && blood test
    scripts/gen-schema.sh --check
    for c in checks/*.py; do python3 "$c"; done       # needs build-web.sh first

## Layout

- `core`: storage and rules. `dispatch(command, json)` answers the 40 commands of the Rust phone core.
- `server`: HTTP on the loopback address only. `view`: the one UI, used by `web` (WebAssembly) and `android` (no network).

## Not ported

- **No screen yet, API only:** notebooks, note pages, tag editing, templates, backlinks, calendar, on this day, statistics,
  merging, saved drafts, search across entries and notes.
- **Nothing yet:** encryption, photos and files, voice and video, OCR, AI tools, semantic search, backup and cloud sync,
  phone-to-desktop sync, import and export, web clips, settings, and moving existing LifeSuvadi data over.

Hashtags differ on purpose: whole Tamil words are kept (`#தமிழ்`), where the Python app cuts them short.
