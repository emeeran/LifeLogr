<script setup lang="ts">
import { ref, watch, computed, nextTick, onMounted, onUnmounted, onBeforeUnmount, defineAsyncComponent } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import {
  Eye,
  Pencil,
  Sparkles,
  Pin,
  PinOff,
  Trash2,
  Loader,
  Plus,
  Download,
  Columns2,
  List,
  MoreHorizontal,
  FolderInput,
  Hash,
  Search,
  Bold,
  Italic,
  Heading2,
  ListIcon,
  ListChecks,
  Quote,
  Link2,
  ImagePlus,
  Camera,
  Undo2,
  Redo2,
  Code,
  ChevronDown,
  ChevronUp,
  Check,
  AlertCircle,
  Lock,
  LockOpen,
  FilePlus2,
} from 'lucide-vue-next'
import {
  COLOR_SWATCHES,
  pageTint,
  colorPatchValue,
  noteColorValue,
} from '../../utils/noteColors'
import { useNoteColourStyle } from '../../composables/useNoteColourStyle'
import { useMarkdownPreview } from '../../composables/useMarkdownPreview'
import { useDragDrop } from '../../composables/useDragDrop'
import { usePasteMedia } from '../../composables/usePasteMedia'
import { compressPhoto } from '../../utils/compressImage'
import { useResizableMedia } from '../../composables/useResizableMedia'
import { useTauriDragDrop } from '../../composables/useTauriDragDrop'
import { useRichTextEditor } from '../../composables/useRichTextEditor'
import { clearNoteDrafts, useDraftRecovery } from '../../composables/useDraftRecovery'
import { useInlineWikiLinks } from '../../composables/useInlineWikiLinks'
import { deriveTitle } from '../../utils/autoTitle'
import ConfirmDialog from '../common/ConfirmDialog.vue'
import ActionMenu, { type ActionMenuItem } from '../common/ActionMenu.vue'
import { useLocalStorage } from '@vueuse/core'
import AiDrawerPanel from '../entry/AiDrawerPanel.vue'
import EditorToolbar from '../editor/EditorToolbar.vue'
import EditorContextMenu from '../editor/EditorContextMenu.vue'
import EncryptionBadge from '../common/EncryptionBadge.vue'
import { useScreenSnip } from '../../composables/useScreenSnip'
import { useCameraCapture } from '../../composables/useCameraCapture'
import NotePageTabs from './NotePageTabs.vue'
import NoteTagPicker from './NoteTagPicker.vue'
import NoteOutline from './NoteOutline.vue'
import NoteBacklinks from './NoteBacklinks.vue'
import { useNotesStore } from '../../stores/notes'
import { notesApi } from '../../api/notes'
import { saveFile } from '../../utils/fileDialog'
import { blobRequest } from '../../api/client'
import { caps, isDesktop, isMobile } from '../../utils/runtime'
import { flattenFolderTree } from '../../utils/folderTree'
import TagAutocomplete from '../editor/TagAutocomplete.vue'
import { useInlineTags } from '../../composables/useInlineTags'
import { useTagsStore } from '../../stores/tags'
import { extractHashtags } from '../../utils/tags'
import {
  applyMediaSize,
  insertOcrBelowImage,
} from '../../utils/markdownMedia'
import {
  extractOutline,
  parseNoteHref,
  toggleTaskAt,
  wikiLinksToMarkdown,
  type OutlineItem,
} from '../../utils/noteMarkdown'
import { getCaretCoordinates } from '../../utils/caretCoords'
import { useInlineMediaEmbed, MAX_INLINE_MEDIA } from '../../composables/useInlineMediaEmbed'
import { noteSavePayload } from '../../utils/noteEditorDiff'
import { errorMessage } from '../../utils/errorMessage'
import { useToastStore } from '../../stores/toast'
import { useUiStore } from '../../stores/ui'
import { portableMediaUrl } from '../../utils/markdown'
import type {
  NoteResponse,
  NoteFolderResponse,
  TagResponse,
  NoteMediaResponse,
} from '../../types'

// On-demand dialogs/overlays (each behind a v-if): lazy so their code is only
// fetched when first opened, not with the editor.
const EmojiPicker = defineAsyncComponent(() => import('../common/EmojiPicker.vue'))
const SnipOverlay = defineAsyncComponent(() => import('./SnipOverlay.vue'))
const WebClipModal = defineAsyncComponent(() => import('./WebClipModal.vue'))
const CameraCapture = defineAsyncComponent(() => import('../media/CameraCapture.vue'))
const MediaViewer = defineAsyncComponent(() => import('../media/MediaViewer.vue'))

const props = defineProps<{
  note: NoteResponse
  folders: NoteFolderResponse[]
  allTags: TagResponse[]
}>()
const emit = defineEmits<{
  deleted: []
  'tag-created': []
  'new-note': []
  /** Follow a [[link]] / backlink: the host switches notes (saving first). */
  'open-note': [id: number]
}>()

const store = useNotesStore()
const toast = useToastStore()
const ui = useUiStore()
const { isDragging, handlers: dragHandlers } = useDragDrop()

// ── Page tabs ────────────────────────────────────────────────────────────────
// null = the "Main" tab (the note's own title/body, encrypted + FTS-backed).
// Otherwise the id of a NotePage row.
const activePageId = ref<number | null>(null)
const activePage = computed(
  () => props.note.pages.find((p) => p.id === activePageId.value) ?? null,
)
const isMain = computed(() => activePageId.value === null)
// A locked note hides every tab's text, not just Main: locking encrypts the
// pages' bodies with the note's passphrase too.
const bodyLocked = computed(() => props.note.is_encrypted)

// Colour band behind the title (Settings → Appearance → "Band", desktop only):
// the main page shows the note's colour (else its notebook's), a page shows
// its own tab colour, so the header matches the tab you are on.
const { band: bandPref } = useNoteColourStyle()
const headerTint = computed<string | null>(() => {
  if (!bandPref.value || isMobile) return null
  if (activePage.value) return pageTint(activePage.value)
  return (
    noteColorValue(props.note.color) ??
    noteColorValue(store.folders.find((f) => f.id === props.note.folder_id)?.color)
  )
})

// ── Local editable buffers (resynced on note/page identity change only, so
//    our own autosave responses don't clobber in-flight typing) ──
const title = ref('')
const body = ref('')
// Snapshot of the source text last loaded/saved into the buffers — drives
// isDirty so we can warn before unsaved edits are lost on a page/note switch.
const loadedTitle = ref('')
const loadedBody = ref('')

// Auto-title (Settings → Appearance): fill an empty, untouched title from the
// body's first meaningful line on save. Never replaces a title the user typed.
const autoTitleEnabled = useLocalStorage<boolean>('lifelogr-auto-title', true)
const titleTouched = ref(false)
const titleSuggestion = computed(() =>
  !title.value.trim() && autoTitleEnabled.value ? deriveTitle(body.value) : '',
)

// True when the buffers differ from what was last loaded/saved — i.e. the user
// has typed something not yet persisted (autosave pending, off, or failed).
const isDirty = computed(
  () => title.value !== loadedTitle.value || body.value !== loadedBody.value,
)

// Route-level guard: the router reads this flag before any view switch, so an
// unsaved note can't be dropped by navigating away (see router.ts).
watch(
  isDirty,
  (dirty) => {
    ui.notesEditorIsDirty = dirty
  },
  { immediate: true },
)
// ── View mode: edit · split (desktop) · preview ──────────────────────────────
// The persisted preference only changes through the explicit toggle; the
// automatic flips (image embed → preview, tag insert → edit) are per-session.
type ViewMode = 'edit' | 'split' | 'preview'
const preferredView = useLocalStorage<ViewMode>('lifelogr-notes-view', 'edit')
const viewMode = ref<ViewMode>(
  isMobile && preferredView.value === 'split' ? 'edit' : preferredView.value,
)
function setViewMode(m: ViewMode) {
  viewMode.value = m
  preferredView.value = m
}
/** Back-compat boolean view of the mode for the media/OCR/tag code paths. */
const showPreview = computed<boolean>({
  get: () => viewMode.value !== 'edit',
  set: (v) => {
    if (v && viewMode.value === 'edit') viewMode.value = 'preview'
    else if (!v && viewMode.value === 'preview') viewMode.value = 'edit'
  },
})
const showEditorPane = computed(() => viewMode.value !== 'preview')
const showAi = ref(false)
const showTags = ref(false)
const textarea = ref<HTMLTextAreaElement | null>(null)
// ── Shared editing core (selection, formatting, history, AI, shortcuts) ──
const core = useRichTextEditor({ body, textarea, onSave: saveNow })
// Notes' embed / emoji / paste insert at the selection via the core.
const applyText = core.applyToSelection

