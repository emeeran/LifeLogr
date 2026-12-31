# LifeSuvadi in Blood

A port of LifeSuvadi to [Blood](https://github.com/anomalyco/blood), kept beside the existing app. It never opens that app's
data; an import copies from it. **It is not a replacement yet:** see "Not ported".

Blood 0.0.28 is pre-alpha and its makers promise no compatibility before 1.0. Keep nothing here you cannot lose.

## Run

Put `~/.blood/bin` on `PATH`, then from this folder:

    scripts/build-web.sh && build/lifelogr-server     # http://127.0.0.1:8790
    scripts/build-apk.sh                              # build/lifelogr-blood.apk (arm64, Android 9+)

The server takes `[DATA_DIR] [WEB_DIR] [PORT]`; data defaults to `~/.local/share/lifelogr-blood`.
The APK is signed with a debug key unless `LIFELOGR_KEYSTORE` and `LIFELOGR_KEYSTORE_PASS` are set. It installs as
`com.lifelogr.blood`, next to the real app.

## Bring in an existing journal

Settings → Data → Import. The server takes the path of a journal folder, a `lifelogr.db` or a `.tar.gz` backup; the phone takes
a backup or `.db` file. The original is only read. A second import adds only what is new, and attached files missing from the
original are counted in the result.

## Locking

Locking an entry or note encrypts its text, pages and mood with AES-256-GCM under a passphrase, in the format the existing app
uses, and removes readable copies from drafts, the search index and freed database pages.

- **The cryptography bindings are unaudited**, by their own makers' account. Do not rely on them for anything serious.
- Titles, dates, tags and attached files stay readable. A forgotten passphrase cannot be recovered.

## Check

    blood check && blood lint && blood test
    scripts/gen-schema.sh --check
    for c in checks/*_check.py; do python3 "$c"; done       # needs build-web.sh first

`store_check.py` builds its sample journal with the existing app's own code, so it also needs `backend/.venv` (`uv sync`).
Set `LIFELOGR_SERVER` to test another server build. `DEV=1 scripts/build-apk.sh` is quicker to build and slower to run.

## Layout

- `core`: rules and SQL; `dispatch(command, json)` answers every command that needs only the database.
- `store`: what also needs files or cryptography: locking, attachments, import. `run(dir, command, json)` falls through to `core`.
- `view`: the one UI, drawn to match the existing app's desktop and phone layouts. `web` (WebAssembly) and `android` (no network) are its shells; `server` is HTTP on the loopback address only.

## Not ported

Voice and video recording, OCR, AI tools, semantic search, making backups and cloud sync, phone-to-desktop sync, export,
web clips, weather, find and replace, tag merging, and the desktop package. Their buttons are drawn, because the screens copy the
existing app's, and say "not in this version yet". Templates can be added and deleted but not edited.

Hashtags differ on purpose: whole Tamil words are kept (`#தமிழ்`), where the Python app cuts them short.
