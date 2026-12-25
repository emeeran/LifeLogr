/**
 * NoteEditor — one open note: title, page tabs, markdown editor / preview,
 * tags, backlinks and autosave. The host keys it by note id.
 */
import {
  lazy,
  Suspense,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
  useEffect,
} from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  Download,
  Eye,
  FolderInput,
  Hash,
  List,
  Loader,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { blobRequest } from '../../api/client'
import { notesApi } from '../../api/notes'
import { useCameraCapture } from '../../composables/useCameraCapture'
import { useDragDrop } from '../../composables/useDragDrop'
import { clearNoteDrafts, useDraftRecovery } from '../../composables/useDraftRecovery'
import { MAX_INLINE_MEDIA, useInlineMediaEmbed } from '../../composables/useInlineMediaEmbed'
import { useInlineTags } from '../../composables/useInlineTags'
import { useInlineWikiLinks } from '../../composables/useInlineWikiLinks'
import { useLocalStorage } from '../../composables/useLocalStorage'
import { useMarkdownPreview } from '../../composables/useMarkdownPreview'
import { useMounted } from '../../composables/useMounted'
import { useNoteColourStyle } from '../../composables/useNoteColourStyle'
import { usePasteMedia } from '../../composables/usePasteMedia'
import { useResizableMedia } from '../../composables/useResizableMedia'
import { useRichTextEditor } from '../../composables/useRichTextEditor'
import { useStableCallback } from '../../composables/useStableCallback'
import { useStateRef } from '../../composables/useStateRef'
import { useWatch } from '../../composables/useWatch'
import { useNotesStore } from '../../stores/notes'
import { useTagsStore } from '../../stores/tags'
import { useToastStore } from '../../stores/toast'
import { useUiStore } from '../../stores/ui'
import type {
  NoteFolderResponse,
  NoteMediaResponse,
  NoteResponse,
  TagResponse,
} from '../../types'
import { deriveTitle } from '../../utils/autoTitle'
import { getCaretCoordinates } from '../../utils/caretCoords'
import { compressPhoto } from '../../utils/compressImage'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'
import { saveFile } from '../../utils/fileDialog'
import { flattenFolderTree } from '../../utils/folderTree'
import { portableMediaUrl } from '../../utils/markdown'
import { applyMediaSize, insertOcrBelowImage } from '../../utils/markdownMedia'
import { COLOR_SWATCHES, colorPatchValue, noteColorValue, pageTint } from '../../utils/noteColors'
import { noteSavePayload } from '../../utils/noteEditorDiff'
import {
  extractOutline,
  parseNoteHref,
  toggleTaskAt,
  wikiLinksToMarkdown,
  type OutlineItem,
} from '../../utils/noteMarkdown'
import { extractHashtags } from '../../utils/tags'
import ActionMenu, { type ActionMenuItem } from '../common/ActionMenu'
import ConfirmDialog from '../common/ConfirmDialog'
import EncryptionBadge from '../common/EncryptionBadge'
import EditorContextMenu from '../editor/EditorContextMenu'
import EditorToolbar from '../editor/EditorToolbar'
import TagAutocomplete from '../editor/TagAutocomplete'
import AiDrawerPanel from '../entry/AiDrawerPanel'
import NoteBacklinks from './NoteBacklinks'
import NoteOutline from './NoteOutline'
import NotePageTabs from './NotePageTabs'
import NoteTagPicker from './NoteTagPicker'
import { useAskConfirm } from './useAskConfirm'
import './NoteEditor.css'

// On-demand dialogs/overlays: lazy so their code is only fetched when first
// opened, not with the editor.
const EmojiPicker = lazy(() => import('../common/EmojiPicker'))
const WebClipModal = lazy(() => import('./WebClipModal'))
const CameraCapture = lazy(() => import('../media/CameraCapture'))
const MediaViewer = lazy(() => import('../media/MediaViewer'))

/** Lets the host (NotesView) save before it switches notes. */
export interface NoteEditorHandle {
  /** Live: up to date right after an awaited `flush()`. */
  readonly isDirty: boolean
  saveNow: () => Promise<void>
  /** Implicit save on a switch / leave (no-op with autosave off). */
  flush: () => Promise<void>
}

export interface NoteEditorProps {
  ref?: Ref<NoteEditorHandle>
  note: NoteResponse
  folders: NoteFolderResponse[]
  allTags: TagResponse[]
  onDeleted?: () => void
  onTagCreated?: () => void
  onNewNote?: () => void
  /** Follow a [[link]] / backlink: the host switches notes (saving first). */
  onOpenNote?: (id: number) => void
}

type ViewMode = 'edit' | 'split' | 'preview'
type SaveStatus = { kind: 'saving' | 'dirty' | 'error' | 'saved' | 'idle'; text: string }

const VIEW_MODES = [
  { mode: 'edit', label: 'Edit', Icon: Pencil },
  { mode: 'split', label: 'Side-by-side preview', Icon: Columns2 },
  { mode: 'preview', label: 'Preview', Icon: Eye },
] as const

function findNoteByTitle(title: string) {
  const want = title.trim().toLowerCase()
  return useNotesStore
    .getState()
    .notes.find((n) => (n.title ?? '').trim().toLowerCase() === want)
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** CSV/TSV text → markdown table (dropped .csv files; clipboard tables are
 *  handled by usePasteMedia). */
function delimitedToMarkdown(text: string): string {
  const lines = text
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => l.length > 0)
  if (lines.length < 2) return ''
  const delim = lines[0].includes('\t') ? '\t' : ','
  const grid = lines.map((l) => l.split(delim))
  const cols = Math.max(...grid.map((r) => r.length))
  const row = (cells: string[]) => `| ${cells.join(' | ')} |`
  const [head, ...rest] = grid.map((r) =>
    row(Array.from({ length: cols }, (_, i) => (r[i] ?? '').trim().replace(/\|/g, '\\|'))),
  )
  return [head, row(Array(cols).fill('---')), ...rest].join('\n')
}