// ── Crash-recovery draft mirror ──────────────────────────────────────────────
// Autosave leaves a short window (and none at all when it is switched off) in
// which a crash would lose typing. The mirror debounces the buffers into localStorage and, if a stored draft differs from
// the persisted note, `pendingDraft` drives the restore/discard prompt below.
// Encrypted note bodies are never mirrored (privacy) — the composable drops
// stale drafts for them instead of prompting.
const drafts = useDraftRecovery({
  noteId: () => props.note.id,
  pageId: () => activePageId.value,
  title: () => title.value,
  body: () => body.value,
  savedTitle: () => loadedTitle.value,
  savedBody: () => loadedBody.value,
  encrypted: () => bodyLocked.value,
  applyDraft: (d) => {
    title.value = d.title
    body.value = d.body
    // loaded* untouched — the restored text is still unsaved (isDirty stays up).
    core.resetHistory()
    textarea.value?.focus()
  },
})
// However the note got locked (here, or by a sync), drop any plaintext
// drafts of it — Main and every page — from localStorage.
watch(bodyLocked, (locked) => {
  if (locked) clearNoteDrafts(props.note.id)
})
const draftPrompt = computed(() => {
  const d = drafts.pendingDraft.value
  if (!d) return null
  const at = new Date(d.savedAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
  return `Unsaved changes from ${at} — restore them?`
})

// ── Inline #tag autocomplete. Tags live in the body: typing `#` opens a
//    popover of existing tags, picking one writes `#name` into the text, and on
//    save the body's #tokens become the note's tags (see doSave). ──
const tagsStore = useTagsStore()
const tagOptions = computed(() => props.allTags)
const bodyTagNames = computed(() => new Set(extractHashtags(body.value)))
const canTag = computed(() => !bodyLocked.value)
const {
  active: tagAcActive,
  rows: tagAcRows,
  activeIndex: tagAcIndex,
  coords: tagAcCoords,
  onInput: tagOnInput,
  onKeydown: tagOnKeydown,
  pick: tagPick,
  scheduleClose: tagScheduleClose,
} = useInlineTags({
  body,
  textarea,
  tags: tagOptions,
  onPick: onInlinePick,
})
async function onInlinePick(name: string) {
  if (!props.allTags.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
    try {
      await tagsStore.createTag({ name })
      emit('tag-created')
    } catch {
      /* ignore — tag may already exist */
    }
  }
}
// ── Inline [[note link]] autocomplete ──
const linkCandidates = computed(() =>
  store.notes.filter((n) => n.id !== props.note.id && !n.is_encrypted),
)
const wiki = useInlineWikiLinks({ body, textarea, notes: linkCandidates })

function onEditorInput() {
  core.onInput()
  if (canTag.value) {
    tagOnInput()
    wiki.onInput()
  }
}
function onEditorKeydownCapture(e: KeyboardEvent) {
  if (canTag.value && (wiki.onKeydown(e) || tagOnKeydown(e))) return
  core.onShortcutKeydown(e)
}
function onEditorBlur() {
  core.startSelCache()
  tagScheduleClose()
  wiki.scheduleClose()
  // Formatting-strip taps keep focus (mousedown.prevent); anything else that
  // takes it — the title, a menu, the back button — hides the writing chrome.
  setTimeout(() => {
    if (document.activeElement !== textarea.value) bodyFocused.value = false
  }, 120)
}
function onEditorFocus() {
  core.clearSelCache()
  bodyFocused.value = true
}

// ── Mobile writing mode ──
// The body has focus → the formatting strip shows; with the keyboard up as
// well, the title row and page tabs fold away so the text gets the screen.
const bodyFocused = ref(false)
const writing = computed(() => isMobile && bodyFocused.value && kbOpen.value)
const hasPages = computed(() => (props.note.pages?.length ?? 0) > 0)
const encBadge = ref<{ open: () => void } | null>(null)

const saving = ref(false)
const savedAt = ref<number | null>(null)
const saveFailed = ref(false)
let saveTimer: ReturnType<typeof setTimeout> | null = null
/** The in-flight save, so a flush (switch / close) waits instead of racing it. */
let inflight: Promise<void> | null = null

// ── Autosave (Settings → Editor; on by default, same interval as the journal) ──
const autosaveEnabled = useLocalStorage<boolean>('lifelogr-notes-autosave', true)
const autosaveInterval = useLocalStorage<number>('lifelogr-autosave-interval', 2)
const autosaveMs = computed(() => {
  const secs = Number(autosaveInterval.value)
  return (Number.isFinite(secs) && secs > 0 ? secs : 2) * 1000
})
function scheduleAutosave() {
  if (!autosaveEnabled.value || !isDirty.value) return
  // A locked note's body can't be saved (it is ciphertext); a page-title-only
  // change still can.
  if (bodyLocked.value && body.value !== loadedBody.value) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void doSave({ auto: true })
  }, autosaveMs.value)
}
watch([title, body], scheduleAutosave)

function syncFromActive() {
  if (activePage.value) {
    title.value = activePage.value.title ?? ''
    body.value = activePage.value.body
  } else {
    title.value = props.note.title ?? ''
    body.value = props.note.body
  }
  loadedTitle.value = title.value
  loadedBody.value = body.value
  titleTouched.value = false
  // Fresh undo stack per source — undo never crosses a note/page boundary.
  core.resetHistory()
}

// Resync when the note changes or the active page changes. If the active page
// no longer belongs to this note (note switch / deletion), fall back to Main.
watch(
  [() => props.note.id, activePageId],
  () => {
    if (
      activePageId.value !== null &&
      !props.note.pages.some((p) => p.id === activePageId.value)
    ) {
      activePageId.value = null
      return
    }
    // Mirror any unsaved edits for the outgoing note/page before the buffers
    // are swapped — the debounced write may not have fired yet.
    drafts.flush()
    syncFromActive()
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
  },
  { immediate: true },
)

// A rename made outside this editor (the rail's inline rename) moves
// props.note.title without touching our buffers. Re-sync the title so the
// editor shows the new name and the next save doesn't write the stale one
// back. Guarded so in-flight typing is never clobbered, and Main only — a
// page tab's buffer holds the page's title, not the note's.
watch(
  () => props.note.title,
  (t) => {
    if (!isMain.value) return
    if (title.value !== loadedTitle.value) return
    const next = t ?? ''
    if (title.value === next) return
    title.value = next
    loadedTitle.value = next
  },
)


/** A title the user typed (or cleared) is theirs — auto-title backs off. */
function onTitleInput() {
  titleTouched.value = true
}

/** Apply the ghost suggestion from the first body line. */
function applyTitleSuggestion() {
  if (!titleSuggestion.value) return
  title.value = titleSuggestion.value
  titleTouched.value = true
}

/** Fill an empty, untouched title from the body before persisting. */
function autoTitleIfEmpty(): void {
  if (title.value.trim() || titleTouched.value || !autoTitleEnabled.value) return
  const derived = deriveTitle(body.value)
  if (derived) title.value = derived
}

/** Colour label lives on the note (the tree falls back to its notebook). */
async function setColor(value: string | null) {
  try {
    await store.updateNote(props.note.id, { color: colorPatchValue(value) })
  } catch {
    /* the store already toasted the failure */
  }
}

/** Persist the buffers. Autosaves skip auto-title (it would freeze a title
 *  derived from a half-typed first line); explicit saves and flushes apply it. */
async function doSave(opts: { auto?: boolean } = {}): Promise<void> {
  // One save at a time: a flush waits for the in-flight one, then saves
  // whatever was typed meanwhile.
  while (inflight) await inflight
  if (!opts.auto) autoTitleIfEmpty()
  const sentTitle = title.value
  const sentBody = body.value
  const payload = noteSavePayload(sentTitle, loadedTitle.value, sentBody, loadedBody.value)
  if (!payload) return
  const page = isMain.value ? null : activePage.value
  if (!isMain.value && !page) return
  saving.value = true
  const run = (async () => {
    try {
      // Tags live in the text: the backend derives the note's tags from #tokens
      // in the body, so we just persist title + body.
      if (page) await store.updatePage(page.id, payload)
      else await store.updateNote(props.note.id, payload)
      savedAt.value = Date.now()
      saveFailed.value = false
      // The snapshot that was SENT is what's persisted — keystrokes typed
      // during the request stay dirty and are picked up by the next save.
      loadedTitle.value = sentTitle
      loadedBody.value = sentBody
      if (!isDirty.value) drafts.clear() // persisted — nothing left to recover
    } catch {
      // The notes store already toasted the failure; keep the edits dirty.
      saveFailed.value = true
    } finally {
      saving.value = false
    }
  })()
  inflight = run
  try {
    await run
  } finally {
    inflight = null
  }
  if (isDirty.value && !saveFailed.value) scheduleAutosave()
}

