# Porting guide: Vue (`web/`) → React (`web-next/`)

`web/` is the read-only reference. The React UI must **look and behave the
same**: same DOM structure, class names, text, `aria-*`, `data-testid`, `title`,
routes, shortcuts and `lifelogr-*` localStorage keys. The Playwright specs in
`tests/` are copies of the Vue ones and must pass unchanged.

You own the files of your area (last section). Do not edit the shared layer,
another area, `package.json` or `vendor/`; if something shared is missing or
wrong, say so in your report.

## Where things go

| Vue | React |
| --- | --- |
| `components/<area>/X.vue` | `components/<area>/X.tsx`, default export `X`, exported `XProps` |
| `<style scoped>` in `X.vue` | `components/<area>/X.css`, imported by `X.tsx` |
| `composables/useX.ts` | `composables/useX.ts` (same name and semantics) |
| `X.test.ts` | `X.test.tsx` next to the file |
| `stores/`, `api/`, `utils/`, `types/`, `styles/main.css` | same paths, **done** |
| `lucide-vue-next` | `lucide-react` (pinned: same drawings) |
| `@vueuse/core` | our hooks, below |

Done and ready to use: all of `components/common` and `components/layout`,
`WhatsNewDialog`, all stores, the HTTP API, and these hooks: `useAutoSave`,
`useCalendar`, `useConfirm`, `useFormat`, `useHotkey`, `useJobProgress`,
`useLongPress`, `useModalFocus`, `useNoteColourStyle`, `usePagination`,
`useUpdateChecker`.

## Props and events: one mechanical rule

Other agents compile against your props, so never improvise a name.

- Props keep their Vue name. Read defaults from `withDefaults`.
- `emit('fooBar', x)` or `'foo-bar'` → **optional** prop `onFooBar?: (x) => void`; call `onFooBar?.(x)`.
- `v-model` → `modelValue` + `onUpdateModelValue`. `v-model:index` → `index` + `onUpdateIndex`.
- Default slot → `children`; slot `name` → prop `nameSlot`; scoped slot → `renderName(args)`.
- `defineExpose` → `ref` is a normal prop (React 19, no `forwardRef`): export `XHandle`, then `useImperativeHandle(ref, () => ({…}))`. Example: `EncryptionBadge.tsx`.

## Vue idiom → here

| Vue | React |
| --- | --- |
| `ref()` only rendered | `useState` |
| `ref()` also read in timers, awaits or listeners | `const [body, setBody, bodyRef] = useStateRef('')`; `bodyRef.current` is up to date right after `setBody` |
| `ref()` never rendered | `useRef` |
| `computed` | plain expression; `useMemo` if costly or its identity matters |
| `watch(src, cb)` / `{ immediate: true }` | `useWatch(value, cb, { immediate })`; skips the first value, latest closure, may return a cleanup |
| `watchEffect` | `useEffect` with honest deps |
| `watchDebounced`, `watchThrottled` | `useWatch` that sets a timer and returns its cleanup |
| `onMounted` / `onUnmounted` | `useMounted(fn)` (may return a cleanup) / `useUnmounted(fn)` |
| `await nextTick()` then DOM | `useLayoutEffect`, or `flushSync(() => setX(…))` in an event handler |
| function passed to timers, listeners, handles | `useStableCallback(fn)`; never call it during render |
| `useLocalStorage(key, def)` | `useLocalStorage` hook → `[value, setValue]`; outside React `readStorage` / `writeStorage`. A `null` default means JSON (`StorageSerializers.object/number`); for a bare string pass kind `'string'` |
| `useWindowSize` | `useWindowSize` |
| template ref | `useRef` + `ref={…}` |
| `:class="[a, { b: c }]"` | `cx(a, { b: c })` from `utils/cx`. Never the kit's `cn` (it drops classes) |
| `v-show` | `style={{ display: cond ? undefined : 'none' }}` |
| `v-html="renderMarkdown(x)"` | `dangerouslySetInnerHTML={{ __html }}` with a memoised `__html`; only sanitised output |
| `@input` / `v-model` on text | `onChange` (fires per keystroke) |
| `@change` on **text** inputs | commit on `onBlur` and Enter, not `onChange` |
| `v-model.number` | keep the string in state, convert on use |
| `@click.self` | `onClick={onSelf(fn)}` from `utils/events` |
| `@keydown.enter` | `if (e.key === 'Enter')`; check `e.nativeEvent.isComposing` where Vue did |
| `.passive`, `.capture`, `wheel`/`touchmove` + `preventDefault` | `addEventListener` in an effect, or `onXCapture` |
| `<Teleport to="body">` | `createPortal(…, document.body)` |
| `<Transition name="x"><div v-if="s">` | `<Transition name="x" show={s}><div>` from `components/common/Transition`; also `TransitionGroup` |
| `defineAsyncComponent` | `React.lazy` inside `<Suspense fallback={null}>` |
| `provide` / `inject` | a context next to the provider (`settings-highlight`, recordings) |
| `@tanstack/vue-virtual` | `@tanstack/react-virtual`, same options |

