# Phone UI conventions (Vue)

Loaded when working under `mobile/ui/`: the Vue 3 + Pinia SPA the Tauri Android
shell embeds. Project-wide rules stay in the root `AGENTS.md`, the sync engine's
in `mobile/CLAUDE.md`. The web UI is the React app in `web/`: a change to shared
behaviour is made in both.

- **npm, not pnpm:** `npm ci`, `npx vue-tsc -b`, `npm test`, `npm run lint`,
  `npm run build`; from the root, `make phone-ui-check` / `make phone-ui-build`.
- **Two build modes:** plain (browser, HTTP API) and `VITE_APP_PLATFORM=mobile`
  (`invoke()` store adapter in `src/api/mobile/`), which
  `mobile/scripts/build-frontend.sh` stamps. Both must keep building.

- **Notes autosave** (debounced, `lifelogr-autosave-interval`; toggle
  `lifelogr-notes-autosave`, default on). Hosts call the editor's `flush()` before
  switching notes and the router guard calls `ui.flushNotesEditor()` first, so the
  unsaved-changes prompt only appears for edits that genuinely weren't saved.
- **Notes menus are data:** row / note / page actions go through
  `components/common/ActionMenu.vue` (floating menu on desktop, bottom sheet on
  mobile; right-click or long-press via `composables/useLongPress.ts`). Gate
  platform-specific UI on `caps` from `utils/runtime.ts`, never on `isTauri`
  (it is also true in the Android shell).
