# Mobile conventions

Loaded when working under `mobile/`. Project-wide rules (including the synced-entity
registry contract) stay in the root `AGENTS.md`; the phone's Vue UI has its own
guide in `mobile/ui/CLAUDE.md`.

- **Mobile sync engine (Phase E):** the phone half of
  `docs/design/sync-protocol.md` is `mobile/src-tauri/core/src/sync/` with a
  transport-injected dispatch (`sync::dispatch`) separate from the store
  commands. Mutating entries/notes commands MUST enqueue a `sync_outbox` op
  (inside the same transaction) or their changes never reach the desktop;
  field groups mirror the desktop's `_FIELD_GROUPS`. All crypto is
  byte-exact with `sync_service.py`/`encryption_service.py` and pinned by
  `mobile/src-tauri/core/tests/sync_roundtrip.rs` vectors — regenerate
  those from Python when a primitive changes. See `mobile/README.md`.