Traps:

- **Whitespace.** Vue keeps one space where text meets a tag across a newline; JSX drops it. Add `{' '}` where the parent is not flex/grid.
- **Portals bubble** through the React tree. A dialog opened inside a clickable row needs `stopPropagation` (see `ActionMenu.tsx`).
- **StrictMode** mounts twice in dev: every effect needs a cleanup and must survive a re-run.
- **Stale closures.** After an `await`, read `useStateRef` refs or `useXStore.getState()`, not render variables.
- **contenteditable** content belongs to the editor code: React must not render children into it.
- **Do not use `autoFocus`** in modals: it runs before `useModalFocus` records what to restore.
- `Transition` keeps the last child mounted, with its hotkeys and timers, while it fades out. A component child must put its `ref` prop on its root.

## CSS

Copy the scoped block to `X.css` and make it global-safe:

1. Prefix every selector with a class that only this component's root has. If there is none, **add** one to the root (`whats-new-dialog`); never remove or rename an existing class.
2. `:deep(.y)` → plain descendant selector.
3. Transition and keyframe names are global. Taken: `toast`, `modal`, `prompt`, `ai-drawer`, `scribble-slide`, `route-fade`, `splash-fade`, `whats-new-fade`, `am-up`, `title-flash`. If yours clashes (Settings' `toast`), rename it.

Tailwind scans `src/` only. Class names must appear in full in the source.
`@groot/ui` is available, but use it only where the result is pixel-identical;
it then also needs an `@source` line in `main.css`. So far nothing uses it.

## Stores (zustand)

```tsx
const notes = useNotesStore((s) => s.notes)            // in a component: select
const { fetchNotes } = useNotesStore.getState()        // actions are stable
useUiStore.getState().setView('notes')                 // anywhere outside render
useUiStore.setState({ detailPanelOpen: false })        // was: ui.detailPanelOpen = false
```

- Never return a new object or array from a selector; select twice or use `useShallow`.
- Getters are plain state (`ui.showEditor`, `ui.hasDirtyEditor`, `ui.rightPanelWidth`). Never set them.
- State is immutable: replace arrays and objects, never `push` or `splice`.
- Persisted fields write their own `lifelogr-*` key; do not write those keys yourself.
- Server data goes through the stores or `api/`, as in Vue. `react-query` is installed, but no provider is mounted.

## Shared services

- **API**: `import { notesApi } from '../../api/notes'`. Errors are `ApiError`; show `errorMessage(e)`. URLs come from the api modules (`mediaApi.fileUrl(id)`).
- **Toast**: `useToastStore.getState().error('Save failed: …')`.
- **Confirm**: `if (await confirm({ title, message, confirmLabel }))`, from `composables/useConfirm`. **Prompt**: render `<PromptDialog>`. Never use native `confirm` or `prompt`.
- **Hotkeys**: `useHotkey('mod+s', fn, { scope, allowInInput, enabled })`. Scopes: `modal` > `editor` > `global`. List new ones in `shortcutRegistry.ts`.
- **Modals**: `const modal = useModalFocus(open, close)`, then `ref={modal.container} tabIndex={-1} onKeyDown={modal.onKeydown}`.
- **Navigation**: `ui.setView('notes')` resolves false when the user chose to stay. It runs the unsaved-edits guard; Back/Forward and links are guarded too.
- **Unsaved edits**: mirror dirty state into `editorIsDirty` / `notesEditorIsDirty`, register `ui.setNotesEditorFlush(fn)`, and clear both on unmount.
- **Autosave**: `useAutoSave` takes refs (`bodyRef`, …) where Vue took `Ref`s, without `hasEntry`. Unmounting does not cancel a pending save; call `cancelSave()`.
- **Crashes**: a render error in a routed view shows the ErrorBoundary; in a side panel it toasts and the panel disappears.

## AppShell ↔ EntryEditor

`components/entry/entryEditorHandle.ts` is the contract; do not change it.
Implement the handle, and call `onLiveChange({ attachments, entryDate, entryId })`
from an effect whenever one of them changes: the tool drawer renders from it.

## Tests

- Port the area's `*.test.ts` and keep every assertion. Skip `*.mobile.*`, `*.native.*` and Tauri cases.
- `mount` → `render`; `wrapper.find` → `screen`, or `container.querySelector`; `trigger` → `fireEvent`; `emitted()` → a `vi.fn()` callback prop. Composables → `renderHook`; wrap updates in `act`.
- Stores: `beforeEach(() => { localStorage.clear(); resetStores(useUiStore) })`; `const ui = live(useUiStore)` then reads and assigns like a Pinia store (`test/stores.ts`).
- API: `vi.mock('../../api/media', async () => ({ mediaApi: (await import('../../test/apiMocks')).makeMediaApiMock() }))`.
- `vi`, `describe`, … are imported, not global. RTL cleanup is automatic. CSS is not loaded, so transitions end at once.

## Before you finish

From `web-next/`: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`.
Lint allows no warnings. Do not disable `exhaustive-deps`: use `useWatch` or
`useStableCallback`. No `any`, no non-erasable TypeScript (`enum`, parameter
properties).

Then compare with the Vue app in a browser. Vite refuses a second dev server in
one directory; when others run one too, use your own port:
`VITE_BACKEND_PORT=<backend> pnpm dev --port <yours> --strictPort --bypass-lock`.
`pnpm test:e2e` reuses whatever already listens on 5173, so check that it is
this app and not the Vue one.

## Not ported, on purpose

- Mobile: `api/mobile/`, `components/layout/mobile/`, `MobileNotesView`, `LockGate`, `useMobileAutoSync`, and every `isMobile` branch.
- Desktop shell: `ShutdownOverlay`, `SystemHealthBanner`, `useTauriDragDrop`, `useScreenSnip`, `SnipOverlay`, `api/camera.ts`, `fileDialog`'s `pickPath`/`pickFolder`/`uploadFileAs`/`pickAndUploadJson`, and the Ctrl+N / Ctrl+Shift+N hotkeys.
- `utils/runtime.ts`: there are no flags. Take the branch for `isMobile`, `isTauri`, `isDesktop` = false; `caps.shellPaths`, `sync`, `appLock`, `healthBanner`, `nativeCamera` = false; all other `caps` = true. Delete the dead branch.

## Placeholders and who replaces them

Each exists at its final path with its real props. Files marked * are used by
another area: keep their props exactly.

| Area | Replace | Also create |
| --- | --- | --- |
| Editor core | `editor/EditorToolbar`*, `editor/EditorContextMenu`*, `editor/TagAutocomplete`*, `composables/aiToolRegistry.ts`* (keep the exported types) | `useRichTextEditor`*, `useEditorHistory`, `useFindReplace`, `useAiTools`, `useInlineTags`*, `useInlineWikiLinks`*, `useMarkdownPreview`*, `useResizableMedia`*, `useInlineMediaEmbed`*, `usePasteMedia`*, `useDragDrop`*, `useDraftRecovery`* |
| Journal | `calendar/CalendarGrid`, `entry/EntryEditor`, `entry/EntryDetail`, `entry/AiDrawerPanel`*, `entry/AttachmentsPanel`, `entry/ContextDrawerPanel` | the rest of `calendar/`, `entry/`, `templates/`; `useAttachments` |
| Notes | `notes/NotesView` | the rest of `notes/`; `useNotesTreeDrag` |
| Media, recordings, scribble | `media/MediaTimelineView`, `media/MediaGrid`*, `media/MediaViewer`*, `media/CameraCapture`*, `recordings/EntryRecordings`*, `recordings/FloatingRecorder`*, `recordings/FloatingPlayback`*, `scribble/ScribblePad` | `media/VideoThumb`; `useRecordings`*, `useCameraCapture`* |
| Timeline, search, trash | `timeline/TimelineView`, `search/SearchPalette`, `trash/TrashView` | |
| Settings | `settings/SettingsView` | the rest of `settings/` (except `WhatsNewDialog`) |

`EditorToolbar` lost two Vue props: `ui` (it reads the store) and `isDesktop`.
The last area to land deletes `components/Placeholder.tsx`.

## Editor core API

The shell owns the text and the textarea, and shares them as one buffer
(`EditorBuffer`, `composables/editorBuffer.ts`):

```tsx
const [body, setBody, bodyRef] = useStateRef('')
const textarea = useRef<HTMLTextAreaElement>(null)
const buffer = { body: bodyRef, setBody, textarea } // the ref, not the string
const core = useRichTextEditor({ ...buffer, onChange: markChanged, onSave: save })

<textarea
  ref={textarea}
  value={body}
  onChange={(e) => { setBody(e.target.value); core.onInput(); tags.onInput(); wiki.onInput() }}
  onKeyDown={core.onTextareaKeydown}
  onKeyDownCapture={(e) => { if (wiki.onKeydown(e) || tags.onKeydown(e)) return; core.onShortcutKeydown(e) }}
  onKeyUp={core.cacheSelection} onMouseUp={core.cacheSelection} onSelect={core.cacheSelection}
  onFocus={core.clearSelCache} onBlur={core.startSelCache} onPaste={onPaste}
/>
```

Rules for all of them:

- Call the hooks in the component that owns the `useStateRef`: they notice edits because it re-renders. `buffer` itself may be a new object each render, but its three members must never change.
- `x.value` of the Vue refs is now plain `x`: `core.showFind`, `core.aiResult`. To write: `core.setShowFind(v => !v)`, `setFindQuery`, `setReplaceQuery`. In listeners and after an `await` read `core.showFindRef.current` / `findQueryRef`.
- Every returned function is stable and never stale, so it may go into effect deps. Destructure it first (`const { resetHistory } = core`): `core` is a new object each render.
- Callback options (`onChange`, `onSave`, `onPick`, `upload`, `runOcr`, `onResize`, …) may be inline closures; the latest one runs.
- Caret work after `setBody`: `core.nextTick(() => { el.selectionStart = … })`, not `requestAnimationFrame` or `setTimeout`. It runs after the commit, before paint, in call order. `useNextTick()` gives the same outside the core.
- `setBody` alone is a programmatic load: no `onChange`, no undo step. Follow a load with `core.resetHistory()` (in the effect or handler, never during render), and an edit with `core.onInput()`. As in Vue, find/replace does not call `onChange`, and neither do Enter on an empty list item and Shift+Tab.

| Hook | Signature and notes |
| --- | --- |
| `useRichTextEditor` | `({ ...buffer, onChange?, onSave? })` → selection (`cacheSelection`, `startSelCache`, `clearSelCache`, `getSelection`, `getSelectionRaw`, `applyToSelection`), formatting (`wrap`, `prependLine`, `insertAtCursor`, `insertTable`, `makeDivider`, `actions`, `activeFormats`, `computeFormats`), `nextTick`, `onTextareaKeydown`, `onShortcutKeydown`, `onInput`, plus everything of the next three. **`actions.h4` and `actions.paragraph` are built in**: do not port the shells' copies. `getSelection()` may be called during render. |
| `useEditorHistory` | `(buffer)` → `{ undoStack, redoStack, pushHistory, doUndo, doRedo, resetHistory }`; the stacks are arrays (`undoCount={core.undoStack.length}`). |
| `useFindReplace` | `(buffer, pushHistory)` → `{ showFind, findQuery, replaceQuery, findIndex, findCount, set…, jumpToMatch, replaceOne, replaceAll }`. As in Vue, `findCount` updates on a jump or replace, not while typing the query. |
| `useAiTools` | `({ ...buffer, getSelection, applyToSelection, cachedSelStart, cachedSelEnd, pushHistory, markDirty })` → `aiLoading`, `aiToolActive`, `aiResult`, `aiResultMode`, `aiParamValue`, `aiTruncation`, `runAiTool`, `aiResultReplace/Insert/Retry/Copy`, `applyToolParam`, `clearAiResult`. Only the core calls it. |
| `useInlineTags` | `({ ...buffer, tags, onChange?, onPick? })`, `tags` is the array → `{ active, query, rows, activeIndex, coords, onInput, onKeydown, pick, close, scheduleClose }`. Memoise a filtered `tags`. `onKeydown` returns true when it consumed the key. |
| `useInlineWikiLinks` | `({ ...buffer, notes, onChange? })`, the same shape without `query`. |
| `useMarkdownPreview` | `(body, active = true, debounceMs = 300)`, both **values** → `{ renderedPreview, previewHtml }`. Use `dangerouslySetInnerHTML={previewHtml}` as is: a new object each render would wipe the resize wraps. Memoise a derived body (`useMemo(() => wikiLinksToMarkdown(body), [body])`). |
| `useResizableMedia` | `({ storageKey, ocrButton?, maxInline?, onOcr?, onMediaDblClick?, onResize? })` → `{ wrapResizableMedia, onPreviewClick, onPreviewDblClick, disconnect }`. `storageKey`, `ocrButton`, `maxInline` are read once. Run `if (showPreview) wrapResizableMedia(previewEl.current)` in a `useLayoutEffect` on `[renderedPreview, showPreview]`; repeating it is safe. |
| `useInlineMediaEmbed` | `<T extends { id: number }>({ applyText, upload, fileUrl, runOcr, showPreview })` → `{ embedMarkdownFor, embedFile }`, plus `MAX_INLINE_MEDIA`, `kindForMime`. Pass `core.applyToSelection` as `applyText`. The dropped-path options are gone (desktop only). |
| `usePasteMedia` | `({ uploadMedia, applyText })` → `{ onPaste }`. |
| `useDragDrop` | `()` → `{ isDragging, handlers }`. Names are unchanged: `onDragEnter={handlers.onDragenter}`; `handlers.onDrop(e)` returns the accepted files. |
| `useDraftRecovery` | the Vue options, still **getters** (they run from timers and on unmount): `body: () => bodyRef.current`. → `{ pendingDraft, flush, clear, restore, discard }`, plus `clearNoteDrafts(noteId)`. The stored draft is compared on the first render, so initialise the buffers and `saved*` refs from the note in `useStateRef`, not in an effect. |

`getSelectionRaw`, `applyToSelection` and the AI apply paths use the cached
selection while the textarea has no focus, so wire the five selection events.