// Lock: save pending edits first, so what gets encrypted is what is on screen
// (the server encrypts the stored text). A failed save aborts the lock.
async function lockNote(passphrase: string) {
  await saveNow()
  if (isDirty.value) throw new Error('Save your changes before locking the note.')
  const res = await notesApi.encrypt(props.note.id, passphrase)
  clearNoteDrafts(props.note.id)
  return res
}

async function saveNow() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  await doSave()
}

/** Implicit save on a switch / leave — only when autosave is on. With it off,
 *  edits persist solely through an explicit save, and the hosts' guards ask. */
async function flush() {
  if (autosaveEnabled.value && isDirty.value) await saveNow()
}

async function selectPage(id: number | null) {
  // Save the outgoing page first; only an unsaved page asks before discarding.
  await flush()
  if (isDirty.value) {
    const proceed = await askConfirm({
      title: 'Discard unsaved changes?',
      message: `The ${activePage.value?.title?.trim() || 'page'} has edits that were not saved.`,
    })
    if (!proceed) return
  }
  activePageId.value = id
}

// ── Page CRUD ────────────────────────────────────────────────────────────────
async function addPage() {
  if (bodyLocked.value) {
    toast.info('Unlock the note to add pages.')
    return
  }
  await saveNow()
  const p = await store.createPage({ title: '', body: '' })
  if (p) activePageId.value = p.id
}

async function removePage(id: number) {
  const proceed = await askConfirm({
    title: 'Delete this page?',
    message: 'The page and its text will be removed.',
  })
  if (!proceed) return
  const wasActive = activePageId.value === id
  await store.deletePage(id)
  if (wasActive) activePageId.value = null
}

/** A tab rename moves the page prop but not our buffers — sync the active
 *  page's title so the next save doesn't write the old name back. */
function onPageRenamed(id: number, newTitle: string) {
  if (id === activePageId.value && title.value === loadedTitle.value) {
    title.value = newTitle
    loadedTitle.value = newTitle
  }
}

// ── Notes toolbar state ──
// Spec §9 ED6: collapsed by default in both editors, same expand affordance.
const ribbonExpanded = useLocalStorage<boolean>(
  'lifelogr-notes-ribbon-expanded',
  false,
)

// ── Emoji: the shared picker is the only entry point (spec §9 ED4) ──
const showEmoji = ref(false)
function insertEmoji(e: string) {
  applyText(e)
  showEmoji.value = false
}

// ── Media embed (image / audio / video) ──────────────────────────────────────
// The upload/embed/OCR pipeline is shared with the journal editor — see
// composables/useInlineMediaEmbed.ts. Notes media lives behind the notes API,
// and two policies genuinely differ from the journal (preserved here):
// only image embeds flip the editor to preview, and dropped paths with an
// unknown extension are uploaded but never embedded.
const fileInput = ref<HTMLInputElement | null>(null)

function triggerInsert(kind: 'image' | 'audio' | 'video') {
  if (fileInput.value) {
    fileInput.value.accept =
      kind === 'image' ? 'image/*' : kind === 'audio' ? 'audio/*' : 'video/*'
    fileInput.value.value = ''
    fileInput.value.click()
  }
}
async function onFilePicked(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  // Picked images are shrunk to a small WebP first (utils/compressImage).
  if (f) await embedFile(await compressPhoto(f))
}
const { embedFile, handleDroppedPaths: embedDroppedPaths } =
  useInlineMediaEmbed<NoteMediaResponse>({
    // Caret after the embed, so the next file lands beside it, not on top of it.
    applyText: (markdown) => {
      applyText(markdown)
      core.collapseSelection()
    },
    upload: (file) => notesApi.uploadMedia(props.note.id, file),
    uploadFromPath: (path) =>
      notesApi.uploadMediaFromPath(props.note.id, path),
    fileUrl: (media) =>
      portableMediaUrl(media.uuid) ?? notesApi.mediaFileUrl(props.note.id, media.id),
    runOcr,
    // Notes only flip to preview for image embeds; the journal flips on any
    // embed — genuine drift between the editors, preserved per editor.
    showPreview: (kind) => {
      if (kind === 'image') showPreview.value = true
    },
    embedUnknownPaths: false,
    focusEditor: () => textarea.value?.focus(),
  })

// ── Take photo: webcam modal on desktop/web, system camera app on the phone ──
const camera = useCameraCapture((file) => embedFile(file))
const { cameraOpen } = camera

// ── Tauri native drag-drop (image import from file paths) ────────────────────
const { isDragging: tauriDragging, register: registerTauriDrop } =
  useTauriDragDrop()
// The overlay flag unifies both drag sources (HTML5 + Tauri).
const dragActive = computed(() => isDragging.value || tauriDragging.value)

async function handleDroppedPaths(paths: string[]) {
  await embedDroppedPaths(paths)
  // Notes quirk kept: a dropped batch lands the editor in preview once the
  // imports finish (any type — the journal only flips per image embed).
  if (paths.length) showPreview.value = true
}

// Warn before closing the tab/window if there are unsaved edits.
function beforeUnloadGuard(e: BeforeUnloadEvent) {
  if (isDirty.value) {
    e.preventDefault()
    e.returnValue = ''
  }
}

onMounted(async () => {
  window.addEventListener('beforeunload', beforeUnloadGuard)
  void registerTauriDrop(handleDroppedPaths)
})
onUnmounted(() => {
  // Autosave disabled: closing the editor does NOT persist unsaved edits.
  ui.notesEditorIsDirty = false
  window.removeEventListener('beforeunload', beforeUnloadGuard)
})

async function onDropFiles(e: DragEvent) {
  const accepted = dragHandlers.onDrop(e)
  if (!accepted?.length) return
  textarea.value?.focus()
  for (const f of accepted) {
    if (
      f.type.startsWith('image/') ||
      f.type.startsWith('audio/') ||
      f.type.startsWith('video/')
    ) {
      await embedFile(f)
    } else if (/\.csv$/i.test(f.name) || f.type === 'text/csv') {
      const md = delimitedToMarkdown(await f.text())
      if (md) applyText('\n' + md + '\n')
    }
  }
}

// Paste handling lives in usePasteMedia (media upload → embedFile; HTML/CSV
// tables → markdown table via applyText).
const { onPaste: pasteMediaHandler } = usePasteMedia({
  uploadMedia: async (file) => {
    await embedFile(file)
  },
  applyText,
})

// ── Screen snip (desktop only) — capture → crop → OCR → text + image ─────────
// Shared with the journal (composables/useScreenSnip.ts): a snip is always
// OCR'd and lands as the recognised text with the clipped image below it.
const ocrBusy = ref(false)
// OCR language from Settings → Appearance (same key the settings tab writes).
const ocrLang = useLocalStorage<string>('lifelogr-ocr-language', 'eng')

const { snipping, snipSrc, startSnip, endSnip, onSnipCropped } =
  useScreenSnip<NoteMediaResponse>({
    enabled: isDesktop,
    ocrEnabled: caps.ocr,
    // A locked note's text (Main and pages) is ciphertext: nothing to clip into.
    canStart: () => {
      if (bodyLocked.value) {
        toast.info('Decrypt the note before clipping into it.')
        return false
      }
      return true
    },
    upload: (file) => notesApi.uploadMedia(props.note.id, file),
    fileUrl: (media) =>
      portableMediaUrl(media.uuid) ?? notesApi.mediaFileUrl(props.note.id, media.id),
    extractText: async (mediaId) =>
      (await notesApi.ocrNoteMedia(props.note.id, mediaId, ocrLang.value)).text,
    applyText,
    setOcrBusy: (b) => {
      ocrBusy.value = b
    },
    afterInsert: () => {
      showPreview.value = true
    },
    focusEditor: () => textarea.value?.focus(),
  })

/** OCR a note image and insert the text directly below its embedded markdown
 *  (plain-text blockquote — same standard as the journal). Shared by auto-OCR
 *  on upload/embed and the per-image hover OCR pill. */
async function runOcr(mediaId: number, url?: string) {
  // No OCR engine on mobile (PRD N2) — auto-OCR on embed must be a no-op.
  if (!caps.ocr) return
  ocrBusy.value = true
  try {
    const { text } = await notesApi.ocrNoteMedia(
      props.note.id,
      mediaId,
      ocrLang.value,
    )
    if (text.trim()) {
      const target =
        url ??
        body.value
          .match(new RegExp(`\\]\\(([^)]*${mediaId}/file[^)]*)\\)`))?.[1]
      if (target) {
        body.value = insertOcrBelowImage(body.value, target, text)
      } else {
        applyText(`\n\n> ${text.trim().replace(/\n/g, '\n> ')}\n`)
      }
      if (!showPreview.value) showPreview.value = true
    }
  } catch (e: unknown) {
    toast.error(`OCR failed: ${errorMessage(e)}`)
  } finally {
    ocrBusy.value = false
  }
}

