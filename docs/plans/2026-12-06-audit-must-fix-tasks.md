# Audit Must-Fix Tasks (2026-12-06)

Seven Must-Fix findings from the 2026-12-06 repo audit (report in session log).
Each task lists the exact change and the test that proves it. Verification gate
at the bottom — all three suites green before a box is checked.

Status after implementation (2026-12-06): all 7 implemented. Backend 1305
pytest + ruff + mypy green; frontend 605 vitest + vue-tsc + eslint green;
mobile core 51 cargo tests + `cargo check` (shell) green; desktop 9 cargo
tests green. Two residual notes: task 5 ships the sha256-verification tier
(confidentiality on the LAN still open, see below); task 6's overlay behaviour
is verified by code-reading + the unit test, not yet by a manual X-click run.

- [x] **1. Pull-skip path spins forever** — `mobile/src-tauri/core/src/sync/mod.rs:499-508`
  - [x] Change the `continue` after `skipped.push(entity)` to `break` (it
        currently targets the inner paging loop; the guard never clears).
  - [x] Test: `skipped_parent_dependents_finish_the_run` — the fake hook is
        now a list (`reject_entities`) and also rejects `bootstrap/{entity}`;
        rejecting `tags` 400s its changes AND bootstrap, the dependents skip,
        and the run finishes.

- [x] **2. Junction bootstrap drops pages past page 1** — `mod.rs:687-690` + `backend/app/services/sync_service.py:1372-1377`
  - [x] Phone: `after_id` is now `Option<Value>` — the desktop's junction
        string `"k0,k1"` passes through verbatim; a page whose cursor does
        not advance ends the loop (a buggy/hostile desktop cannot page
        forever either).
  - [x] Test: the fake now returns the REAL desktop's shapes (string
        composite cursors for junctions, int for single-key);
        `bootstrap_junctions_page_completely` seeds 250 junctions (2 pages)
        and asserts all 251 land.

- [x] **3. One crafted LAN reply bricks sync (panic → poisoned lock)** — `sync/crypto.rs:75-82` + `mod.rs:402`
  - [x] `open_envelope` rejects a nonce whose decoded length ≠ 12 bytes with
        the normal 401-shaped error, before `aes_gcm_decrypt`.
  - [x] Test: `crypto_matches_the_desktop_python` gained short-nonce +
        16-byte-nonce assertions (Err, not panic).

- [x] **4. Encrypt-push can silently overwrite a newer desktop edit** — `mod.rs:1292-1298`
  - [x] `encrypt_item` snapshots `base_updated_at` BEFORE the UPDATE
        (mirrors `decrypt_item`).
  - [x] Test: `encrypt_push_conflicts_with_newer_desktop_edit` — desktop
        edits at `2026-12-03 09:00:00` (after the pull, before any test
        machine's wall clock), phone encrypts, push conflicts, the desktop's
        newer text survives.

- [x] **5. Media pulls have no integrity check** — `mobile/src-tauri/core/src/sync/media.rs:225-255` + `backend/app/routers/sync.py:229-290`
  - [x] Desktop `media/pull` now returns the blob's `X-Sync-Media-Sha256`
        header (bytes already in memory — cheap).
  - [x] Transport seam: `get_binary` returns response headers (trait +
        `HttpTransport` + `NoopTransport` + `MockTransport`).
  - [x] Phone `pull_one` verifies the digest and refuses a mismatched
        transfer (row not marked `ready`).
  - [x] Test: `MockTransport::with_binary` gives the fake a real media route
        (was hard-404 — zero coverage before); `sync_media_pull_verifies_
        digest` covers good → stored/ready and corrupted-in-transit → refused.
  - **Residual (documented in the audit):** the raw-byte pull is still
    cleartext on the LAN — integrity is now checked, confidentiality is not.
    Full fix = enveloped 1 MiB chunks per protocol §FR-20.

- [x] **6. Closing the app can orphan an unauthenticated backend** — `desktop/src-tauri/src/main.rs`
  - [x] `on_window_event` intercepts `CloseRequested` (`prevent_close`) and
        runs `begin_shutdown` while the webview is still alive — the
        ShutdownOverlay can now render on the X-click path; `ExitRequested`
        stays wired for the SIGTERM path; `SHUTDOWN_STARTED` keeps the two
        triggers idempotent.
  - [x] `stop_backend`: the grace loop also waits on the tracked child, and
        the SIGKILL stage fires when the port is held OR the child survives
        (`needs_sigkill` + `sidecar_pid_alive` — cmdline-checked, so a
        recycled pid is never killed). Smaller than the /proc child-scan the
        plan suggested: the tracked handle already IS the child, and it
        covers the same boot window.
  - [x] Test: `boot_window_still_sigkills_the_child` pins the regression
        (port free + child alive → SIGKILL).
  - **Residual:** "X-click during a backup shows the overlay" should be
    confirmed once in the running app (needs a GUI session).

- [x] **7. Phone mic stays hot after leaving an entry** — `frontend/src/composables/useRecordings.ts`
  - [x] `teardownCapture`: desktop keeps the remote stop; mobile stops the
        LOCAL MediaRecorder + releases its tracks, uploading the partial
        clip to the OLD entry id (the watch now captures `oldId`); a clip
        with no saved entry is discarded.
  - [x] Test: `useRecordings.mobile.test.ts` — entry switch and unmount both
        stop the recorder, release every track, upload to the old entry, and
        never call the route-less desktop stop.

## Verification gate

`cd mobile/src-tauri && cargo test -p lifelogr-core && cargo check` —
**51 tests + check green** (network required for crates.io: available today).
`cd backend && uv run pytest` — **1305 green** (+ ruff, mypy).
`cd frontend && npm run test` — **605 green** (+ vue-tsc, eslint).