export default function NoteEditor({
  ref,
  note,
  folders,
  allTags,
  onDeleted,
  onTagCreated,
  onNewNote,
  onOpenNote,
}: NoteEditorProps) {
  const { isDragging, handlers: dragHandlers } = useDragDrop()
  const { askConfirm, confirmDialog } = useAskConfirm()
  /** The latest `note` prop, for code after an await. */
  const latestNote = useStableCallback(() => note)

  // ── Page tabs ──────────────────────────────────────────────────────────────
  // null = the "Main" tab (the note's own title/body, encrypted + FTS-backed).
  // Otherwise the id of a NotePage row.
  const [activePageId, setActivePageId, activePageIdRef] = useStateRef<number | null>(null)
  const activePage = note.pages.find((p) => p.id === activePageId) ?? null
  const isMain = activePageId === null
  // A locked note hides every tab's text, not just Main: locking encrypts the
  // pages' bodies with the note's passphrase too.
  const bodyLocked = note.is_encrypted

  // Colour band behind the title (Settings → Appearance → "Band"): the main page
  // shows the note's colour (else its notebook's), a page shows its own tab
  // colour, so the header matches the tab you are on.
  const { band } = useNoteColourStyle()
  const folderColor = useNotesStore((s) => s.folders.find((f) => f.id === note.folder_id)?.color)
  const headerTint = !band
    ? null
    : activePage
      ? pageTint(activePage)
      : (noteColorValue(note.color) ?? noteColorValue(folderColor))

  // ── Local editable buffers (resynced on page changes only, so our own
  //    autosave responses don't clobber in-flight typing) ──
  const [title, setTitle, titleRef] = useStateRef(note.title ?? '')
  const [body, setBody, bodyRef] = useStateRef(note.body)
  // Snapshot of the source text last loaded/saved into the buffers — drives
  // isDirty so we can warn before unsaved edits are lost on a page/note switch.
  const [loadedTitle, setLoadedTitle, loadedTitleRef] = useStateRef(note.title ?? '')
  const [loadedBody, setLoadedBody, loadedBodyRef] = useStateRef(note.body)

  // True when the buffers differ from what was last loaded/saved — i.e. the user
  // has typed something not yet persisted (autosave pending, off, or failed).
  const isDirty = title !== loadedTitle || body !== loadedBody
  const isDirtyNow = useStableCallback(
    () =>
      titleRef.current !== loadedTitleRef.current || bodyRef.current !== loadedBodyRef.current,
  )

  // Route-level guard: the router reads this flag before any view switch, so an
  // unsaved note can't be dropped by navigating away (see router.tsx).
  const mounted = useRef(false)
  const publishDirty = useStableCallback(() => {
    if (mounted.current) useUiStore.setState({ notesEditorIsDirty: isDirtyNow() })
  })

  // Auto-title (Settings → Appearance): fill an empty, untouched title from the
  // body's first meaningful line on save. Never replaces a title the user typed.
  const [autoTitleEnabled] = useLocalStorage<boolean>('lifelogr-auto-title', true)
  const titleTouched = useRef(false)
  const titleSuggestion = !title.trim() && autoTitleEnabled ? deriveTitle(body) : ''

  // ── View mode: edit · split · preview ──────────────────────────────────────
  // The persisted preference only changes through the explicit toggle; the
  // automatic flips (image embed → preview, tag insert → edit) are per-session.
  const [preferredView, setPreferredView] = useLocalStorage<ViewMode>('lifelogr-notes-view', 'edit')
  const [viewMode, setSessionView, viewModeRef] = useStateRef<ViewMode>(preferredView)
  function setViewMode(m: ViewMode) {
    setSessionView(m)
    setPreferredView(m)
  }
  /** Make the preview visible (or not), keeping split view as it is. */
  const setShowPreview = useStableCallback((show: boolean) => {
    if (show && viewModeRef.current === 'edit') setSessionView('preview')
    else if (!show && viewModeRef.current === 'preview') setSessionView('edit')
  })
  const showPreview = viewMode !== 'edit'
  const showEditorPane = viewMode !== 'preview'

  // ── Shared editing core (selection, formatting, history, AI, shortcuts) ──
  const textarea = useRef<HTMLTextAreaElement>(null)
  const buffer = { body: bodyRef, setBody, textarea }
  const core = useRichTextEditor({ ...buffer, onSave: () => void saveNow() })

  // The native event, not React's onSelect: that one stays silent while the
  // textarea is unfocused, but text inserted under the preview selects itself
  // and the cached range must follow it. No dependency list: the textarea
  // remounts when the note locks, unlocks or switches to preview.
  useEffect(() => {
    const el = textarea.current
    el?.addEventListener('select', core.cacheSelection)
    return () => el?.removeEventListener('select', core.cacheSelection)
  })
  // Notes' embed / emoji / paste insert at the selection via the core.
  const { applyToSelection: applyText, resetHistory } = core

  // ── Crash-recovery draft mirror ────────────────────────────────────────────
  // Autosave leaves a short window (and none at all when it is switched off) in
  // which a crash would lose typing. The mirror debounces the buffers into
  // localStorage and, if a stored draft differs from the persisted note,
  // `pendingDraft` drives the restore/discard prompt below. Encrypted note
  // bodies are never mirrored (privacy).
  const drafts = useDraftRecovery({
    noteId: () => note.id,
    pageId: () => activePageIdRef.current,
    title: () => titleRef.current,
    body: () => bodyRef.current,
    savedTitle: () => loadedTitleRef.current,
    savedBody: () => loadedBodyRef.current,
    encrypted: () => bodyLocked,
    applyDraft: (d) => {
      setTitle(d.title)
      setBody(d.body)
      // loaded* untouched — the restored text is still unsaved (isDirty stays up).
      resetHistory()
      textarea.current?.focus()
    },
  })
  // However the note got locked (here, or by a sync), drop any plaintext
  // drafts of it — Main and every page — from localStorage.
  useWatch(bodyLocked, (locked) => {
    if (locked) clearNoteDrafts(note.id)
  })
  const draftPrompt = useMemo(() => {
    if (!drafts.pendingDraft) return ''
    const at = new Date(drafts.pendingDraft.savedAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    })
    return `Unsaved changes from ${at} — restore them?`
  }, [drafts.pendingDraft])

  // ── Autosave (Settings → Editor; on by default, same interval as the journal) ──
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [saveFailed, setSaveFailed, saveFailedRef] = useStateRef(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** The in-flight save, so a flush (switch / close) waits instead of racing it. */
  const inflight = useRef<Promise<void> | null>(null)
  const [autosaveEnabled] = useLocalStorage<boolean>('lifelogr-notes-autosave', true)
  const [autosaveInterval] = useLocalStorage<number>('lifelogr-autosave-interval', 2)

  /** A locked note's body can't be saved (it is ciphertext); a page-title-only
   *  change still can. */
  const lockedBodyEdited = () => bodyLocked && bodyRef.current !== loadedBodyRef.current

  const scheduleAutosave = useStableCallback(() => {
    if (!autosaveEnabled || !isDirtyNow() || lockedBodyEdited()) return
    const secs = Number(autosaveInterval)
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(
      () => void doSave({ auto: true }),
      (Number.isFinite(secs) && secs > 0 ? secs : 2) * 1000,
    )
  })
  useWatch(title, scheduleAutosave)
  useWatch(body, scheduleAutosave)

  /** Persist the buffers. Autosaves skip auto-title (it would freeze a title
   *  derived from a half-typed first line); explicit saves and flushes apply it. */
  const doSave = useStableCallback(async (opts: { auto?: boolean } = {}): Promise<void> => {
    // One save at a time: a flush waits for the in-flight one, then saves
    // whatever was typed meanwhile.
    while (inflight.current) await inflight.current
    if (!opts.auto && !titleRef.current.trim() && !titleTouched.current && autoTitleEnabled) {
      const derived = deriveTitle(bodyRef.current)
      if (derived) setTitle(derived)
    }
    const sentTitle = titleRef.current
    const sentBody = bodyRef.current
    const payload = noteSavePayload(
      sentTitle,
      loadedTitleRef.current,
      sentBody,
      loadedBodyRef.current,
    )
    if (!payload) return
    const pageId = activePageIdRef.current
    if (pageId !== null && !latestNote().pages.some((p) => p.id === pageId)) return
    setSaving(true)
    const run = (async () => {
      try {
        // Tags live in the text: the backend derives the note's tags from #tokens
        // in the body, so we just persist title + body.
        const store = useNotesStore.getState()
        if (pageId !== null) await store.updatePage(pageId, payload)
        else await store.updateNote(note.id, payload)
        setSavedAt(Date.now())
        setSaveFailed(false)
        // The snapshot that was SENT is what's persisted — keystrokes typed
        // during the request stay dirty and are picked up by the next save.
        setLoadedTitle(sentTitle)
        setLoadedBody(sentBody)
        publishDirty()
        if (!isDirtyNow()) drafts.clear() // persisted — nothing left to recover
      } catch {
        // The notes store already toasted the failure; keep the edits dirty.
        setSaveFailed(true)
      } finally {
        setSaving(false)
      }
    })()
    inflight.current = run
    try {
      await run
    } finally {
      inflight.current = null
    }
    if (isDirtyNow() && !saveFailedRef.current) scheduleAutosave()
  })

  const saveNow = useStableCallback(async () => {
    clearTimeout(saveTimer.current)
    await doSave()
  })
  /** Implicit save on a switch / leave — only when autosave is on. With it off,
   *  edits persist solely through an explicit save, and the hosts' guards ask. */
  const flush = useStableCallback(async () => {
    if (autosaveEnabled && isDirtyNow()) await saveNow()
  })

  useImperativeHandle(
    ref,
    () => ({
      get isDirty() {
        return isDirtyNow()
      },
      saveNow,
      flush,
    }),
    [isDirtyNow, saveNow, flush],
  )

  // Warn before closing the tab/window if there are unsaved edits.
  const beforeUnloadGuard = useStableCallback((e: BeforeUnloadEvent) => {
    if (!isDirtyNow()) return
    e.preventDefault()
    e.returnValue = ''
  })
  useWatch(isDirty, publishDirty)
  useMounted(() => {
    mounted.current = true
    publishDirty()
    resetHistory()
    // The route guard saves through this before it reads the dirty flag.
    const ui = useUiStore.getState()
    ui.setNotesEditorFlush(flush)
    window.addEventListener('beforeunload', beforeUnloadGuard)
    return () => {
      mounted.current = false
      ui.setNotesEditorFlush(null)
      useUiStore.setState({ notesEditorIsDirty: false })
      window.removeEventListener('beforeunload', beforeUnloadGuard)
      // The editor is keyed by note id, so a note switch unmounts it. Persist
      // what's pending; doSave reads every value it needs before its first await.
      clearTimeout(saveTimer.current)
      if (autosaveEnabled && isDirtyNow() && !lockedBodyEdited()) void doSave()
    }
  })

  // A rename made outside this editor (the rail's inline rename) moves
  // note.title without touching our buffers. Re-sync the title so the editor
  // shows the new name and the next save doesn't write the stale one back.
  // Guarded so in-flight typing is never clobbered, and Main only — a page
  // tab's buffer holds the page's title, not the note's.
  useWatch(note.title, (t) => {
    if (activePageIdRef.current !== null || titleRef.current !== loadedTitleRef.current) return
    setTitle(t ?? '')
    setLoadedTitle(t ?? '')
  })

  // ── Switching pages ────────────────────────────────────────────────────────
  /** Load a page (or the note itself) into the buffers. */
  function loadBuffers(source: { title: string | null; body: string }) {
    setTitle(source.title ?? '')
    setBody(source.body)
    setLoadedTitle(source.title ?? '')
    setLoadedBody(source.body)
    titleTouched.current = false
    // Fresh undo stack per source — undo never crosses a note/page boundary.
    resetHistory()
    clearTimeout(saveTimer.current)
  }
  function showPage(id: number | null, source: { title: string | null; body: string }) {
    setActivePageId(id)
    loadBuffers(source)
  }

  async function selectPage(id: number | null) {
    if (id === activePageIdRef.current) return
    // Save the outgoing page first; only an unsaved page asks before discarding.
    await flush()
    if (isDirtyNow()) {
      const proceed = await askConfirm({
        title: 'Discard unsaved changes?',
        message: `The ${activePage?.title?.trim() || 'page'} has edits that were not saved.`,
      })
      if (!proceed) return
    }
    const now = latestNote()
    const page = now.pages.find((p) => p.id === id)
    // Mirror any unsaved edits of the outgoing page before the buffers are
    // swapped — the debounced write may not have fired yet.
    drafts.flush()
    if (page) showPage(page.id, page)
    else showPage(null, now)
  }

  async function addPage() {
    if (bodyLocked) {
      useToastStore.getState().info('Unlock the note to add pages.')
      return
    }
    await saveNow()
    try {
      const p = await useNotesStore.getState().createPage({ title: '', body: '' })
      if (!p) return
      drafts.flush()
      showPage(p.id, p)
    } catch {
      /* the store already toasted the failure */
    }
  }

  async function removePage(id: number) {
    const proceed = await askConfirm({
      title: 'Delete this page?',
      message: 'The page and its text will be removed.',
    })
    if (!proceed) return
    const wasActive = activePageIdRef.current === id
    try {
      await useNotesStore.getState().deletePage(id)
    } catch {
      return // the store already toasted the failure
    }
    if (!wasActive) return
    drafts.clear() // the page's own draft goes with it
    showPage(null, latestNote())
  }

  /** A tab rename moves the page prop but not our buffers — sync the active
   *  page's title so the next save doesn't write the old name back. */
  function onPageRenamed(id: number, newTitle: string) {
    if (id !== activePageIdRef.current || titleRef.current !== loadedTitleRef.current) return
    setTitle(newTitle)
    setLoadedTitle(newTitle)
  }

  // ── Encryption ─────────────────────────────────────────────────────────────
  /** Lock: save pending edits first, so what gets encrypted is what is on screen
   *  (the server encrypts the stored text). A failed save aborts the lock. */
  async function lockNote(passphrase: string) {
    await saveNow()
    if (isDirtyNow()) throw new Error('Save your changes before locking the note.')
    const res = await notesApi.encrypt(note.id, passphrase)
    clearNoteDrafts(note.id)
    return res
  }
  async function onEncryptionChange() {
    await useNotesStore.getState().selectNote(note.id)
    // From the store: the new `note` prop may not have rendered yet.
    const { currentNote } = useNotesStore.getState()
    const now = currentNote?.id === note.id ? currentNote : latestNote()
    loadBuffers(now.pages.find((p) => p.id === activePageIdRef.current) ?? now)
  }

  // ── Inline #tag autocomplete. Tags live in the body: typing `#` opens a
  //    popover of existing tags, picking one writes `#name` into the text, and on
  //    save the body's #tokens become the note's tags. ──
  const bodyTagNames = useMemo(() => new Set(extractHashtags(body)), [body])
  const canTag = !bodyLocked
  /** Create the tag row; false when it failed (or the tag exists already). */
  async function createTagRow(name: string) {
    try {
      await useTagsStore.getState().createTag({ name })
      onTagCreated?.()
    } catch {
      // The tags store already toasted the failure.
    }
  }
  const tags = useInlineTags({
    ...buffer,
    tags: allTags,
    onPick: (name) => {
      if (!allTags.some((t) => t.name.toLowerCase() === name.toLowerCase())) void createTagRow(name)
    },
  })
  // ── Inline [[note link]] autocomplete ──
  const allNotes = useNotesStore((s) => s.notes)
  const linkCandidates = useMemo(
    () => allNotes.filter((n) => n.id !== note.id && !n.is_encrypted),
    [allNotes, note.id],
  )
  const wiki = useInlineWikiLinks({ ...buffer, notes: linkCandidates })

  function onEditorChange(e: ChangeEvent<HTMLTextAreaElement>) {
    setBody(e.target.value)
    core.onInput()
    if (canTag) {
      tags.onInput()
      wiki.onInput()
    }
  }
  function onEditorKeyDownCapture(e: KeyboardEvent) {
    if (canTag && (wiki.onKeydown(e) || tags.onKeydown(e))) return
    core.onShortcutKeydown(e)
  }
  function onEditorBlur() {
    core.startSelCache()
    tags.scheduleClose()
    wiki.scheduleClose()
  }

  // ── Tag picker ─────────────────────────────────────────────────────────────
  const [showTags, setShowTags] = useState(false)
  /** Toggle a `#tag` in the body: insert at the caret, or remove the token. */
  function toggleBodyTag(name: string) {
    const token = `(?<![\\w-])#${escapeRe(name)}(?![\\w-])`
    if (new RegExp(token).test(bodyRef.current)) {
      setBody(bodyRef.current.replace(new RegExp(`\\s*${token}`), ''))
    } else {
      applyText(' #' + name)
      setShowPreview(false)
    }
  }
  async function createTag(name: string) {
    await createTagRow(name)
    if (!extractHashtags(bodyRef.current).includes(name)) toggleBodyTag(name)
  }

  // ── Toolbar state ──────────────────────────────────────────────────────────
  // Spec §9 ED6: collapsed by default in both editors, same expand affordance.
  const [ribbonExpanded, setRibbonExpanded] = useLocalStorage<boolean>(
    'lifelogr-notes-ribbon-expanded',
    false,
  )
  // The shared picker is the only emoji entry point (spec §9 ED4).
  const [showEmoji, setShowEmoji] = useState(false)
  const [showAi, setShowAi] = useState(false)

  // ── Media embed (image / audio / video) ────────────────────────────────────
  // The upload/embed/OCR pipeline is shared with the journal editor — see
  // composables/useInlineMediaEmbed.ts. Notes media lives behind the notes API,
  // and only image embeds flip the editor to preview.
  const [ocrBusy, setOcrBusy] = useState(false)
  // OCR language from Settings → Appearance (same key the settings tab writes).
  const [ocrLang] = useLocalStorage<string>('lifelogr-ocr-language', 'eng')

  /** OCR a note image and insert the text directly below its embedded markdown
   *  (plain-text blockquote — same standard as the journal). Shared by auto-OCR
   *  on upload/embed and the per-image hover OCR pill. */
  async function runOcr(mediaId: number, url?: string) {
    setOcrBusy(true)
    try {
      const { text } = await notesApi.ocrNoteMedia(note.id, mediaId, ocrLang)
      if (!text.trim()) return
      const target =
        url ??
        bodyRef.current.match(new RegExp(`\\]\\(([^)]*${mediaId}/file[^)]*)\\)`))?.[1]
      if (target) setBody(insertOcrBelowImage(bodyRef.current, target, text))
      else applyText(`\n\n> ${text.trim().replace(/\n/g, '\n> ')}\n`)
      setShowPreview(true)
    } catch (e: unknown) {
      useToastStore.getState().error(`OCR failed: ${errorMessage(e)}`)
    } finally {
      setOcrBusy(false)
    }
  }
  const { embedFile } = useInlineMediaEmbed<NoteMediaResponse>({
    // Caret after the embed, so the next file lands beside it, not on top of it.
    applyText: (markdown) => {
      applyText(markdown)
      core.collapseSelection()
    },
    upload: (file) => notesApi.uploadMedia(note.id, file),
    fileUrl: (media) => portableMediaUrl(media.uuid) ?? notesApi.mediaFileUrl(note.id, media.id),
    runOcr,
    showPreview: (kind) => {
      if (kind === 'image') setShowPreview(true)
    },
  })
  const camera = useCameraCapture((file) => embedFile(file))

  const fileInput = useRef<HTMLInputElement>(null)
  function triggerInsert(kind: 'image' | 'audio' | 'video') {
    const input = fileInput.current
    if (!input) return
    input.accept = `${kind}/*`
    input.value = ''
    input.click()
  }
  async function onFilePicked(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    // Picked images are shrunk to a small WebP first (utils/compressImage).
    if (f) await embedFile(await compressPhoto(f))
  }
  async function onDropFiles(e: DragEvent) {
    const accepted = dragHandlers.onDrop(e)
    if (!accepted?.length) return
    textarea.current?.focus()
    for (const f of accepted) {
      if (/^(image|audio|video)\//.test(f.type)) {
        await embedFile(f)
      } else if (/\.csv$/i.test(f.name) || f.type === 'text/csv') {
        const md = delimitedToMarkdown(await f.text())
        if (md) applyText('\n' + md + '\n')
      }
    }
  }
  const { onPaste } = usePasteMedia({
    uploadMedia: async (file) => {
      await embedFile(file)
    },
    applyText,
  })

  // ── Web-page clip — extracts the page text server-side and inserts it as
  //    markdown. ──
  const [showWebClip, setShowWebClip] = useState(false)
  async function startWebClip(url: string) {
    setShowWebClip(false)
    if (bodyLocked) {
      useToastStore.getState().info('Decrypt the note before clipping into it.')
      return
    }
    try {
      const { markdown } = await notesApi.webClip(url)
      textarea.current?.focus()
      if (markdown.trim()) applyText(`\n${markdown.trim()}\n`)
    } catch (e: unknown) {
      useToastStore.getState().error(`Web clip failed: ${errorMessage(e)}`)
    }
  }

  /** Route a toolbar action: uploads and clips are notes-local; everything else is core. */
  function onToolbarAction(name: string) {
    if (name === 'embedImage') triggerInsert('image')
    else if (name === 'embedAudio') triggerInsert('audio')
    else if (name === 'embedVideo') triggerInsert('video')
    else if (name === 'takePhoto') camera.takePhoto()
    else if (name === 'clipWeb') setShowWebClip(true)
    else core.actions[name]?.()
  }

  // ── Preview: wiki links rendered as #note: anchors (see utils/noteMarkdown) ──
  const previewSource = useMemo(() => wikiLinksToMarkdown(body), [body])
  const { renderedPreview, previewHtml } = useMarkdownPreview(previewSource, showPreview)
  const previewEl = useRef<HTMLDivElement>(null)
  const [inlineViewer, setInlineViewer] = useState<{
    src: string
    mediaType: string
    filename?: string
  } | null>(null)
  // Wrap each <img>/<video> in a drag-resizable span; images also get a hover
  // "OCR" pill (delegated click) that inserts extracted text below the image.
  const {
    wrapResizableMedia,
    onPreviewClick: onMediaPreviewClick,
    onPreviewDblClick,
  } = useResizableMedia({
    storageKey: 'lifelogr-note-media-sizes',
    ocrButton: true,
    // Same inline-media cap as the journal: long notes stay cheap to render.
    maxInline: MAX_INLINE_MEDIA,
    onOcr: (src) => {
      // Note media URLs: /api/v1/notes/{noteId}/media/{mediaId}/file
      const mediaId = Number(src.match(/\/media\/(\d+)\/file/)?.[1] ?? 0)
      if (mediaId) void runOcr(mediaId, src)
    },
    onMediaDblClick: (el) => {
      const src = el.getAttribute('src') || ''
      setInlineViewer({
        src,
        mediaType: el.tagName === 'VIDEO' ? 'video' : 'image',
        filename: src.split('/').pop()?.split('?')[0],
      })
    },
    // Persist a settled resize into the body (?w=&h= on the media URL).
    onResize: (src, w, h) => setBody(applyMediaSize(bodyRef.current, src, w, h)),
  })

  /** After each render: style resolved/unresolved links and make task boxes live. */
  const decoratePreview = useStableCallback(() => {
    const root = previewEl.current
    if (!root) return
    for (const a of root.querySelectorAll('a')) {
      const t = parseNoteHref(a.getAttribute('href'))
      if (t == null) continue
      const found = !!findNoteByTitle(t)
      a.classList.add('wikilink')
      a.classList.toggle('missing', !found)
      a.title = found ? `Open “${t}”` : `Create “${t}”`
    }
    for (const box of root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      box.disabled = bodyLocked
      box.classList.add('task-box')
    }
  })
  useLayoutEffect(() => {
    if (!showPreview) return
    wrapResizableMedia(previewEl.current)
    decoratePreview()
  }, [renderedPreview, showPreview, wrapResizableMedia, decoratePreview])

  /** Preview clicks: tick a task checkbox, follow a [[note link]], else the
   *  media handlers (resize / OCR pill). */
  function onPreviewClick(e: MouseEvent) {
    const target = e.target as HTMLElement
    const box = target.closest<HTMLInputElement>('input[type="checkbox"]')
    if (box && previewEl.current) {
      if (bodyLocked) return
      const boxes = Array.from(previewEl.current.querySelectorAll('input[type="checkbox"]'))
      const next = toggleTaskAt(bodyRef.current, boxes.indexOf(box))
      if (next !== bodyRef.current) {
        setBody(next)
        core.onInput()
      }
      return
    }
    const linkTarget = parseNoteHref(target.closest('a')?.getAttribute('href'))
    if (linkTarget != null) {
      e.preventDefault()
      void followLink(linkTarget)
      return
    }
    onMediaPreviewClick(e)
  }

  /** Open the linked note; an unresolved link offers to create it (same notebook). */
  async function followLink(linkTitle: string) {
    const hit = findNoteByTitle(linkTitle)
    if (hit) {
      onOpenNote?.(hit.id)
      return
    }
    const proceed = await askConfirm({
      title: 'Create linked note?',
      message: `No note is titled “${linkTitle}”. Create it now?`,
      confirmLabel: 'Create note',
      tone: 'primary',
    })
    if (!proceed) return
    try {
      const created = await useNotesStore.getState().createNote({
        title: linkTitle,
        body: '',
        ...(note.folder_id != null ? { folder_id: note.folder_id } : {}),
      })
      onOpenNote?.(created.id)
    } catch {
      /* the store already toasted the failure */
    }
  }

  /** Split view: keep the preview roughly in step with the editor. */
  function syncPreviewScroll() {
    const ta = textarea.current
    const pv = previewEl.current
    if (!ta || !pv || viewMode !== 'split') return
    const max = ta.scrollHeight - ta.clientHeight
    const ratio = max > 0 ? ta.scrollTop / max : 0
    pv.scrollTop = ratio * (pv.scrollHeight - pv.clientHeight)
  }

  // ── Outline ────────────────────────────────────────────────────────────────
  const [outlineOpen, setOutlineOpen] = useLocalStorage<boolean>('lifelogr-notes-outline', false)
  const outline = useMemo<OutlineItem[]>(
    () => (outlineOpen && !bodyLocked ? extractOutline(body) : []),
    [outlineOpen, bodyLocked, body],
  )
  function jumpTo(item: OutlineItem) {
    if (viewMode === 'preview') {
      const heads = previewEl.current?.querySelectorAll('h1,h2,h3,h4,h5,h6') ?? []
      Array.from(heads)
        .find((h) => h.textContent?.trim() === item.text)
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      return
    }
    const el = textarea.current
    if (!el) return
    el.focus()
    el.setSelectionRange(item.offset, item.offset)
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight || '16') || 16
    const y = getCaretCoordinates(el, item.offset).y - el.getBoundingClientRect().top - lineHeight
    el.scrollTop = Math.max(0, y - 24)
    syncPreviewScroll()
  }

  // ── Right-click → shared AI context menu (selection + AI driven by the core) ──
  const [showContextMenu, setShowContextMenu] = useState(false)
  const [contextMenuPos, setContextMenuPos] = useState({ x: 0, y: 0 })
  function onContextMenu(e: MouseEvent) {
    if (!core.getSelection()) return // no selection → let the native menu show
    e.preventDefault()
    core.cacheSelection()
    setContextMenuPos({
      x: Math.min(e.clientX, Math.max(0, window.innerWidth - 240)),
      y: e.clientY,
    })
    setShowContextMenu(true)
  }
  function copySelection(): string {
    const t = core.getSelectionRaw()
    if (t) void navigator.clipboard.writeText(t)
    return t
  }

  // ── Note-level actions ─────────────────────────────────────────────────────
  async function togglePin() {
    await useNotesStore.getState().togglePin(note.id, !note.is_pinned)
  }
  async function changeFolder(value: string) {
    await useNotesStore
      .getState()
      .updateNote(note.id, value ? { folder_id: Number(value) } : { clear_folder: true })
  }
  async function deleteNote() {
    const proceed = await askConfirm({
      title: 'Delete this note?',
      message: 'It can be restored later from the trash.',
    })
    if (!proceed) return
    clearTimeout(saveTimer.current)
    await useNotesStore.getState().deleteNote(note.id)
    onDeleted?.()
  }
  /** Export this note as a single Markdown file (frontmatter + body), through
   *  the shared client: errors carry the backend's detail. */
  async function exportMarkdown() {
    try {
      const blob = await blobRequest(`/notes/${note.id}/export/markdown`)
      const raw = (titleRef.current || note.title || 'note').trim() || 'note'
      const slug =
        raw
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 60) || 'note'
      await saveFile({ data: blob, defaultName: `${slug}.md` })
    } catch (e: unknown) {
      useToastStore.getState().error(`Export failed: ${errorMessage(e)}`)
    }
  }
  /** Notebooks in tree order, with their nesting depth. */
  const folderTree = useMemo(() => flattenFolderTree(folders), [folders])

  // ── Note actions menu ("⋯" in the header) ──
  const [actionsMenu, setActionsMenu] = useState<{
    x: number
    y: number
    view: 'main' | 'move'
  } | null>(null)
  function openActions(e: MouseEvent) {
    const r = e.currentTarget.getBoundingClientRect()
    setActionsMenu({ x: r.right - 200, y: r.bottom + 4, view: 'main' })
  }
  const actionItems: ActionMenuItem[] =
    actionsMenu?.view === 'move'
      ? [
          { id: 'move:', label: 'Unfiled', checked: note.folder_id == null },
          ...folderTree.map(({ folder, depth }) => ({
            id: `move:${folder.id}`,
            label: folder.name,
            depth,
            checked: note.folder_id === folder.id,
          })),
        ]
      : [
          {
            id: 'pin',
            label: note.is_pinned ? 'Unpin' : 'Pin to top',
            icon: note.is_pinned ? PinOff : Pin,
          },
          {
            id: 'color',
            label: 'Colour',
            swatches: [...COLOR_SWATCHES],
            swatchValue: noteColorValue(note.color) ?? '',
          },
          { id: 'move', label: 'Move to notebook…', icon: FolderInput },
          { id: 'new', label: 'New note', icon: Plus },
          { id: 'export', label: 'Export as Markdown', icon: Download },
          { id: 'delete', label: 'Delete note', icon: Trash2, danger: true },
        ]
  async function runAction(id: string) {
    if (id === 'pin') await togglePin()
    else if (id === 'new') onNewNote?.()
    else if (id === 'export') await exportMarkdown()
    else if (id === 'delete') await deleteNote()
    else if (id.startsWith('move:')) await changeFolder(id.slice(5))
    else if (id.startsWith('color:')) {
      // The label lives on the note (the tree falls back to its notebook).
      await useNotesStore
        .getState()
        .updateNote(note.id, { color: colorPatchValue(id.slice(6)) })
    }
  }
  function onAction(id: string) {
    // The sub-list re-opens in place (both menus share one anchor).
    if (id === 'move') {
      setActionsMenu((m) => m && { ...m, view: 'move' })
      return
    }
    setActionsMenu(null)
    quietly(runAction(id))
  }
  /** The store already toasted the failure of a note action. */
  const quietly = (action: Promise<unknown>) => void action.catch(() => {})

  // ── Status bar ─────────────────────────────────────────────────────────────
  const saveStatus: SaveStatus = saving
    ? { kind: 'saving', text: 'Saving…' }
    : isDirty
      ? saveFailed
        ? { kind: 'error', text: 'Not saved — retry with Ctrl+S' }
        : { kind: 'dirty', text: autosaveEnabled ? 'Edited' : 'Unsaved — Ctrl+S' }
      : savedAt
        ? { kind: 'saved', text: 'Saved' }
        : { kind: 'idle', text: '' }
  const wordCount = useMemo(() => {
    const t = body.trim()
    return t ? t.split(/\s+/).length : 0
  }, [body])

  return (
    <div
      className="note-editor relative flex flex-col h-full bg-surface"
      onDragEnter={dragHandlers.onDragenter}
      onDragOver={dragHandlers.onDragover}
      onDragLeave={dragHandlers.onDragleave}
      onDrop={onDropFiles}
    >
      <input ref={fileInput} type="file" className="hidden" onChange={onFilePicked} />

      {/* Drop overlay */}
      {isDragging && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-accent/10 border-2 border-dashed border-accent rounded pointer-events-none">
          <span className="text-accent text-sm font-medium">
            Drop image / audio / video to embed
          </span>
        </div>
      )}

      {/* Header: title + view controls + note menu */}
      <div
        className={cx('note-header', { banded: !!headerTint })}
        style={headerTint ? ({ '--band': headerTint } as CSSProperties) : undefined}
      >
        <input
          value={title}
          onChange={(e) => {
            setTitle(e.target.value)
            // A title the user typed (or cleared) is theirs — auto-title backs off.
            titleTouched.current = true
          }}
          placeholder={isMain ? 'Untitled note' : 'Page title'}
          aria-label={isMain ? 'Note title' : 'Page title'}
          disabled={isMain && note.is_encrypted}
          className="title-input"
        />
        {titleSuggestion && (
          <button
            className="shrink-0 max-w-36 truncate text-[10px] text-text-muted hover:text-accent cursor-pointer transition-colors"
            title={`Use as title: ${titleSuggestion}`}
            onClick={() => {
              setTitle(titleSuggestion)
              titleTouched.current = true
            }}
          >
            {`Auto: ${titleSuggestion}`}
          </button>
        )}
        <EncryptionBadge
          isEncrypted={note.is_encrypted}
          entityLabel="note"
          scopeNote="Encrypts the note's text only — attached images, audio, and video stay as-is on disk."
          checkStatus={() => notesApi.encryptionStatus(note.id)}
          encrypt={lockNote}
          decrypt={(p) => notesApi.decrypt(note.id, p)}
          onChange={() => void onEncryptionChange()}
        />
        <button
          className={cx('iconbtn', { on: note.is_pinned })}
          title={note.is_pinned ? 'Unpin note' : 'Pin note'}
          aria-label={note.is_pinned ? 'Unpin note' : 'Pin note'}
          aria-pressed={note.is_pinned}
          onClick={() => quietly(togglePin())}
        >
          <Pin size={14} />
        </button>
        <span className="hdr-sep" />
        <div className="seg" role="group" aria-label="View">
          {VIEW_MODES.map(({ mode, label, Icon }) => (
            <button
              key={mode}
              className={cx({ on: viewMode === mode })}
              title={label}
              aria-label={label}
              aria-pressed={viewMode === mode}
              onClick={() => setViewMode(mode)}
            >
              <Icon size={13} />
            </button>
          ))}
        </div>
        <button
          className={cx('iconbtn', { on: outlineOpen })}
          title="Outline"
          aria-label="Outline"
          aria-pressed={outlineOpen}
          onClick={() => setOutlineOpen((v) => !v)}
        >
          <List size={14} />
        </button>
        <button
          className={cx('iconbtn', { on: showAi })}
          title="AI tools"
          aria-label="AI tools"
          aria-pressed={showAi}
          onClick={() => setShowAi((v) => !v)}
        >
          <Sparkles size={14} />
        </button>
        <button
          className="iconbtn"
          title="More actions"
          aria-label="More note actions"
          aria-haspopup="menu"
          onClick={openActions}
        >
          <MoreHorizontal size={15} />
        </button>
      </div>

      {/* Shared formatting toolbar — collapsed by default (spec §9 ED6) */}
      <div className="ribbon-wrap relative">
        <button
          className="flex items-center gap-1 w-full px-2 py-0.5 text-[10px] text-text-muted hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-colors"
          aria-expanded={ribbonExpanded}
          onClick={() => setRibbonExpanded((v) => !v)}
        >
          {ribbonExpanded ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
          Formatting
        </button>
        {ribbonExpanded && (
          <div>
            <EditorToolbar
              mode="notes"
              activeFormats={core.activeFormats}
              undoCount={core.undoStack.length}
              redoCount={core.redoStack.length}
              showEmoji={showEmoji}
              showFind={core.showFind}
              canClipWeb
              onAction={onToolbarAction}
              onToggleEmoji={() => setShowEmoji((v) => !v)}
              onToggleFind={() => core.setShowFind((v) => !v)}
            />
            {showEmoji && (
              <Suspense fallback={null}>
                <EmojiPicker
                  className="absolute right-2 top-full z-40"
                  onSelect={(emoji) => {
                    applyText(emoji)
                    setShowEmoji(false)
                  }}
                  onClose={() => setShowEmoji(false)}
                />
              </Suspense>
            )}
          </div>
        )}
      </div>

      {/* Page tabs */}
      <NotePageTabs
        note={note}
        activePageId={activePageId}
        onSelect={selectPage}
        onAdd={addPage}
        onRemove={removePage}
        onRenamed={onPageRenamed}
      />

      {/* Body: editor | preview (| outline) */}
      <div className="flex-1 overflow-hidden flex min-h-0">
        {bodyLocked ? (
          <div className="flex-1 flex items-center justify-center px-3 text-center text-xs text-text-muted">
            🔒 This note is encrypted. Use the lock icon in the header to decrypt it.
          </div>
        ) : (
          <>
            <textarea
              ref={textarea}
              value={body}
              className={cx('body-input custom-scrollbar', { half: viewMode === 'split' })}
              style={{
                fontFamily: 'var(--editor-font)',
                fontSize: 'var(--editor-font-size)',
                display: showEditorPane ? undefined : 'none',
              }}
              placeholder="Start writing… use [[ to link a note, # to tag"
              aria-label="Note text"
              onChange={onEditorChange}
              onKeyDown={core.onTextareaKeydown}
              onKeyDownCapture={onEditorKeyDownCapture}
              onKeyUp={core.cacheSelection}
              onMouseUp={core.cacheSelection}
              onFocus={core.clearSelCache}
              onBlur={onEditorBlur}
              onPaste={onPaste}
              onContextMenu={onContextMenu}
              onScroll={syncPreviewScroll}
            />
            {/* Sanitised markdown pipeline (utils/markdown.ts: marked + DOMPurify). */}
            <div
              ref={previewEl}
              className={cx('preview md-body custom-scrollbar', { half: viewMode === 'split' })}
              style={{ display: showPreview ? undefined : 'none' }}
              aria-label="Preview"
              onClick={onPreviewClick}
              onDoubleClick={onPreviewDblClick}
              dangerouslySetInnerHTML={previewHtml}
            />
          </>
        )}
        {outlineOpen && !bodyLocked && (
          <NoteOutline items={outline} onJump={jumpTo} onClose={() => setOutlineOpen(false)} />
        )}
      </div>

      {/* Linked from (backlinks) — main page only */}
      {isMain && (
        <NoteBacklinks
          noteId={note.id}
          refreshKey={`${note.title ?? ''}|${savedAt ?? 0}`}
          onOpen={onOpenNote}
        />
      )}

      {/* Status bar: notebook · tags · save state · words */}
      <div className="status-bar">
        <select
          value={note.folder_id ?? ''}
          className="folder-sel"
          title="Notebook"
          aria-label="Notebook"
          onChange={(e) => quietly(changeFolder(e.target.value))}
        >
          <option value="">Unfiled</option>
          {folderTree.map(({ folder, depth }) => (
            <option key={folder.id} value={folder.id}>
              {`${'\u00a0\u00a0'.repeat(depth)}${depth ? '└ ' : ''}${folder.name}`}
            </option>
          ))}
        </select>
        <div className="relative shrink-0">
          <button
            className="tagbtn"
            disabled={!canTag}
            aria-expanded={showTags}
            onClick={() => setShowTags((v) => !v)}
          >
            <Hash size={11} />
            {bodyTagNames.size || 'Tags'}
          </button>
          {showTags && (
            <NoteTagPicker
              allTags={allTags}
              selected={bodyTagNames}
              onToggle={toggleBodyTag}
              onCreate={createTag}
              onClose={() => setShowTags(false)}
            />
          )}
        </div>
        <span className="flex-1" />
        <span
          className={cx('save-state', saveStatus.kind)}
          role="status"
          title={
            autosaveEnabled
              ? 'Notes autosave as you type (Settings → Editor)'
              : 'Autosave is off — press Ctrl+S to save'
          }
        >
          {saveStatus.kind === 'saving' && <Loader size={10} className="animate-spin" />}
          {saveStatus.kind === 'error' && <AlertCircle size={10} />}
          {saveStatus.kind === 'saved' && <Check size={10} />}
          {saveStatus.text}
        </span>
        {isDirty && !autosaveEnabled && (
          <button
            className="text-[10px] text-accent hover:underline"
            onClick={() => void saveNow()}
          >
            Save
          </button>
        )}
        <span className="wc">{`${wordCount} words`}</span>
      </div>

      {/* Note actions (⋯) */}
      {actionsMenu && (
        <ActionMenu
          // "Move to…" re-opens in place: a new menu takes the focus again.
          key={actionsMenu.view}
          items={actionItems}
          x={actionsMenu.x}
          y={actionsMenu.y}
          title={
            actionsMenu.view === 'move' ? 'Move to notebook' : note.title?.trim() || 'Untitled note'
          }
          onSelect={onAction}
          onClose={() => setActionsMenu(null)}
        />
      )}

      {/* Right-click → shared AI context menu (no encrypt item in notes) */}
      <EditorContextMenu
        enableEncrypt={false}
        visible={showContextMenu}
        position={contextMenuPos}
        aiLoading={core.aiLoading}
        aiResult={core.aiResult}
        aiResultMode={core.aiResultMode}
        aiParamValue={core.aiParamValue}
        selectedText={core.getSelection()}
        onClose={() => setShowContextMenu(false)}
        onCopy={copySelection}
        onCut={() => {
          if (copySelection()) applyText('')
        }}
        onBold={() => core.actions.bold()}
        onItalic={() => core.actions.italic()}
        onTable={() => core.actions.table()}
        onHr={() => core.actions.hr()}
        onRunAiTool={(mode) => void core.runAiTool(mode)}
        onOpenAiDrawer={() => setShowAi(true)}
        onAiResultReplace={core.aiResultReplace}
        onAiResultInsert={core.aiResultInsert}
        onAiResultRetry={core.aiResultRetry}
        onAiResultCopy={core.aiResultCopy}
        onApplyToolParam={core.applyToolParam}
        onCloseResult={core.clearAiResult}
      />

      {/* AI tools overlay */}
      {showAi && (
        <div className="absolute right-2 top-12 bottom-10 w-72 z-40 rounded-lg border border-border bg-surface shadow-xl overflow-hidden flex flex-col">
          <div className="flex items-center justify-between px-2 py-1 border-b border-border">
            <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
              AI Tools
            </span>
            <button
              className="text-text-muted hover:text-text-primary text-xs"
              aria-label="Close AI tools"
              onClick={() => setShowAi(false)}
            >
              ✕
            </button>
          </div>
          <div className="flex-1 overflow-hidden">
            <AiDrawerPanel getSelection={core.getSelection} applyText={applyText} />
          </div>
        </div>
      )}

      {/* OCR running toast */}
      {ocrBusy && (
        <div className="ocr-toast">
          <Loader size={13} className="animate-spin" /> Running OCR…
        </div>
      )}

      <Suspense fallback={null}>
        {/* Web-page clip URL prompt */}
        {showWebClip && (
          <WebClipModal onClip={startWebClip} onCancel={() => setShowWebClip(false)} />
        )}
        {camera.cameraOpen && (
          <CameraCapture
            onCaptured={camera.onCaptured}
            onFallback={camera.onFallback}
            onClose={() => camera.setCameraOpen(false)}
          />
        )}
        {/* Single inline media opened by double-click from the preview */}
        {inlineViewer && (
          <MediaViewer items={[]} single={inlineViewer} onClose={() => setInlineViewer(null)} />
        )}
      </Suspense>

      {/* Crash-recovery prompt: a stored draft differs from the saved note */}
      {drafts.pendingDraft && (
        <ConfirmDialog
          title="Recover unsaved changes?"
          message={draftPrompt}
          confirmLabel="Restore"
          cancelLabel="Discard"
          tone="primary"
          onConfirm={drafts.restore}
          onCancel={drafts.discard}
        />
      )}

      {/* Delete / discard / create-link confirmations (spec §9 ED9) */}
      {confirmDialog}

      {/* Inline autocompletes: #tags and [[note links]] */}
      {tags.active && (
        <TagAutocomplete
          rows={tags.rows}
          activeIndex={tags.activeIndex}
          coords={tags.coords}
          onPick={tags.pick}
        />
      )}
      {wiki.active && (
        <TagAutocomplete
          kind="note"
          rows={wiki.rows}
          activeIndex={wiki.activeIndex}
          coords={wiki.coords}
          onPick={wiki.pick}
        />
      )}
    </div>
  )
}
