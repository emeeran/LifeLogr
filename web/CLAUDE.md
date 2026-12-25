# Web UI conventions (React)

Loaded when working under `web/`. Project-wide rules stay in the root `AGENTS.md`.
This app is served by the Python backend and embedded in the Go binary. The phone
app has its own UI, the older Vue app in `mobile/ui/`: a change to shared
behaviour is made in both.

**Stack:** React 19, zustand, react-router 7, Tailwind 4, Vite, Vitest, pnpm.
**Checks:** `pnpm typecheck && pnpm lint && pnpm test && pnpm build`; e2e with
`pnpm test:e2e` (needs a backend on :8000; it reuses whatever listens on :5173).

## Layout

- `src/components/<area>/X.tsx` (default export `X`, exported `XProps`), its styles
  in `X.css` and its test in `X.test.tsx` beside it. There is no `views/`; routes are
  in `src/router.tsx`.
- `src/composables/useX.ts` hooks, `src/stores/` zustand, `src/api/` one module per
  domain, `src/utils/`, `src/types/`.
- `vendor/groot/`, `vite.groot.ts`, `tsconfig.groot.json` and `embed.go` are
  **read-only**: synced from groot-go. Fix them there, then `make groot-sync`.
- `public/.gitkeep` is copied to `dist/` by every build, so `go:embed` always finds
  `dist/` and git stays clean. Keep both files.

## Components

- `v-model`-style pairs are `modelValue` + `onUpdateModelValue`; other events are
  optional `onFooBar` props. Imperative handles: `ref` as a normal prop plus
  `useImperativeHandle` (see `EncryptionBadge.tsx`).
- Join classes with `cx` (`utils/cx`), not the kit's `cn`, which drops classes.
- Class names, `aria-*`, `data-testid` and `lifelogr-*` localStorage keys are relied
  on by CSS, the Playwright specs and saved settings: do not rename them casually.
- Portals bubble through the React tree: a dialog inside a clickable row needs
  `stopPropagation` (see `ActionMenu.tsx`). No `autoFocus` in modals; use
  `useModalFocus`.
- `dangerouslySetInnerHTML` only with sanitised output (`renderMarkdown`,
  `useMarkdownPreview`), memoised.
- Confirm with `confirm()` from `composables/useConfirm`, prompt with
  `<PromptDialog>`; never the native ones. Errors: `errorMessage(e)` in a toast.

## Hooks

- Lint allows no warnings, and `exhaustive-deps` is never disabled. Use
  `useWatch(value, cb)` for "when this changes", `useStableCallback` for functions
  handed to timers and listeners, `useMounted` / `useUnmounted` for lifecycle.
- State also read in a timer, listener or after an `await` is
  `const [x, setX, xRef] = useStateRef(…)`; read `xRef.current` there.
- StrictMode mounts twice in dev: every effect needs a cleanup.
- New shortcuts: `useHotkey` with a scope, listed in `shortcutRegistry.ts`.
- **Editor:** the shell owns the text and the textarea and shares them as one
  `EditorBuffer` (`composables/editorBuffer.ts`) with `useRichTextEditor` and the
  inline-tag, wiki-link and media hooks. `setBody` alone is a programmatic load:
  follow it with `resetHistory()`, and an edit with `onInput()`. Move the caret in
  `core.nextTick`. `components/entry/entryEditorHandle.ts` is the contract between
  `AppShell` and `EntryEditor`.
- **Notes autosave** (`lifelogr-notes-autosave`, `lifelogr-autosave-interval`): hosts
  call the editor's `flush()` before switching notes, and the router guard calls
  `ui.flushNotesEditor()` first, so the unsaved-changes prompt only appears for edits
  that could not be saved.
- **Notes menus are data:** row, note and page actions go through `ActionMenu.tsx`.

## Stores

- Select in components (`useNotesStore((s) => s.notes)`); use `getState()` for actions
  and outside render. A selector never returns a new object or array: select twice or
  use `useShallow`.
- State is immutable. Derived fields (`ui.showEditor`, `ui.hasDirtyEditor`) are never
  set, and persisted fields write their own `lifelogr-*` key.
- Navigate with `ui.setView(…)`: it runs the unsaved-edits guard.

## CSS

`X.css` is global: prefix every selector with a class only that component's root has,
and give transitions and keyframes unique names. Tailwind scans `src/` only, so class
names must appear in full; using an `@groot/ui` component needs an `@source` line in
`styles/main.css`.

## Tests

`vi`, `describe`, … are imported. Reset stores with `resetStores` and `live` from
`test/stores.ts`; mock API modules with `test/apiMocks.ts`. CSS is not loaded.

## Pinned versions

| Package | Why |
| --- | --- |
| `lucide-react` 1.0.0 | same icon drawings as the phone's `lucide-vue-next` 1.0.0 |
| `marked` 18.0.3, `dompurify` 3.4.7 | they decide how stored text renders and what HTML is let through; `marked` matches the phone's. Upgrade on purpose, not by range |
| `@playwright/test` 1.63.0 | each release needs its own Chromium build; this one matches the preinstalled browser |
| `typescript` 6 | `typescript-eslint` supports `<6.1.0` |
| `pnpm` 10.28 (`packageManager`) | the version used here, in CI and in the `Dockerfile` |

groot-go's own `web/package.json` is ahead of these (TypeScript 7, newer lucide): do
not let a sync raise them unnoticed.