// ── Web-page clip — extracts the page text server-side and inserts it as
//    markdown. (A page→image capture would need a headless browser, which is
//    too heavy; screen-snip already covers "embed as picture".) ──────────────
const showWebClip = ref(false)

async function startWebClip(url: string) {
  showWebClip.value = false
  if (bodyLocked.value) {
    toast.info('Decrypt the note before clipping into it.')
    return
  }
  try {
    const { markdown } = await notesApi.webClip(url)
    textarea.value?.focus()
    if (markdown.trim()) applyText(`\n${markdown.trim()}\n`)
  } catch (e: unknown) {
    toast.error(`Web clip failed: ${errorMessage(e)}`)
  }
}

// ── Paste-to-table helper (drop-CSV path; HTML/clipboard tables are handled
//    by usePasteMedia) ──
function delimitedToMarkdown(text: string): string {
  const lines = text
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => l.length > 0)
  if (lines.length < 2) return ''
  const delim = lines[0].includes('\t') ? '\t' : ','
  const grid = lines.map((l) => l.split(delim))
  if (!grid.length || !grid[0]?.length) return ''
  const cols = Math.max(...grid.map((r) => r.length))
  const norm = grid.map((r) => {
    const row = [...r]
    while (row.length < cols) row.push('')
    return row.map((c) => c.trim().replace(/\|/g, '\\|'))
  })
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  return [
    line(norm[0]),
    `| ${norm[0].map(() => '---').join(' | ')} |`,
    ...norm.slice(1).map(line),
  ].join('\n')
}

// ── Note-level actions ───────────────────────────────────────────────────────
async function togglePin() {
  await store.togglePin(props.note.id, !props.note.is_pinned)
}
async function changeFolder(value: string) {
  await store.updateNote(
    props.note.id,
    value ? { folder_id: Number(value) } : { clear_folder: true },
  )
}
/** Notebook <select> options in tree order, indented by nesting depth. */
const folderOptions = computed(() =>
  flattenFolderTree(props.folders).map(({ folder, depth }) => ({
    id: folder.id,
    label: `${'\u00a0\u00a0'.repeat(depth)}${depth ? '└ ' : ''}${folder.name}`,
  })),
)
function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
/** Toggle a `#tag` in the body: insert at the caret, or remove the token. */
function toggleBodyTag(name: string) {
  const token = new RegExp('(?<![\\w-])#' + escapeRe(name) + '(?![\\w-])')
  if (token.test(body.value)) {
    body.value = body.value.replace(
      new RegExp('\\s*(?<![\\w-])#' + escapeRe(name) + '(?![\\w-])'),
      '',
    )
  } else {
    applyText(' #' + name)
    showPreview.value = false
  }
}
async function onEncryptionChange() {
  await store.selectNote(props.note.id)
  syncFromActive()
}
// ── Modal confirm gate (spec §9 ED9 — no native window.confirm) ──
type ConfirmReq = { title: string; message: string; confirmLabel?: string; tone?: 'danger' | 'primary' }
const confirmReq = ref<ConfirmReq | null>(null)
let confirmResolve: ((proceed: boolean) => void) | null = null
function askConfirm(req: ConfirmReq): Promise<boolean> {
  confirmReq.value = req
  return new Promise((resolve) => {
    confirmResolve = resolve
  })
}
function settleConfirm(proceed: boolean) {
  confirmReq.value = null
  confirmResolve?.(proceed)
  confirmResolve = null
}

async function deleteNote() {
  const proceed = await askConfirm({
    title: 'Delete this note?',
    message: 'It can be restored later from the trash.',
  })
  if (!proceed) return
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  await store.deleteNote(props.note.id)
  emit('deleted')
}

