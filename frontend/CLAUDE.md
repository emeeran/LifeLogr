# Frontend conventions

Loaded when working under `frontend/`. Project-wide rules stay in the root `AGENTS.md`.

- **Notes autosave** (debounced, `lifelogr-autosave-interval`; toggle
  `lifelogr-notes-autosave`, default on). Hosts call the editor's `flush()` before
  switching notes and the router guard calls `ui.flushNotesEditor()` first, so the
  unsaved-changes prompt only appears for edits that genuinely weren't saved.
- **Notes menus are data:** row / note / page actions go through
  `components/common/ActionMenu.vue` (floating menu on desktop, bottom sheet on
  mobile; right-click or long-press via `composables/useLongPress.ts`). Gate
  platform-specific UI on `caps` from `utils/runtime.ts`, never on `isTauri`
  (it is also true in the Android shell).