// ── Export this note as a single Markdown file (frontmatter + body) ──
const exportingMd = ref(false)
async function exportMarkdown() {
  exportingMd.value = true
  try {
    // Through the shared client (blobRequest), not a raw fetch: it waits for
    // the desktop sidecar to be ready and throws ApiError with the backend's
    // detail instead of a bare status code (same path shape as
    // notesApi.exportSingleMarkdownUrl). The api module's URL builder stays
    // for direct-link downloads; this editor path needs the blob to save it.
    const blob = await blobRequest(`/notes/${props.note.id}/export/markdown`)
    const raw = (title.value || props.note.title || 'note').trim() || 'note'
    const slug =
      raw
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'note'
    await saveFile({
      data: blob,
      defaultName: `${slug}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
  } catch (e: unknown) {
    toast.error(`Export failed: ${errorMessage(e)}`)
  } finally {
    exportingMd.value = false
  }
}

// ── Preview: wiki links rendered as #note: anchors (see utils/noteMarkdown) ──
const { renderedPreview } = useMarkdownPreview(
  () => wikiLinksToMarkdown(body.value),
  () => showPreview.value,
)
const wordCount = computed(() => {
  const t = body.value.trim()
  return t ? t.split(/\s+/).length : 0
})

// ── Tags (picker) ──
async function createTag(name: string) {
  try {
    await tagsStore.createTag({ name })
    emit('tag-created')
  } catch {
    // The tags store already toasted the failure (or the tag exists already).
  }
  if (!bodyTagNames.value.has(name)) toggleBodyTag(name)
}

// ── Resizable embedded media (preview) + per-image OCR pill ─────────────────
// Wrap each <img>/<video> in a drag-resizable span; the chosen size is remembered
// per src so it survives re-renders while editing. Images also get a hover
// "OCR" pill (delegated click) that inserts extracted text below the image.
const previewEl = ref<HTMLElement | null>(null)
const inlineViewer = ref<{
  src: string
  mediaType: string
  filename?: string
} | null>(null)
const {
  wrapResizableMedia,
  onPreviewClick: onMediaPreviewClick,
  onPreviewDblClick,
  disconnect: disconnectMedia,
} = useResizableMedia({
  storageKey: 'lifelogr-note-media-sizes',
  ocrButton: caps.ocr,
  // Same inline-media cap as the journal: long notes stay cheap to render.
  maxInline: MAX_INLINE_MEDIA,
  onOcr: (src) => {
    // Note media URLs: /api/v1/notes/{noteId}/media/{mediaId}/file
    const mediaId = Number(src.match(/\/media\/(\d+)\/file/)?.[1] ?? 0)
    if (mediaId) void runOcr(mediaId, src)
  },
  onMediaDblClick: (el) => {
    const src = el.getAttribute('src') || ''
    const isVideo = el.tagName === 'VIDEO'
    inlineViewer.value = {
      src,
      mediaType: isVideo ? 'video' : 'image',
      filename: src.split('/').pop()?.split('?')[0],
    }
  },
  // Persist a settled resize into the body (?w=&h= on the media URL).
  // Manual-save semantics: it reaches the server on the next explicit Save.
  onResize: (src, w, h) => {
    const next = applyMediaSize(body.value, src, w, h)
    if (next !== body.value) body.value = next
  },
})

/** Preview clicks: tick a task checkbox, follow a [[note link]], else the
 *  media handlers (resize / OCR pill). */
function onPreviewClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null
  const box = target?.closest?.('input[type="checkbox"]') as HTMLInputElement | null
  if (box && previewEl.value) {
    if (bodyLocked.value) return
    const boxes = Array.from(previewEl.value.querySelectorAll('input[type="checkbox"]'))
    const index = boxes.indexOf(box)
    if (index >= 0) {
      const next = toggleTaskAt(body.value, index)
      if (next !== body.value) {
        body.value = next
        core.onInput()
      }
    }
    return
  }
  const anchor = target?.closest?.('a') as HTMLAnchorElement | null
  const linkTarget = parseNoteHref(anchor?.getAttribute('href'))
  if (linkTarget != null) {
    e.preventDefault()
    void followLink(linkTarget)
    return
  }
  onMediaPreviewClick(e)
}

function findNoteByTitle(t: string) {
  const want = t.trim().toLowerCase()
  return store.notes.find((n) => (n.title ?? '').trim().toLowerCase() === want)
}

/** Open the linked note; an unresolved link offers to create it (same notebook). */
async function followLink(linkTitle: string) {
  const hit = findNoteByTitle(linkTitle)
  if (hit) {
    emit('open-note', hit.id)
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
    const created = await store.createNote({
      title: linkTitle,
      body: '',
      ...(props.note.folder_id != null ? { folder_id: props.note.folder_id } : {}),
    })
    emit('open-note', created.id)
  } catch {
    /* the store already toasted the failure */
  }
}

/** After each render: style resolved/unresolved links and make task boxes live. */
function decoratePreview() {
  const root = previewEl.value
  if (!root) return
  for (const a of Array.from(root.querySelectorAll('a'))) {
    const t = parseNoteHref(a.getAttribute('href'))
    if (t == null) continue
    a.classList.add('wikilink')
    a.classList.toggle('missing', !findNoteByTitle(t))
    a.title = findNoteByTitle(t) ? `Open “${t}”` : `Create “${t}”`
  }
  const editable = !bodyLocked.value
  for (const box of Array.from(root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))) {
    box.disabled = !editable
    box.classList.add('task-box')
  }
}

// ── Outline ──
const outlineOpen = useLocalStorage<boolean>('lifelogr-notes-outline', false)
const outline = computed<OutlineItem[]>(() =>
  bodyLocked.value ? [] : extractOutline(body.value),
)
function jumpTo(item: OutlineItem) {
  if (viewMode.value === 'preview') {
    const heads = Array.from(
      previewEl.value?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6') ?? [],
    )
    const el = heads.find((h) => h.textContent?.trim() === item.text)
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    return
  }
  const el = textarea.value
  if (!el) return
  el.focus()
  el.setSelectionRange(item.offset, item.offset)
  const lineHeight = parseFloat(getComputedStyle(el).lineHeight || '16') || 16
  const y = getCaretCoordinates(el, item.offset).y - el.getBoundingClientRect().top - lineHeight
  el.scrollTop = Math.max(0, y - 24)
  if (viewMode.value === 'split') syncPreviewScroll()
}

// ── Split view: keep the preview roughly in step with the editor ──
function syncPreviewScroll() {
  const ta = textarea.value
  const pv = previewEl.value
  if (!ta || !pv || viewMode.value !== 'split') return
  const max = ta.scrollHeight - ta.clientHeight
  const ratio = max > 0 ? ta.scrollTop / max : 0
  pv.scrollTop = ratio * (pv.scrollHeight - pv.clientHeight)
}

// ── Right-click → shared AI context menu (selection + AI driven by the core) ──
const showContextMenu = ref(false)
const contextMenuPos = ref({ x: 0, y: 0 })
function onContextMenu(e: MouseEvent) {
  if (!core.getSelection().trim()) return // no selection → let the native menu show
  e.preventDefault()
  core.cacheSelection()
  const maxLeft = window.innerWidth - 240
  contextMenuPos.value = {
    x: Math.min(e.clientX, Math.max(0, maxLeft)),
    y: e.clientY,
  }
  showContextMenu.value = true
}
function copySelection() {
  const t = core.getSelectionRaw()
  if (t) navigator.clipboard.writeText(t)
}
function cutSelection() {
  const t = core.getSelectionRaw()
  if (t) {
    navigator.clipboard.writeText(t)
    core.applyToSelection('')
  }
}
/** Route a toolbar action: embed uploads are notes-local; everything else is core. */
function onToolbarAction(name: string) {
  if (name === 'embedImage') return triggerInsert('image')
  if (name === 'takePhoto') return camera.takePhoto()
  if (name === 'embedAudio') return triggerInsert('audio')
  if (name === 'embedVideo') return triggerInsert('video')
  if (name === 'clipSnip') {
    void startSnip()
    return
  }
  if (name === 'clipWeb') {
    showWebClip.value = true
    return
  }
  core.actions[name]?.()
}

// Spec §9 ED1: one heading set (H1–H4 + paragraph) in both editors. The shared
// core ships H1–H3, so the shell completes the set — core.actions is the record
// the toolbar and context menu dispatch into.
core.actions.h4 = () => core.prependLine('#### ')
core.actions.paragraph = () => {
  const el = textarea.value
  if (!el) return
  const pos = el.selectionStart
  const lineStart = body.value.lastIndexOf('\n', pos - 1) + 1
  const lineEnd = body.value.indexOf('\n', pos)
  const old = body.value.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
  const next = old.replace(/^\s{0,3}#{1,6}\s+/, '')
  if (next === old) return // already a paragraph line
  body.value =
    body.value.slice(0, lineStart) +
    next +
    body.value.slice(lineEnd < 0 ? body.value.length : lineEnd)
  core.onInput()
  void nextTick(() => {
    el.focus()
    el.selectionStart = el.selectionEnd = Math.max(
      lineStart,
      pos - (old.length - next.length),
    )
  })
}

// Re-wrap embedded media as resizable nodes whenever the preview renders.
watch(
  [renderedPreview, showPreview],
  () => {
    if (showPreview.value)
      nextTick(() => {
        wrapResizableMedia(previewEl.value)
        decoratePreview()
      })
  },
  // A note opened straight into preview/split renders before this runs.
  { immediate: true },
)
onUnmounted(() => {
  disconnectMedia()
})

// ── Note actions menu ("⋯" in the header; the mobile sheet bar opens it too) ──
const actionsMenu = ref<{ x: number; y: number; view: 'main' | 'move' | 'outline' } | null>(null)
function openActions(e?: MouseEvent, view: 'main' | 'move' | 'outline' = 'main') {
  const r = (e?.currentTarget as HTMLElement | null)?.getBoundingClientRect()
  actionsMenu.value = { x: r ? r.right - 200 : 0, y: r ? r.bottom + 4 : 0, view }
}
const actionItems = computed<ActionMenuItem[]>(() => {
  const view = actionsMenu.value?.view ?? 'main'
  if (view === 'move') {
    return [
      { id: 'move:', label: 'Unfiled', checked: props.note.folder_id == null },
      ...flattenFolderTree(props.folders).map(({ folder, depth }) => ({
        id: `move:${folder.id}`,
        label: folder.name,
        depth,
        checked: props.note.folder_id === folder.id,
      })),
    ]
  }
  if (view === 'outline') {
    return outline.value.length
      ? outline.value.map((h, i) => ({ id: `jump:${i}`, label: h.text, depth: h.level - 1 }))
      : [{ id: 'none', label: 'No headings yet', disabled: true }]
  }
  const locked = bodyLocked.value
  const items: ActionMenuItem[] = [
    {
      id: 'pin',
      label: props.note.is_pinned ? 'Unpin' : 'Pin to top',
      icon: props.note.is_pinned ? PinOff : Pin,
    },
    {
      id: 'color',
      label: 'Colour',
      swatches: [...COLOR_SWATCHES],
      swatchValue: noteColorValue(props.note.color) ?? '',
    },
    { id: 'move', label: 'Move to notebook…', icon: FolderInput },
  ]
  if (isMobile) {
    items.push(
      { id: 'tags', label: 'Tags…', icon: Hash, disabled: locked },
      { id: 'outline', label: 'Outline…', icon: List, disabled: locked },
      { id: 'find', label: 'Find & replace', icon: Search, disabled: locked },
      { id: 'add-page', label: 'Add page', icon: FilePlus2, disabled: locked },
      props.note.is_encrypted
        ? { id: 'lock', label: 'Unlock note…', icon: LockOpen }
        : { id: 'lock', label: 'Lock with passphrase…', icon: Lock },
    )
  }
  items.push({ id: 'new', label: 'New note', icon: Plus })
  if (caps.exportImport) items.push({ id: 'export', label: 'Export as Markdown', icon: Download })
  items.push({ id: 'delete', label: 'Delete note', icon: Trash2, danger: true })
  return items
})
async function onAction(id: string) {
  const anchor = actionsMenu.value
  actionsMenu.value = null
  if (id === 'pin') return togglePin()
  if (id.startsWith('color:')) return setColor(id.slice(6) || null)
  if (id === 'move' || id === 'outline') {
    // Re-open in place with the sub-list (both menus share one anchor).
    await nextTick()
    actionsMenu.value = { x: anchor?.x ?? 0, y: anchor?.y ?? 0, view: id }
    return
  }
  if (id.startsWith('move:')) return changeFolder(id.slice(5))
  if (id.startsWith('jump:')) {
    const item = outline.value[Number(id.slice(5))]
    if (item) jumpTo(item)
    return
  }
  if (id === 'tags') {
    showTags.value = true
    return
  }
  if (id === 'find') {
    if (viewMode.value === 'preview') viewMode.value = 'edit'
    core.showFind.value = true
    return
  }
  if (id === 'add-page') return addPage()
  if (id === 'lock') return encBadge.value?.open()
  if (id === 'new') return emit('new-note')
  if (id === 'export') return exportMarkdown()
  if (id === 'delete') return deleteNote()
}

// ── Save status (desktop status bar; the mobile sheet bar shows it too) ──
const saveStatus = computed<{ kind: 'saving' | 'dirty' | 'error' | 'saved' | 'idle'; text: string }>(() => {
  if (saving.value) return { kind: 'saving', text: 'Saving…' }
  if (saveFailed.value && isDirty.value) return { kind: 'error', text: 'Not saved — retry with Ctrl+S' }
  if (isDirty.value)
    return autosaveEnabled.value
      ? { kind: 'dirty', text: 'Edited' }
      : { kind: 'dirty', text: isMobile ? 'Unsaved' : 'Unsaved — Ctrl+S' }
  if (savedAt.value) return { kind: 'saved', text: 'Saved' }
  return { kind: 'idle', text: '' }
})

// ── Mobile: keep the formatting strip above the on-screen keyboard ──
const kbInset = ref(0)
/** Keyboard up, however the WebView reacts to it: either the keyboard overlays
 *  the page (visual viewport < window → kbInset) or the whole window resizes
 *  (both shrink — so compare with the tallest height seen at this width). */
const kbOpen = ref(false)
let fullHeight = { width: 0, height: 0 }
function onViewportResize() {
  const vv = window.visualViewport
  if (!vv) return
  kbInset.value = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
  if (vv.width !== fullHeight.width) fullHeight = { width: vv.width, height: 0 } // rotated
  fullHeight.height = Math.max(fullHeight.height, window.innerHeight, vv.height)
  kbOpen.value = kbInset.value > 0 || fullHeight.height - vv.height > 150
}
onMounted(() => {
  if (!isMobile) return
  onViewportResize()
  window.visualViewport?.addEventListener('resize', onViewportResize)
  window.visualViewport?.addEventListener('scroll', onViewportResize)
})
onUnmounted(() => {
  window.visualViewport?.removeEventListener('resize', onViewportResize)
  window.visualViewport?.removeEventListener('scroll', onViewportResize)
})
function insertLinkTrigger() {
  if (viewMode.value === 'preview') viewMode.value = 'edit'
  applyText('[[')
  void nextTick(() => wiki.onInput())
}
function insertTagTrigger() {
  if (viewMode.value === 'preview') viewMode.value = 'edit'
  applyText('#')
  void nextTick(() => tagOnInput())
}

// ── Flush on leave: switching notes (re-key), routes, or closing the window ──
onBeforeRouteLeave(async () => {
  await flush()
  return true
})
// The global route guard runs before component guards on same-route
// navigations (e.g. the mobile sheet's ?note= back step) — let it flush us.
ui.setNotesEditorFlush(flush)
onUnmounted(() => ui.setNotesEditorFlush(null))
onBeforeUnmount(() => {
  // The editor is keyed by note id, so a note switch unmounts it. Persist
  // what's pending; doSave reads every value it needs before its first await.
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (autosaveEnabled.value && isDirty.value && !(bodyLocked.value && body.value !== loadedBody.value)) {
    void doSave()
  }
})

// Exposed so a host (NotesView / MobileNotesView) can flush before switching
// notes and drive the mobile sheet's "⋯" and status.
defineExpose({ isDirty, saveNow, flush, openActions, saveStatus, viewMode, setViewMode })
</script>

<template>
<!-- eslint-disable vue/no-v-html -- all v-html here renders output of the
     sanitized markdown pipeline (utils/markdown.ts: marked + DOMPurify) -->
  <div
    class="note-editor relative flex flex-col h-full bg-surface"
    :class="{ mobile: isMobile }"
    @dragenter="dragHandlers.onDragenter"
    @dragover="dragHandlers.onDragover"
    @dragleave="dragHandlers.onDragleave"
    @drop="onDropFiles"
  >
    <input ref="fileInput" type="file" class="hidden" @change="onFilePicked" />

    <!-- Drop overlay -->
    <div
      v-if="dragActive"
      class="absolute inset-0 z-50 flex items-center justify-center bg-accent/10 border-2 border-dashed border-accent rounded pointer-events-none"
    >
      <span class="text-accent text-sm font-medium">Drop image / audio / video to embed</span>
    </div>

    <!-- Header: title + view controls + note menu. On mobile it is just the
         title (the sheet bar owns preview / ⋯), and it folds away while typing. -->
    <div
      v-show="!writing"
      class="note-header"
      :class="{ banded: !!headerTint }"
      :style="headerTint ? { '--band': headerTint } : undefined"
    >
      <input
        v-model="title"
        :placeholder="isMain ? 'Untitled note' : 'Page title'"
        :aria-label="isMain ? 'Note title' : 'Page title'"
        :disabled="isMain && note.is_encrypted"
        class="title-input"
        @input="onTitleInput"
      />
      <button
        v-if="titleSuggestion && !isMobile"
        class="shrink-0 max-w-36 truncate text-[10px] text-text-muted hover:text-accent cursor-pointer transition-colors"
        :title="`Use as title: ${titleSuggestion}`"
        @click="applyTitleSuggestion"
      >
        Auto: {{ titleSuggestion }}
      </button>
      <EncryptionBadge
        ref="encBadge"
        :hide-button="isMobile"
        :is-encrypted="note.is_encrypted"
        entity-label="note"
        scope-note="Encrypts the note's text only — attached images, audio, and video stay as-is on disk."
        :check-status="() => notesApi.encryptionStatus(note.id)"
        :encrypt="lockNote"
        :decrypt="(p) => notesApi.decrypt(note.id, p)"
        @change="onEncryptionChange"
      />
      <template v-if="!isMobile">
        <button
          class="iconbtn"
          :class="{ on: note.is_pinned }"
          :title="note.is_pinned ? 'Unpin note' : 'Pin note'"
          :aria-label="note.is_pinned ? 'Unpin note' : 'Pin note'"
          :aria-pressed="note.is_pinned"
          @click="togglePin"
        >
          <Pin :size="14" />
        </button>
        <span class="hdr-sep" />
        <div class="seg" role="group" aria-label="View">
          <button
            :class="{ on: viewMode === 'edit' }"
            title="Edit"
            aria-label="Edit"
            :aria-pressed="viewMode === 'edit'"
            @click="setViewMode('edit')"
          >
            <Pencil :size="13" />
          </button>
          <button
            :class="{ on: viewMode === 'split' }"
            title="Side-by-side preview"
            aria-label="Side-by-side preview"
            :aria-pressed="viewMode === 'split'"
            @click="setViewMode('split')"
          >
            <Columns2 :size="13" />
          </button>
          <button
            :class="{ on: viewMode === 'preview' }"
            title="Preview"
            aria-label="Preview"
            :aria-pressed="viewMode === 'preview'"
            @click="setViewMode('preview')"
          >
            <Eye :size="13" />
          </button>
        </div>
        <button
          class="iconbtn"
          :class="{ on: outlineOpen }"
          title="Outline"
          aria-label="Outline"
          :aria-pressed="outlineOpen"
          @click="outlineOpen = !outlineOpen"
        >
          <List :size="14" />
        </button>
        <button
          v-if="caps.ai"
          class="iconbtn"
          :class="{ on: showAi }"
          title="AI tools"
          aria-label="AI tools"
          :aria-pressed="showAi"
          @click="showAi = !showAi"
        >
          <Sparkles :size="14" />
        </button>
        <button
          class="iconbtn"
          title="More actions"
          aria-label="More note actions"
          aria-haspopup="menu"
          @click="openActions($event)"
        >
          <MoreHorizontal :size="15" />
        </button>
      </template>
    </div>

    <!-- Shared formatting toolbar (desktop) — collapsed by default (spec §9 ED6) -->
    <div v-if="!isMobile" class="ribbon-wrap relative">
      <button
        class="flex items-center gap-1 w-full px-2 py-0.5 text-[10px] text-text-muted hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-colors"
        :aria-expanded="ribbonExpanded"
        @click="ribbonExpanded = !ribbonExpanded"
      >
        <ChevronDown v-if="!ribbonExpanded" :size="10" />
        <ChevronUp v-else :size="10" />
        Formatting
      </button>
      <div v-if="ribbonExpanded">
        <EditorToolbar
          mode="notes"
          :active-formats="core.activeFormats.value"
          :undo-count="core.undoStack.value.length"
          :redo-count="core.redoStack.value.length"
          :show-emoji="showEmoji"
          :show-find="core.showFind.value"
          :is-desktop="isDesktop"
          :can-clip-web="caps.webClip"
          :ui="ui"
          @action="onToolbarAction"
          @toggle-emoji="showEmoji = !showEmoji"
          @toggle-find="core.showFind.value = !core.showFind.value"
        />
        <EmojiPicker
          v-if="showEmoji"
          class="absolute right-2 top-full z-40"
          @select="insertEmoji"
          @close="showEmoji = false"
        />
      </div>
    </div>

    <!-- Page tabs -->
    <NotePageTabs
      v-if="!isMobile || (hasPages && !writing)"
      :note="note"
      :active-page-id="activePageId"
      @select="selectPage"
      @add="addPage"
      @remove="removePage"
      @renamed="onPageRenamed"
    />

    <!-- Body: editor | preview (| outline) -->
    <div class="flex-1 overflow-hidden flex min-h-0">
      <div
        v-if="bodyLocked"
        class="flex-1 flex items-center justify-center px-3 text-center text-xs text-text-muted"
      >
        <template v-if="isMobile">
          <span class="flex flex-col items-center gap-3">
            <span>🔒 This note is encrypted.</span>
            <button class="rounded-lg bg-accent px-4 py-2 text-sm text-white" @click="encBadge?.open()">
              Unlock
            </button>
          </span>
        </template>
        <template v-else>🔒 This note is encrypted. Use the lock icon in the header to decrypt it.</template>
      </div>
      <template v-else>
        <textarea
          v-show="showEditorPane"
          ref="textarea"
          v-model="body"
          class="body-input custom-scrollbar"
          :class="{ half: viewMode === 'split' }"
          :style="
            isMobile
              ? 'font-family: var(--editor-font)'
              : 'font-family: var(--editor-font); font-size: var(--editor-font-size)'
          "
          placeholder="Start writing… use [[ to link a note, # to tag"
          aria-label="Note text"
          @input="onEditorInput"
          @keydown="core.onTextareaKeydown"
          @keydown.capture="onEditorKeydownCapture"
          @keyup="core.cacheSelection"
          @mouseup="core.cacheSelection"
          @select="core.cacheSelection"
          @focus="onEditorFocus"
          @blur="onEditorBlur"
          @paste="pasteMediaHandler"
          @contextmenu="onContextMenu"
          @scroll="syncPreviewScroll"
        />
        <div
          v-show="showPreview"
          ref="previewEl"
          class="preview md-body custom-scrollbar"
          :class="{ half: viewMode === 'split' }"
          aria-label="Preview"
          @click="onPreviewClick"
          @dblclick="onPreviewDblClick"
          v-html="renderedPreview"
        />
      </template>
      <NoteOutline
        v-if="outlineOpen && !isMobile && !bodyLocked"
        :items="outline"
        @jump="jumpTo"
        @close="outlineOpen = false"
      />
    </div>

    <!-- Linked from (backlinks) — main page only -->
    <NoteBacklinks
      v-if="isMain && (!isMobile || viewMode === 'preview')"
      :note-id="note.id"
      :refresh-key="`${note.title ?? ''}|${savedAt ?? 0}`"
      @open="emit('open-note', $event)"
    />

    <!-- Desktop status bar: notebook · tags · save state · words -->
    <div v-if="!isMobile" class="status-bar">
      <select
        :value="note.folder_id == null ? '' : note.folder_id"
        class="folder-sel"
        title="Notebook"
        aria-label="Notebook"
        @change="changeFolder(($event.target as HTMLSelectElement).value)"
      >
        <option value="">Unfiled</option>
        <option v-for="f in folderOptions" :key="f.id" :value="f.id">
          {{ f.label }}
        </option>
      </select>
      <div class="relative shrink-0">
        <button
          class="tagbtn"
          :disabled="!canTag"
          :aria-expanded="showTags"
          @click="showTags = !showTags"
        >
          <Hash :size="11" />{{ bodyTagNames.size ? bodyTagNames.size : 'Tags' }}
        </button>
        <NoteTagPicker
          v-if="showTags"
          :all-tags="allTags"
          :selected="bodyTagNames"
          @toggle="toggleBodyTag"
          @create="createTag"
          @close="showTags = false"
        />
      </div>
      <span class="flex-1" />
      <span
        class="save-state"
        :class="saveStatus.kind"
        role="status"
        :title="autosaveEnabled ? 'Notes autosave as you type (Settings → Editor)' : 'Autosave is off — press Ctrl+S to save'"
      >
        <Loader v-if="saveStatus.kind === 'saving'" :size="10" class="animate-spin" />
        <AlertCircle v-else-if="saveStatus.kind === 'error'" :size="10" />
        <Check v-else-if="saveStatus.kind === 'saved'" :size="10" />
        {{ saveStatus.text }}
      </span>
      <button
        v-if="isDirty && !autosaveEnabled"
        class="text-[10px] text-accent hover:underline"
        @click="saveNow"
      >
        Save
      </button>
      <span class="wc">{{ wordCount }} words</span>
    </div>

    <!-- Mobile formatting strip — sits above the on-screen keyboard -->
    <div
      v-if="isMobile && bodyFocused && showEditorPane && !bodyLocked"
      class="fmt-strip"
      :style="kbInset ? { marginBottom: kbInset + 'px' } : undefined"
      role="toolbar"
      aria-label="Formatting"
    >
      <button aria-label="Bold" @mousedown.prevent @click="core.actions.bold()"><Bold :size="18" /></button>
      <button aria-label="Italic" @mousedown.prevent @click="core.actions.italic()"><Italic :size="18" /></button>
      <button aria-label="Heading" @mousedown.prevent @click="core.actions.h2()"><Heading2 :size="18" /></button>
      <button aria-label="Bulleted list" @mousedown.prevent @click="core.actions.ul()"><ListIcon :size="18" /></button>
      <button aria-label="Checklist" @mousedown.prevent @click="core.actions.checklist()"><ListChecks :size="18" /></button>
      <button aria-label="Link a note" @mousedown.prevent @click="insertLinkTrigger"><Link2 :size="18" /></button>
      <button aria-label="Add a tag" @mousedown.prevent @click="insertTagTrigger"><Hash :size="18" /></button>
      <button aria-label="Quote" @mousedown.prevent @click="core.actions.quote()"><Quote :size="18" /></button>
      <button aria-label="Code" @mousedown.prevent @click="core.actions.code()"><Code :size="18" /></button>
      <button aria-label="Insert image" @mousedown.prevent @click="triggerInsert('image')"><ImagePlus :size="18" /></button>
      <button aria-label="Take photo" @mousedown.prevent @click="camera.takePhoto()"><Camera :size="18" /></button>
      <button
        aria-label="Undo"
        :disabled="!core.undoStack.value.length"
        @mousedown.prevent
        @click="core.actions.undo()"
      >
        <Undo2 :size="18" />
      </button>
      <button
        aria-label="Redo"
        :disabled="!core.redoStack.value.length"
        @mousedown.prevent
        @click="core.actions.redo()"
      >
        <Redo2 :size="18" />
      </button>
    </div>

    <!-- Mobile tag sheet (opened from the ⋯ menu) -->
    <NoteTagPicker
      v-if="showTags && isMobile"
      :all-tags="allTags"
      :selected="bodyTagNames"
      @toggle="toggleBodyTag"
      @create="createTag"
      @close="showTags = false"
    />

    <!-- Note actions (⋯) -->
    <ActionMenu
      v-if="actionsMenu"
      :items="actionItems"
      :x="actionsMenu.x"
      :y="actionsMenu.y"
      :title="
        actionsMenu.view === 'move'
          ? 'Move to notebook'
          : actionsMenu.view === 'outline'
            ? 'Outline'
            : note.title?.trim() || 'Untitled note'
      "
      @select="onAction"
      @close="actionsMenu = null"
    />

    <!-- Right-click → shared AI context menu (no encrypt item in notes) -->
    <EditorContextMenu
      :enable-encrypt="false"
      :enable-ai="caps.ai"
      :visible="showContextMenu"
      :position="contextMenuPos"
      :ai-loading="core.aiLoading.value"
      :ai-result="core.aiResult.value"
      :ai-result-mode="core.aiResultMode.value"
      :ai-param-value="core.aiParamValue.value"
      :selected-text="core.getSelection()"
      @close="showContextMenu = false"
      @copy="copySelection"
      @cut="cutSelection"
      @bold="core.actions.bold()"
      @italic="core.actions.italic()"
      @table="core.actions.table()"
      @hr="core.actions.hr()"
      @run-ai-tool="(mode: string) => core.runAiTool(mode)"
      @open-ai-drawer="showAi = true"
      @ai-result-replace="core.aiResultReplace"
      @ai-result-insert="core.aiResultInsert"
      @ai-result-retry="core.aiResultRetry"
      @ai-result-copy="core.aiResultCopy"
      @apply-tool-param="(value: string) => core.applyToolParam(value)"
      @close-result="core.clearAiResult"
    />

    <!-- AI tools overlay -->
    <div
      v-if="showAi && caps.ai"
      class="absolute right-2 top-12 bottom-10 w-72 z-40 rounded-lg border border-border bg-surface shadow-xl overflow-hidden flex flex-col"
    >
      <div class="flex items-center justify-between px-2 py-1 border-b border-border">
        <span class="text-[10px] font-bold uppercase tracking-wider text-text-muted">AI Tools</span>
        <button
          class="text-text-muted hover:text-text-primary text-xs"
          aria-label="Close AI tools"
          @click="showAi = false"
        >
          ✕
        </button>
      </div>
      <div class="flex-1 overflow-hidden">
        <AiDrawerPanel :get-selection="core.getSelection" :apply-text="applyText" @close="showAi = false" />
      </div>
    </div>

    <!-- Screen-snip crop overlay (desktop) -->
    <SnipOverlay v-if="snipping && snipSrc" :src="snipSrc" @cropped="onSnipCropped" @cancel="endSnip" />

    <!-- OCR running toast -->
    <div v-if="ocrBusy" class="ocr-toast"><Loader :size="13" class="animate-spin" /> Running OCR…</div>

    <!-- Web-page clip URL prompt -->
    <WebClipModal v-if="showWebClip" @clip="startWebClip" @cancel="showWebClip = false" />
    <CameraCapture
      v-if="cameraOpen"
      @captured="camera.onCaptured"
      @fallback="camera.onFallback"
      @close="cameraOpen = false"
    />

    <!-- Crash-recovery prompt: a stored draft differs from the saved note -->
    <ConfirmDialog
      v-if="drafts.pendingDraft.value"
      title="Recover unsaved changes?"
      :message="draftPrompt ?? ''"
      confirm-label="Restore"
      cancel-label="Discard"
      tone="primary"
      @confirm="drafts.restore()"
      @cancel="drafts.discard()"
    />

    <!-- Delete / discard / create-link confirmations (spec §9 ED9) -->
    <ConfirmDialog
      v-if="confirmReq"
      :title="confirmReq.title"
      :message="confirmReq.message"
      :confirm-label="confirmReq.confirmLabel"
      :tone="confirmReq.tone"
      @confirm="settleConfirm(true)"
      @cancel="settleConfirm(false)"
    />

    <!-- Single inline media opened by double-click from the preview -->
    <MediaViewer v-if="inlineViewer" :items="[]" :single="inlineViewer" @close="inlineViewer = null" />

    <!-- Inline autocompletes: #tags and [[note links]] -->
    <TagAutocomplete
      v-if="tagAcActive"
      :rows="tagAcRows"
      :active-index="tagAcIndex"
      :coords="tagAcCoords"
      @pick="tagPick"
    />
    <TagAutocomplete
      v-if="wiki.active.value"
      kind="note"
      :rows="wiki.rows.value"
      :active-index="wiki.activeIndex.value"
      :coords="wiki.coords.value"
      @pick="wiki.pick"
    />
  </div>
</template>

<style scoped>
.ribbon-wrap {
  border-bottom: 1px solid var(--color-border);
}

/* ── Header ── */
.note-header {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.45rem 0.6rem 0.45rem 0.9rem;
  border-bottom: 1px solid var(--color-border);
}
/* Band mode: a tinted header with a solid colour edge on the left. */
.note-header.banded {
  background-image: linear-gradient(
    to right,
    var(--band) 0 4px,
    color-mix(in srgb, var(--band) 14%, transparent) 4px
  );
}
.title-input {
  flex: 1;
  min-width: 0;
  background: transparent;
  outline: none;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
}
.title-input::placeholder {
  color: var(--color-text-muted);
}
.title-input:disabled {
  opacity: 0.7;
}
.mobile .note-header {
  padding: 14px 20px 4px;
  border-bottom: none;
}
.mobile .title-input {
  font-size: 23px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.hdr-sep {
  width: 1px;
  height: 16px;
  margin: 0 0.15rem;
  background: var(--color-border);
}
.iconbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 0.35rem;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition:
    background-color 0.15s,
    color 0.15s;
}
.mobile .iconbtn {
  width: 40px;
  height: 40px;
}
.iconbtn:hover {
  background: var(--color-surface-hover);
  color: var(--color-text-primary);
}
.iconbtn.on {
  color: var(--color-accent);
}
.seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 0.4rem;
  background: var(--color-surface-hover);
}
.seg button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 22px;
  border-radius: 0.3rem;
  color: var(--color-text-muted);
}
.seg button:hover {
  color: var(--color-text-primary);
}
.seg button.on {
  background: var(--color-surface);
  color: var(--color-accent);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.15);
}

/* ── Body ── */
.body-input {
  flex: 1;
  min-width: 0;
  width: 100%;
  resize: none;
  background: transparent;
  padding: 0.9rem 1.1rem;
  font-size: 14px;
  line-height: 1.65;
  color: var(--color-text-primary);
  outline: none;
}
.mobile .body-input {
  padding: 10px 20px 40vh; /* room to scroll the last line up off the keyboard */
  font-size: 17px; /* ≥16px stops mobile WebViews zooming on focus */
  line-height: 1.7;
}
.mobile .preview {
  padding: 10px 20px 32px;
  font-size: 17px;
  line-height: 1.7;
}
.preview {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 0.9rem 1.1rem;
  font-size: 14px;
  color: var(--color-text-primary);
}
.body-input.half,
.preview.half {
  flex-basis: 50%;
}
.preview.half {
  border-left: 1px solid var(--color-border);
}
.preview :deep(a.wikilink) {
  color: var(--color-accent);
  text-decoration: none;
  border-bottom: 1px dashed color-mix(in srgb, var(--color-accent) 60%, transparent);
  cursor: pointer;
}
.preview :deep(a.wikilink.missing) {
  color: var(--color-text-muted);
  border-bottom-style: dotted;
}
.preview :deep(input.task-box) {
  cursor: pointer;
  accent-color: var(--color-accent);
}
.mobile .preview :deep(input.task-box) {
  width: 18px;
  height: 18px;
  vertical-align: -3px;
}

/* ── Status bar (desktop) ── */
.status-bar {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.3rem 0.6rem;
  border-top: 1px solid var(--color-border);
  background: var(--color-editor);
}
.folder-sel {
  max-width: 11rem;
  background: var(--color-surface-hover);
  border: 1px solid var(--color-border);
  border-radius: 0.35rem;
  padding: 0.15rem 0.35rem;
  font-size: 11px;
  color: var(--color-text-primary);
  outline: none;
}
.tagbtn {
  display: inline-flex;
  align-items: center;
  gap: 0.15rem;
  padding: 0.2rem 0.45rem;
  border-radius: 0.35rem;
  font-size: 11px;
  color: var(--color-text-secondary);
  background: var(--color-surface-hover);
  cursor: pointer;
  transition: color 0.15s;
}
.tagbtn:hover:not(:disabled) {
  color: var(--color-accent);
}
.tagbtn:disabled {
  opacity: 0.5;
  cursor: default;
}
.save-state {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 10px;
  color: var(--color-text-muted);
}
.save-state.dirty {
  color: var(--color-text-secondary);
}
.save-state.error {
  color: var(--color-danger, #ef4444);
}
.wc {
  font-size: 10px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

/* ── Mobile formatting strip ── */
.fmt-strip {
  display: flex;
  gap: 2px;
  padding: 4px 6px calc(4px + env(safe-area-inset-bottom));
  overflow-x: auto;
  scrollbar-width: none;
  border-top: 1px solid var(--color-border);
  background: var(--color-editor);
}
.fmt-strip::-webkit-scrollbar {
  display: none;
}
.fmt-strip button {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 44px;
  height: 44px;
  border-radius: 8px;
  color: var(--color-text-secondary);
}
.fmt-strip button:active {
  background: var(--color-surface-hover);
}
.fmt-strip button:disabled {
  opacity: 0.35;
}

/* ── Resizable embedded media ── */
:deep(.rmedia) {
  display: inline-block;
  resize: both;
  overflow: hidden;
  max-width: 100%;
  border: 1px solid var(--color-border);
  border-radius: 0.4rem;
  line-height: 0;
}
:deep(.rmedia > img),
:deep(.rmedia > video) {
  width: 100%;
  height: 100%;
  display: block;
}

/* ── OCR toast ── */
.ocr-toast {
  position: absolute;
  bottom: 3rem;
  left: 50%;
  transform: translateX(-50%);
  z-index: 50;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.4rem 0.75rem;
  border-radius: 0.5rem;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.3);
  font-size: 12px;
  color: var(--color-text-secondary);
}
</style>
