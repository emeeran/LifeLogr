import {
  lazy,
  Suspense,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Edit3,
  Eye,
  LayoutTemplate,
  Loader,
  Lock,
  Mic,
  Paperclip,
  Sparkles,
  Square,
  Tag,
} from 'lucide-react'
import { aiStatus, suggestTags } from '../../api/ai'
import { ApiError } from '../../api/client'
import {
  decryptEntry,
  decryptText,
  encryptEntry,
  encryptionStatus,
  encryptText,
} from '../../api/encryption'
import { entriesApi } from '../../api/entries'
import { mediaApi } from '../../api/media'
import { useAttachments } from '../../composables/useAttachments'
import { useAutoSave } from '../../composables/useAutoSave'
import { useCameraCapture } from '../../composables/useCameraCapture'
import { useDragDrop } from '../../composables/useDragDrop'
import { todayIsoKey } from '../../composables/useFormat'
import { MAX_INLINE_MEDIA, useInlineMediaEmbed } from '../../composables/useInlineMediaEmbed'
import { useLocalStorage } from '../../composables/useLocalStorage'
import { useMarkdownPreview } from '../../composables/useMarkdownPreview'
import { useMounted, useUnmounted } from '../../composables/useMounted'
import { usePasteMedia } from '../../composables/usePasteMedia'
import { RecordingsContext, useRecordings } from '../../composables/useRecordings'
import { useResizableMedia } from '../../composables/useResizableMedia'
import { useRichTextEditor } from '../../composables/useRichTextEditor'
import { useStableCallback } from '../../composables/useStableCallback'
import { useStateRef } from '../../composables/useStateRef'
import { useWatch } from '../../composables/useWatch'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useTemplatesStore } from '../../stores/templates'
import { useToastStore } from '../../stores/toast'
import { useUiStore } from '../../stores/ui'
import type { EntryCreate, MediaResponse } from '../../types'
import { deriveTitle } from '../../utils/autoTitle'
import { compressPhotos } from '../../utils/compressImage'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'
import { portableMediaUrl } from '../../utils/markdown'
import { applyMediaSize, insertOcrBelowImage } from '../../utils/markdownMedia'
import { readStorage, writeStorage } from '../../utils/storage'
import { countWords } from '../../utils/text'
import ConfirmDialog from '../common/ConfirmDialog'
import EncryptionBadge from '../common/EncryptionBadge'
import Transition from '../common/Transition'
import EditorContextMenu from '../editor/EditorContextMenu'
import EditorToolbar from '../editor/EditorToolbar'
import MediaGrid from '../media/MediaGrid'
import EntryRecordings from '../recordings/EntryRecordings'
import FloatingPlayback from '../recordings/FloatingPlayback'
import FloatingRecorder from '../recordings/FloatingRecorder'
import EditorStatusBar from './EditorStatusBar'
import EntryEditorHeader from './EntryEditorHeader'
import type { EntryEditorProps } from './entryEditorHandle'
import EntryFindBar from './EntryFindBar'
import EntryTagRow from './EntryTagRow'
import { useEditorPrompt } from './useEditorPrompt'
import { useEntryDate } from './useEntryDate'
import { useEntryDraft } from './useEntryDraft'
import './EntryEditor.css'

// On-demand dialogs/overlays: lazy so their code is only fetched when first
// opened, not with the editor.
const MediaViewer = lazy(() => import('../media/MediaViewer'))
const TemplatePicker = lazy(() => import('../templates/TemplatePicker'))
const EmojiPicker = lazy(() => import('../common/EmojiPicker'))
const CameraCapture = lazy(() => import('../media/CameraCapture'))

const DEFAULT_TEMPLATE_KEY = 'lifelogr-default-template'
const AUTOPICK_CLEARED_KEY = 'lifelogr-template-autopick-cleared'

// Which entry is being edited, read live: saves, uploads and loads outlive the
// render that started them, and the store moves on (a create gives the entry
// its id) before React re-renders.
const editingId = () => useUiStore.getState().editingEntryId
const isPersisted = (id: number | null) => id != null && id > 0
const hasEntryNow = () => isPersisted(editingId())
const liveIsNew = {
  get current() {
    return editingId() === -1
  },
}
const liveEntryId = {
  get current() {
    return editingId()
  },
}

const toast = () => useToastStore.getState()
const refreshAll = () => useEntriesStore.getState().refreshAll()
const mediaFileUrl = (media: MediaResponse) =>
  portableMediaUrl(media.uuid) ?? mediaApi.fileUrl(media.id)

const EDITOR_FONT = {
  fontFamily: 'var(--editor-font)',
  fontSize: 'var(--editor-font-size)',
}

/** Look of a controls-bar button that is lit while its panel or mode is on. */
const barToggle = (on: boolean) =>
  cx(
    'p-1 rounded cursor-pointer transition-colors',
    on
      ? 'bg-accent/20 text-accent'
      : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover',
  )
const modeToggle = (on: boolean) =>
  cx(
    'flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer transition-colors',
    on ? 'bg-accent/20 text-accent' : 'text-text-secondary hover:text-text-primary',
  )

interface SavedEntry {
  body: string
  title: string | null
  tagIds: number[]
}

export default function EntryEditor({ ref, onLiveChange }: EntryEditorProps) {
  const editingEntryId = useUiStore((s) => s.editingEntryId)
  const newEntryDate = useUiStore((s) => s.newEntryDate)
  const editRequestNonce = useUiStore((s) => s.editRequestNonce)
  const dailyWordGoal = useUiStore((s) => s.dailyWordGoal)
  const activeDrawer = useUiStore((s) => s.activeDrawer)
  const calendarEntries = useEntriesStore((s) => s.calendarEntries)
  const isNew = editingEntryId === -1
  const hasEntry = isPersisted(editingEntryId)

  // ── Buffers ──
  const [title, setTitle, titleRef] = useStateRef('')
  const [body, setBody, bodyRef] = useStateRef('')
  const [tagIds, setTagIds, tagIdsRef] = useStateRef<number[]>([])
  const [isEncrypted, setIsEncrypted, isEncryptedRef] = useStateRef(false)
  // No mood selector in the editor anymore, but the field still round-trips:
  // `mood` is loaded from the entry and re-sent on save so an existing value
  // survives a body edit (the API/model are unchanged).
  const mood = useRef('')
  // Which template the current entry was created from. Captured at creation
  // (default auto-apply or explicit pick) and sent once on create, powering the
  // Timeline template filter. null = blank / no template.
  const selectedTemplateId = useRef<number | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)

  // ── View state ──
  const [showPreview, setShowPreview] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [focusMode, setFocusMode] = useState(false)
  const [typewriterMode, setTypewriterMode] = useState(false)
  const [showToolbar, setShowToolbar] = useState(false)
  const [showDatePop, setShowDatePop] = useState(false)
  const [showTemplates, setShowTemplates] = useState(false)
  const [showEmoji, setShowEmoji] = useState(false)
  const [showTagDropdown, setShowTagDropdown] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerIndex, setViewerIndex] = useState(0)
  const [inlineViewer, setInlineViewer] = useState<{
    src: string
    mediaType: string
    filename?: string
  } | null>(null)
  const [showContextMenu, setShowContextMenu] = useState(false)
  const [contextMenuPos, setContextMenuPos] = useState({ x: 0, y: 0 })
  const [ocrBusy, setOcrBusy] = useState(false)

  // ── Shared editing core (selection, formatting, history, find, AI, shortcuts) ──
  const core = useRichTextEditor({
    body: bodyRef,
    setBody,
    textarea,
    onChange: markChanged,
    onSave: () => void save(),
  })
  const { nextTick, onInput, applyToSelection, getSelection } = core

  // The native event, not React's onSelect: that one stays silent while the
  // textarea is unfocused, but text inserted under the preview (a hidden
  // textarea) selects itself, and the cached range must follow it.
  useEffect(() => {
    const el = textarea.current // remounts when the entry locks or unlocks
    el?.addEventListener('select', core.cacheSelection)
    return () => el?.removeEventListener('select', core.cacheSelection)
  }, [isEncrypted, core.cacheSelection])

  const { askPrompt, promptOpen, cancelPrompt, promptDialog } = useEditorPrompt(nextTick)
  const date = useEntryDate(onInput, nextTick)
  const { entryDate, entryDateRef } = date

  // ── Crash-recovery draft (spec §9 ED11) ──
  const { pendingDraft, flushDraft, setDraftBaseline, rescanDraft, discardDraft, closeDraft } =
    useEntryDraft({ title, body, titleRef, bodyRef, isEncryptedRef })

  function restoreDraft() {
    if (!pendingDraft) return
    discardDraft()
    setTitle(pendingDraft.title)
    setBody(pendingDraft.body)
    markChanged()
    core.pushHistory()
    nextTick(() => textarea.current?.focus())
  }

  // ── Auto-title: fills an empty title from the body's first line on save.
  //    Off once the user typed a title (or deliberately emptied it). ──
  const [autoTitleEnabled] = useLocalStorage('lifelogr-auto-title', true)
  const titleTouched = useRef(false)
  const hasTitle = title.trim() !== ''
  const titleSuggestion = useMemo(
    () => (!hasTitle && autoTitleEnabled ? deriveTitle(body) : ''),
    [hasTitle, autoTitleEnabled, body],
  )

  /** A title the user typed (or cleared) is theirs — auto-title backs off. */
  function onTitleInput(next: string) {
    setTitle(next)
    titleTouched.current = true
    onInput()
  }

  /** Fill an empty, untouched title from the body. Safe to call on every save. */
  function autoTitleIfEmpty() {
    if (titleRef.current.trim() || titleTouched.current || !autoTitleEnabled) return
    const derived = deriveTitle(bodyRef.current)
    if (derived) setTitle(derived)
  }

  // ── Attachments ──
  const { attachments, loadAttachments, handleFileUpload, removeAttachment } = useAttachments(
    hasEntryNow,
    editingId,
    refreshAll,
  )
  const fileInput = useRef<HTMLInputElement>(null)

  // ── Voice recordings: floating recorder + embedded memo list + floating player ──
  // One shared instance (provided below) keeps all three UI pieces in sync. Capture
  // itself runs in the backend; this only drives the UI + local playback <audio>.
  const recordings = useRecordings(editingId, ensureSaved)

  /** Media and recordings attach to a persisted entry: save a new one first. */
  async function ensureSaved(): Promise<boolean> {
    if (!hasEntryNow()) await save()
    return hasEntryNow()
  }

  // ── Autosave ──
  const { triggerAutosave, cancelSave, whenIdle, saveState } = useAutoSave({
    isNew: liveIsNew,
    body: bodyRef,
    title: titleRef,
    entryDate: entryDateRef,
    tagIds: tagIdsRef,
    templateId: () => selectedTemplateId.current,
    editingEntryId: liveEntryId,
    snapshot,
    createEntry: (data) => useEntriesStore.getState().createEntry(data),
    updateEntry: (id, data) => useEntriesStore.getState().updateEntry(id, data),
    setEditingEntryId: (id) => useUiStore.setState({ editingEntryId: id }),
  })

  // ── Dirty tracking ──
  const [dirty, setDirty, dirtyRef] = useStateRef(false)
  const savedSnapshot = useRef('')

  /** Core onChange hook: mark dirty + typewriter scroll + autosave. */
  function markChanged() {
    setDirty(true)
    useUiStore.setState({ editorIsDirty: true })
    if (typewriterMode) {
      nextTick(() => {
        const el = textarea.current
        if (!el) return
        const lines = bodyRef.current.slice(0, el.selectionStart).split('\n').length
        const lineHeight = 24 // approximate px
        el.scrollTo({ top: lines * lineHeight - el.clientHeight / 2, behavior: 'smooth' })
      })
    }
    triggerAutosave()
  }

  function snapshot(saved?: SavedEntry) {
    // Record what actually persisted. Callers that just saved pass the payload
    // they sent: reading the live refs after the request would capture
    // keystrokes typed mid-flight and silently drop them.
    const content = {
      body: saved?.body ?? bodyRef.current,
      title: saved ? (saved.title ?? '') : titleRef.current,
      tagIds: saved?.tagIds ?? tagIdsRef.current,
    }
    savedSnapshot.current = JSON.stringify(content)
    setDirty(false)
    useUiStore.setState({ editorIsDirty: false })
    // Content just persisted — it is the new crash-recovery baseline.
    setDraftBaseline({ title: content.title, body: content.body })
  }

  function isDirty(): boolean {
    if (dirtyRef.current) return true
    const current = JSON.stringify({
      body: bodyRef.current,
      title: titleRef.current,
      tagIds: tagIdsRef.current,
    })
    return current !== savedSnapshot.current
  }

  // ── Tags are explicit (managed in the chip row at the bottom of the editor)
  //    and sent as tag_ids on save — a #token in the body is plain text. ──
  const [tagQuery, setTagQuery] = useState('')

  async function addTag(name: string): Promise<boolean> {
    const clean = name.trim().replace(/^#/, '')
    if (!clean) return false
    const { tags, createTag } = useTagsStore.getState()
    let id = tags.find((t) => t.name.toLowerCase() === clean.toLowerCase())?.id
    if (id === undefined) {
      try {
        id = (await createTag({ name: clean }))?.id
      } catch {
        toast().error(`Couldn't create tag "${clean}"`)
        return false
      }
    }
    if (id === undefined || tagIdsRef.current.includes(id)) return false
    setTagIds([...tagIdsRef.current, id])
    markChanged()
    setTagQuery('')
    return true
  }

  function removeTag(id: number) {
    setTagIds(tagIdsRef.current.filter((t) => t !== id))
    markChanged()
  }

  // ── AI availability + tag suggestions ──
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null)
  const [suggestedTags, setSuggestedTags] = useState<string[]>([])
  const [suggestingTags, setSuggestingTags] = useState(false)

  async function fetchSuggestedTags() {
    if (!bodyRef.current.trim()) return
    setSuggestingTags(true)
    setSuggestedTags([])
    try {
      setSuggestedTags((await suggestTags(bodyRef.current)).tags)
    } catch (e) {
      toast().error(`Tag suggestions failed: ${errorMessage(e)}`)
    } finally {
      setSuggestingTags(false)
    }
  }

  async function applySuggestedTag(name: string) {
    // Tags are explicit: attach to the entry (chip row), don't touch the body.
    await addTag(name)
    setSuggestedTags((list) => list.filter((t) => t !== name))
  }

  // ── Word count + daily goal ──
  const words = useMemo(() => countWords(body), [body])

  // Today's total = the stored word counts of every entry dated today (from the
  // already-fetched month calendar — no extra requests) with the entry currently
  // being edited substituted by its live count, so the chip tracks typing.
  const daily = useMemo(() => {
    if (!dailyWordGoal) return undefined
    const today = todayIsoKey()
    let total = entryDate === today ? words : 0
    for (const e of calendarEntries) {
      if (e.entry_date === today && e.id !== editingEntryId) total += e.word_count
    }
    return { words: total, goal: dailyWordGoal }
  }, [dailyWordGoal, calendarEntries, editingEntryId, entryDate, words])

  // Goal nudge: celebrate the moment today's count crosses the goal (once per
  // crossing — the chip stays green after).
  useWatch(daily, (now, prev) => {
    if (now && prev && prev.words < prev.goal && now.words >= now.goal)
      toast().success('Daily goal reached')
  })

  // ── Preview: resizable media + per-image OCR button ──
  // Every re-render wraps <img>/<video> in .rmedia resize spans (sizes persist
  // per src) and adds a hover "OCR" pill to each image (pill clicks are handled
  // by delegation inside the hook).
  const { renderedPreview, previewHtml } = useMarkdownPreview(body, showPreview)
  const previewEl = useRef<HTMLDivElement>(null)
  const { wrapResizableMedia, onPreviewClick, onPreviewDblClick } = useResizableMedia({
    storageKey: 'lifelogr-entry-media-sizes',
    ocrButton: true,
    // Bound decode memory on long, media-heavy entries: past this many inline
    // images the preview swaps the rest for placeholders that load on scroll.
    maxInline: MAX_INLINE_MEDIA,
    onOcr: (src) => {
      const mediaId = Number(src.match(/\/media\/(\d+)\/file/)?.[1] ?? 0)
      if (mediaId) void runEntryOcr(mediaId, src)
    },
    onMediaDblClick: (el) => {
      const src = el.getAttribute('src') || ''
      setInlineViewer({
        src,
        mediaType: el.tagName === 'VIDEO' ? 'video' : 'image',
        filename: src.split('/').pop()?.split('?')[0],
      })
    },
    // Persist a settled resize into the body (?w=&h= on the media URL), then
    // run the normal input chain so the entry's autosave picks it up.
    onResize: (src, w, h) => {
      const next = applyMediaSize(bodyRef.current, src, w, h)
      if (next === bodyRef.current) return
      setBody(next)
      onInput()
    },
  })
  useLayoutEffect(() => {
    if (showPreview) wrapResizableMedia(previewEl.current)
  }, [renderedPreview, showPreview, wrapResizableMedia])

  // ── Load entry data ──
  const loadSeq = useRef(0)

  async function loadEntry() {
    // Capture the identity this load is FOR. `loadEntry` awaits the network; a
    // fast switch (or a second trigger) must not let the stale response clobber
    // the buffers that belong to the now-active entry.
    const seq = ++loadSeq.current
    const ui = useUiStore.getState()
    const requestedId = ui.editingEntryId
    const requestedDate = ui.newEntryDate
    const stale = () =>
      seq !== loadSeq.current ||
      editingId() !== requestedId ||
      useUiStore.getState().newEntryDate !== requestedDate

    setBody('')
    setTitle('')
    titleTouched.current = false
    setTagIds([])
    mood.current = ''
    selectedTemplateId.current = null
    date.setDateInvalid(false)

    if (requestedId === -1) {
      date.loadDate(requestedDate || todayIsoKey())
      // The auto-opened "new entry" editor must not blind-side an existing
      // entry for the same date: typing then autosaved a SECOND entry for
      // today. If the loaded data knows an entry for this date, adopt it.
      if (adoptExistingEntry()) return
      await applyDefaultTemplate(stale)
      if (stale()) return
      // Apply default title if no template set one
      if (!titleRef.current && ui.defaultTitle) setTitle(ui.defaultTitle)
    } else if (requestedId) {
      const entry = await useEntriesStore.getState().fetchEntry(requestedId)
      if (stale()) return
      if (entry) {
        setIsEncrypted(entry.is_encrypted)
        setBody(entry.is_encrypted ? '' : entry.body)
        setTitle(entry.title ?? '')
        setTagIds(entry.tags.map((t) => t.id))
        mood.current = entry.mood ?? ''
        date.loadDate(entry.entry_date)
        selectedTemplateId.current = entry.template_id
      }
    }
    // Fresh undo stack per loaded entry: a plain push left the previous entry's
    // snapshots underneath, so undo could cross into another entry's text.
    core.resetHistory()
    snapshot()
    void loadAttachments()
    rescanDraft() // offer a crash draft for the entry we just loaded (ED11)
    // Explicit "new entry" (Write today, +, a calendar day): put the caret in
    // the body so typing starts immediately. Not the default-open editor at
    // startup.
    if (requestedId === -1 && !useUiStore.getState().autoOpenedEditor) {
      setShowPreview(false) // a hidden textarea can't take focus
      nextTick(() => textarea.current?.focus())
    }
  }

  /** Re-point the default-open editor at an existing entry for its date. Never
   *  while the buffer is dirty (the user already started writing a deliberate
   *  second entry), nor after an explicit "New entry" click. */
  function adoptExistingEntry(): boolean {
    const ui = useUiStore.getState()
    if (!liveIsNew.current || dirtyRef.current || !ui.autoOpenedEditor) return false
    const existing = useEntriesStore
      .getState()
      .calendarEntries.find((e) => e.entry_date === entryDateRef.current)
    if (existing) ui.startEditing(existing.id)
    return existing !== undefined
  }

  /** New entries start blank unless the user chose a default template. */
  async function applyDefaultTemplate(stale: () => boolean) {
    await useTemplatesStore.getState().fetchAll()
    if (stale()) return
    const { templates } = useTemplatesStore.getState()
    const defaultId = () => readStorage<number | null>(DEFAULT_TEMPLATE_KEY, null)
    // Older builds silently auto-picked the first built-in one (which also
    // made Settings' "None" impossible to keep); clear that once.
    // Only decide once the list really loaded (built-ins always exist;
    // fetchAll swallows errors) so a failed fetch leaves it retryable.
    const firstBuiltin = templates.find((t) => t.is_builtin)
    if (firstBuiltin && !readStorage(AUTOPICK_CLEARED_KEY, false)) {
      if (defaultId() === firstBuiltin.id) writeStorage(DEFAULT_TEMPLATE_KEY, null)
      writeStorage(AUTOPICK_CLEARED_KEY, true)
    }
    const chosen = defaultId()
    const template = chosen ? templates.find((t) => t.id === chosen) : undefined
    if (!template) return
    setBody(template.body)
    if (!titleRef.current) setTitle(template.name)
    selectedTemplateId.current = template.id
  }

  // ── Lifecycle ──
  /** Window-level click: dismiss the context menu / AI result and decrypt an
   *  ENC chip clicked in the preview. */
  const onWindowClick = useStableCallback((e: MouseEvent) => {
    setShowDatePop(false) // clicks inside the popover stop propagation
    // Don't dismiss while AI is running
    if (core.aiLoading) return
    // If AI result panel is showing, clear it (dismisses without action)
    if (core.aiResult) core.clearAiResult()
    setShowContextMenu(false)
    const target = e.target as HTMLElement
    if (target.classList.contains('enc-block')) {
      const enc = target.getAttribute('data-enc')
      if (enc) void decryptEncBlock(enc, target)
    }
  })

  // Warn before closing the tab/window while the editor holds unsaved edits.
  // Autosave and crash drafts soften the loss, but a confirm-free close can
  // still drop keystrokes that never made it to a save — same guard as the
  // notes editor.
  const beforeUnloadGuard = useStableCallback((e: BeforeUnloadEvent) => {
    if (isDirty()) {
      e.preventDefault()
      e.returnValue = ''
    }
  })

  const onGlobalKeydown = useStableCallback((e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    // A scoped overlay (useHotkey 'modal', e.g. the date picker) already
    // handled this Escape — it must not also close the editor.
    if (e.defaultPrevented) return
    // Close active overlays in priority order
    if (showDatePop) setShowDatePop(false)
    else if (promptOpen) cancelPrompt()
    else if (showDeleteConfirm) setShowDeleteConfirm(false)
    else if (pendingDraft) discardDraft()
    else if (showTemplates) setShowTemplates(false)
    else if ((showContextMenu || core.aiResult) && !core.aiLoading) core.clearAiResult()
    else if (useUiStore.getState().activeDrawer) useUiStore.getState().closeDrawer()
    else if (showEmoji) setShowEmoji(false)
    else if (inlineViewer) setInlineViewer(null)
    else if (viewerOpen) setViewerOpen(false)
    else if (showTagDropdown) setShowTagDropdown(false)
    else if (core.showFindRef.current) core.setShowFind(false)
    else if (fullscreen) setFullscreen(false)
    else close() // Close editor panel entirely
  })

  useMounted(() => {
    void loadEntry()
    if (!useTagsStore.getState().tags.length) void useTagsStore.getState().fetchTree()
    aiStatus()
      .then((s) => setAiAvailable(s.ollama_available && s.model_loaded))
      .catch(() => setAiAvailable(false))
    window.addEventListener('click', onWindowClick)
    window.addEventListener('beforeunload', beforeUnloadGuard)
    document.addEventListener('keydown', onGlobalKeydown)
    return () => {
      window.removeEventListener('click', onWindowClick)
      window.removeEventListener('beforeunload', beforeUnloadGuard)
      document.removeEventListener('keydown', onGlobalKeydown)
    }
  })
  useUnmounted(() => {
    // The buffers die with the component — a stale shared dirty flag would make
    // the router guard prompt for edits that no longer exist anywhere.
    useUiStore.setState({ editorIsDirty: false })
    // An armed autosave must not fire against a dead editor: the timer survives
    // unmount and its fire-time reads would PATCH a stale target id.
    cancelSave()
  })

  // The nonce: a repeated identical request (a new draft, then Discard) must
  // reload too, though id and date are unchanged.
  const bufferEntryId = useRef(editingEntryId)
  useWatch(`${editingEntryId}|${newEntryDate}|${editRequestNonce}`, () => {
    const outgoing = bufferEntryId.current
    bufferEntryId.current = editingEntryId
    // Mirror the outgoing entry before the buffers swap (same as the notes
    // editor's page switch) — the debounced write may not have fired yet.
    if (outgoing !== editingEntryId) flushDraft(String(outgoing ?? -1))
    // Drop any pending autosave: it reads the buffers and the target id at
    // fire time, so letting it fire mid-switch would PATCH the incoming entry
    // with the outgoing entry's (or a cleared) payload. The outgoing entry's
    // unsaved keystrokes live on in its crash draft instead.
    cancelSave()
    void loadEntry()
    void loadAttachments()
  })
  // The month data may land AFTER loadEntry's adoption check ran (calendar
  // fetch races the editor mount on cold start).
  useWatch(calendarEntries, () => void adoptExistingEntry())

  async function onEncryptionChange(encrypted: boolean) {
    setIsEncrypted(encrypted)
    await loadEntry()
  }

  // ── Save ──
  /** Persist the entry. Resolves `true` only when it actually saved — callers
   *  that act on the result (AppShell's pending switch) must check it.
   *  Spec §9 ED8: Save persists WITHOUT closing — closing is the X control. */
  async function save(): Promise<boolean> {
    // Cancel any pending debounced autosave and let an already-in-flight one
    // finish, so this manual save never races it (two concurrent updateEntry
    // calls with different snapshots lose data — the stale one lands last).
    cancelSave()
    await whenIdle()
    if (date.dateInvalidRef.current) {
      toast().error('Fix the entry date — it must be a valid dd-mm-yyyy date.')
      return false
    }
    const isEmpty = () => !bodyRef.current.trim() && !titleRef.current.trim()
    try {
      if (liveIsNew.current) {
        if (isEmpty()) return false
        autoTitleIfEmpty()
        if (!titleRef.current.trim()) {
          const t = await askPrompt({
            title: 'Title this entry',
            message: 'Give the entry a title before saving.',
            placeholder: 'Title',
          })
          if (t === null) return false
          setTitle(t)
        }
        const sent = {
          body: bodyRef.current,
          title: titleRef.current || null,
          tagIds: tagIdsRef.current,
        }
        const payload: EntryCreate = {
          entry_date: entryDateRef.current,
          title: sent.title,
          body: sent.body,
          tag_ids: sent.tagIds.length ? sent.tagIds : undefined,
          template_id: selectedTemplateId.current,
          mood: mood.current || null,
        }
        const entry = await entriesApi.create(payload)
        // A create without tags sends none: whatever was picked meanwhile counts
        // as saved until the entry reloads below.
        snapshot({ ...sent, tagIds: payload.tag_ids ?? tagIdsRef.current })
        // The just-saved content is persisted — drop the pre-create draft so the
        // next blank editor doesn't offer already-saved text as "recovery".
        discardDraft()
        refreshAll()
        useEntriesStore.setState({ currentEntry: entry })
        // Keep editing the entry we just created (ED8) — same transition the
        // autosave uses, so the load watcher re-syncs the buffers from the API.
        useUiStore.setState({ detailPanelOpen: true, editingEntryId: entry.id })
        return true
      }
      autoTitleIfEmpty()
      // Allow empty body if a title is present (title-only / recording-only entries).
      if (isEmpty()) {
        toast().info('Add a title or some text before saving')
        return false
      }
      const sent = {
        body: bodyRef.current,
        title: titleRef.current || null,
        tagIds: tagIdsRef.current,
      }
      const payload = {
        entry_date: entryDateRef.current,
        title: sent.title,
        body: sent.body,
        tag_ids: sent.tagIds,
        mood: mood.current || null,
      }
      await useEntriesStore.getState().updateEntry(editingId()!, payload)
      snapshot(sent)
      refreshAll()
      return true
    } catch (e: unknown) {
      console.error('[EntryEditor] save failed:', e)
      toast().error(`Save failed: ${errorMessage(e)}`)
      return false
    }
  }

  function close() {
    // A deliberate close is a clean exit — discard the crash draft (ED11).
    closeDraft()
    refreshAll()
    useUiStore.getState().startEditing(null)
  }

  async function confirmDelete() {
    setShowDeleteConfirm(false)
    try {
      await useEntriesStore.getState().deleteEntry(editingId()!)
    } catch (e) {
      // A 404 just means it was already gone; anything else is a real failure
      // and closing here would silently drop the user's entry from view while
      // it still exists server-side.
      if (e instanceof ApiError && e.status !== 404) {
        toast().error(`Delete failed: ${errorMessage(e)}`)
        return
      }
    }
    refreshAll()
    useUiStore.getState().startEditing(null)
  }

  function onTemplateSelect(t: { id: number; name: string; body: string }) {
    selectedTemplateId.current = t.id
    if (!titleRef.current.trim()) setTitle(t.name)
    if (liveIsNew.current || !bodyRef.current.trim()) setBody(t.body)
    else setBody(`${bodyRef.current}\n\n${t.body}`)
    onInput()
  }

  // ── Context menu ──
  function onContextMenu(e: ReactMouseEvent) {
    e.preventDefault()
    // Cache selection immediately before blur fires — right-click can change selection
    core.cacheSelection()
    setContextMenuPos({ x: e.clientX, y: e.clientY - 12 })
    setShowContextMenu(true)
  }

  async function copyToClipboard() {
    const text = getSelection()
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      toast().error('Clipboard unavailable — copy was blocked by the browser.')
    }
  }

  async function cutToClipboard() {
    const text = getSelection()
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      applyToSelection('')
    } catch {
      // Keep the selection: cutting without a successful write would lose it.
      toast().error('Clipboard unavailable — cut was blocked by the browser.')
    }
  }

  // ── Selection encryption ──
  async function decryptEncBlock(enc: string, target: HTMLElement) {
    const passphrase = await askPrompt({
      title: 'Decrypt selection',
      message: 'Enter the passphrase to decrypt this block.',
      placeholder: 'Passphrase',
      password: true,
    })
    if (!passphrase) return
    try {
      const res = await decryptText(enc, passphrase)
      target.textContent = res.decrypted
      target.classList.remove('bg-accent/10', 'text-accent')
      target.classList.add('bg-surface-hover', 'text-text-primary')
    } catch {
      toast().error('Decryption failed — wrong passphrase?')
    }
  }

  async function encryptDecryptSelection() {
    const text = getSelection()
    if (!text) {
      toast().info('Select some text first.')
      return
    }

    // Check if the selected text is an encrypted block
    const encMatch = text.match(/^<!--ENC\{(.+)\}-->$/s)
    if (encMatch) {
      const passphrase = await askPrompt({
        title: 'Decrypt selection',
        message: 'Enter the passphrase to decrypt the selected block.',
        placeholder: 'Passphrase',
        password: true,
      })
      if (!passphrase) return
      try {
        const res = await decryptText(encMatch[1], passphrase)
        applyToSelection(res.decrypted)
      } catch (e: unknown) {
        toast().error(`Decryption failed: ${errorMessage(e)}`)
      }
    } else {
      const passphrase = await askPrompt({
        title: 'Encrypt selection',
        message: 'Choose a passphrase to encrypt the selected text.',
        placeholder: 'Passphrase',
        password: true,
      })
      if (!passphrase) return
      try {
        const res = await encryptText(text, passphrase)
        applyToSelection(`<!--ENC{${res.encrypted}}-->`)
      } catch (e: unknown) {
        toast().error(`Encryption failed: ${errorMessage(e)}`)
      }
    }
  }

  // ── Inline media embed (image / video / audio) + OCR ──
  // Journal media uploads embed inline in the body (images as markdown, video/
  // audio as HTML tags — the preview allowlist renders both), instead of becoming
  // side-panel attachments. Encrypted entries fall back to attachments.
  const { embedFile } = useInlineMediaEmbed<MediaResponse>({
    // Caret after the embed, so the next file lands beside it, not on top of it.
    applyText: (markdown) => {
      applyToSelection(markdown)
      core.collapseSelection()
    },
    upload: (file) => mediaApi.upload(editingId()!, file),
    fileUrl: mediaFileUrl,
    runOcr: runEntryOcr,
    // The journal flips to preview on any embed (image, audio, video, link).
    showPreview: () => setShowPreview(true),
  })

  /** OCR a media file and insert the text directly below its embedded markdown
   *  (plain-text blockquote — journal OCR standard). Shared by auto-OCR on
   *  upload and the per-image hover button. */
  async function runEntryOcr(mediaId: number, url?: string) {
    setOcrBusy(true)
    try {
      const { text } = await mediaApi.extractText(
        mediaId,
        readStorage('lifelogr-ocr-language', 'eng'),
      )
      if (text.trim()) {
        const target =
          url ??
          bodyRef.current.match(new RegExp(`\\]\\(([^)]*${mediaId}/file[^)]*)\\)`))?.[1]
        if (target) {
          setBody(insertOcrBelowImage(bodyRef.current, target, text))
        } else {
          // No token to anchor under (e.g. side-panel attachment) — insert at
          // the cursor as before.
          applyToSelection(`\n\n> ${text.trim().replace(/\n/g, '\n> ')}\n`)
        }
        onInput()
        setShowPreview(true)
      }
    } catch (e: unknown) {
      toast().error(`OCR failed: ${errorMessage(e)}`)
    } finally {
      setOcrBusy(false)
    }
  }

  async function onFilesSelected(files: File[]) {
    if (!files.length || !(await ensureSaved())) return
    // Encrypted entries hide the body, so inline embed isn't possible — fall back
    // to the side-panel attachment flow for everything.
    if (isEncryptedRef.current) {
      await handleFileUpload(files)
      return
    }
    for (const file of files) {
      if (/^(image|video|audio)\//.test(file.type)) await embedFile(file)
      else await handleFileUpload([file])
    }
  }

  /** Attach picker: images are shrunk to a small WebP first
   *  (utils/compressImage); other files pass through unchanged. */
  async function onFilesPicked(files: FileList | null) {
    if (files?.length) await onFilesSelected(await compressPhotos(Array.from(files)))
  }

  const { isDragging, handlers: dragHandlers } = useDragDrop()
  function onDropFiles(e: DragEvent) {
    void onFilesSelected(dragHandlers.onDrop(e) ?? [])
  }

  // Take photo: same path as a picked image (saves a new entry first; an
  // encrypted entry gets it as an attachment instead of an inline embed).
  const camera = useCameraCapture((file) => onFilesSelected([file]))

  const { onPaste } = usePasteMedia({
    uploadMedia: async (file) => {
      if (!(await ensureSaved())) return
      if (isEncryptedRef.current) return false // keep default paste
      await embedFile(file)
    },
    applyText: applyToSelection,
  })

  async function openAttachDialog() {
    if (useUiStore.getState().activeDrawer === 'attachments') {
      useUiStore.getState().closeDrawer()
      return
    }
    if (!(await ensureSaved())) return
    await loadAttachments()
    useUiStore.setState({ activeDrawer: 'attachments' })
    nextTick(() => fileInput.current?.click())
  }

  // ── Host contract (AppShell) ──
  /** Append text (e.g. OCR output requested from a drawer/panel) through the
   *  editor's own input chain — marks dirty, triggers autosave and refreshes the
   *  preview. Returns false when there was nothing to append. */
  function appendTextWithOcr(text: string): boolean {
    const trimmed = text.trim()
    if (!trimmed) return false
    setBody(bodyRef.current ? `${bodyRef.current}\n\n${trimmed}` : trimmed)
    onInput()
    return true
  }

  useImperativeHandle(ref, () => ({
    save,
    appendTextWithOcr,
    removeAttachment,
    loadAttachments,
    triggerFileInput: () => fileInput.current?.click(),
    openViewer: (index) => {
      setViewerIndex(index)
      setViewerOpen(true)
    },
    getSelection,
    applyToSelection,
  }))

  const reportLive = useStableCallback(() =>
    onLiveChange?.({ attachments, entryDate, entryId: editingEntryId }),
  )
  useEffect(reportLive, [reportLive, attachments, entryDate, editingEntryId])

  // ── Render ──
  /** Offer a template on a fresh, untouched entry (they no longer auto-apply). */
  const showTemplateChip = isNew && !body.trim() && !isEncrypted
  const micLabel = recordings.recording ? 'Stop recording' : 'Record voice memo'
  const micDisabled = !hasEntry || recordings.uploading
  const micIcon = (idleSize: number, busySize: number) =>
    recordings.recording ? (
      <Square size={busySize} />
    ) : recordings.uploading ? (
      <Loader size={busySize} className="animate-spin" />
    ) : (
      <Mic size={idleSize} />
    )

  return (
    <RecordingsContext value={recordings}>
      <div
        className={cx(
          'entry-editor flex flex-col h-full relative',
          fullscreen && 'fixed inset-0 z-[100] bg-editor',
          focusMode && 'bg-editor',
        )}
        onDragEnter={dragHandlers.onDragenter}
        onDragOver={dragHandlers.onDragover}
        onDragLeave={dragHandlers.onDragleave}
        onDrop={onDropFiles}
      >
        {/* Drag overlay */}
        <Transition name="drag" show={isDragging}>
          <div className="absolute inset-0 z-[150] bg-accent/5 border-2 border-dashed border-accent/40 rounded-lg flex items-center justify-center pointer-events-none">
            <div className="text-sm font-medium text-accent/80 flex flex-col items-center gap-1">
              <Paperclip size={24} />
              Drop image / video / audio to embed
            </div>
          </div>
        </Transition>

        {!focusMode && (
          <EntryEditorHeader
            date={date}
            showDatePop={showDatePop}
            onUpdateShowDatePop={setShowDatePop}
            isNew={isNew}
            fullscreen={fullscreen}
            onToggleFullscreen={() => setFullscreen((on) => !on)}
            title={title}
            onTitleInput={onTitleInput}
            onTitleEnter={() => textarea.current?.focus()}
            titleSuggestion={titleSuggestion}
            onApplyTitleSuggestion={() => onTitleInput(titleSuggestion)}
            showTemplateChip={showTemplateChip}
            onUseTemplate={() => setShowTemplates(true)}
            onDelete={() => setShowDeleteConfirm(true)}
            onClose={close}
          />
        )}

        {/* Formatting toolbar (collapsible, closed by default) */}
        {!showPreview && !focusMode && (
          <div className="border-b border-border">
            <button
              className="flex items-center gap-1 w-full px-2 py-0.5 text-[10px] text-text-muted hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-colors"
              onClick={() => setShowToolbar((on) => !on)}
            >
              {showToolbar ? (
                <ChevronUp size={10} className="transition-transform" />
              ) : (
                <ChevronDown size={10} className="transition-transform" />
              )}
              Formatting
            </button>
            <Transition name="toolbar-slide" show={showToolbar}>
              <div>
                <EditorToolbar
                  mode="journal"
                  activeFormats={core.activeFormats}
                  undoCount={core.undoStack.length}
                  redoCount={core.redoStack.length}
                  showEmoji={showEmoji}
                  showFind={core.showFind}
                  focusMode={focusMode}
                  typewriterMode={typewriterMode}
                  onAction={(name) => core.actions[name]?.()}
                  onToggleEmoji={() => setShowEmoji((on) => !on)}
                  onToggleFind={() => core.setShowFind((on) => !on)}
                  onToggleFocus={() => setFocusMode((on) => !on)}
                  onToggleTypewriter={() => setTypewriterMode((on) => !on)}
                />
              </div>
            </Transition>
          </div>
        )}

        {core.showFind && <EntryFindBar core={core} />}

        {/* Body + Panels */}
        <div className="flex-1 flex min-h-0 relative overflow-hidden">
          {/* Main Editor Area */}
          <div className="flex-1 flex flex-col min-h-0">
            {/* Textarea / Preview */}
            <div className="flex-1 overflow-y-auto relative min-h-0">
              {isEncrypted ? (
                // Encrypted lock screen
                <div className="flex flex-col items-center justify-center h-full gap-3 text-text-muted">
                  <Lock size={32} className="text-accent opacity-60" />
                  <div className="text-sm font-medium text-text-secondary">
                    This entry is encrypted
                  </div>
                  <div className="text-xs">Click the unlock button to decrypt</div>
                </div>
              ) : (
                <>
                  <textarea
                    ref={textarea}
                    value={body}
                    className="w-full h-full resize-none bg-transparent p-4 text-text-primary outline-none leading-relaxed placeholder:text-text-muted/60"
                    style={{ ...EDITOR_FONT, display: showPreview ? 'none' : undefined }}
                    placeholder="Write your thoughts..."
                    onChange={(e) => {
                      setBody(e.target.value)
                      onInput()
                    }}
                    onKeyDown={core.onTextareaKeydown}
                    onKeyDownCapture={core.onShortcutKeydown}
                    onPaste={(e) => void onPaste(e)}
                    onContextMenu={onContextMenu}
                    onKeyUp={core.cacheSelection}
                    onMouseUp={core.cacheSelection}
                    onFocus={core.clearSelCache}
                    onBlur={core.startSelCache}
                  />
                  {/* Output of the sanitised pipeline (utils/markdown.ts) */}
                  <div
                    ref={previewEl}
                    className="p-4 md-body max-w-none text-text-primary overflow-y-auto h-full"
                    style={{ ...EDITOR_FONT, display: showPreview ? undefined : 'none' }}
                    dangerouslySetInnerHTML={previewHtml}
                    onClick={onPreviewClick}
                    onDoubleClick={onPreviewDblClick}
                  />
                </>
              )}
            </div>
          </div>
        </div>

        {/* Voice memos embedded at the bottom of the entry */}
        {!focusMode && <EntryRecordings />}

        {/* Media attachment thumbnails, pinned at the bottom of the entry */}
        {!focusMode && hasEntry && !isEncrypted && attachments.length > 0 && (
          <div className="px-3 pt-2 border-t border-border">
            <MediaGrid
              entryId={editingEntryId ?? 0}
              mediaCount={attachments.length}
              onDeleted={() => void loadAttachments()}
            />
          </div>
        )}

        {!focusMode && !isEncrypted && (
          <EntryTagRow
            tagIds={tagIds}
            query={tagQuery}
            onUpdateQuery={setTagQuery}
            onAdd={addTag}
            onRemove={removeTag}
          />
        )}

        {/* Status bar + Bottom controls */}
        {!focusMode && (
          <div className="border-t border-border">
            {/* Stats bar */}
            <EditorStatusBar
              words={words}
              saveState={saveState}
              hasContent={!!body.trim()}
              isDraft={!hasEntry && !dirty}
              daily={daily}
            />

            {/* Controls bar: Edit/Preview + tools (entries autosave; Ctrl+S saves now) */}
            <div className="flex items-center gap-1.5 px-3 py-1.5 relative">
              <button
                className={modeToggle(!showPreview)}
                aria-label="Edit mode"
                title="Edit mode"
                onClick={() => setShowPreview(false)}
              >
                <Edit3 size={13} />
              </button>
              <button
                className={modeToggle(showPreview)}
                aria-label="Preview mode"
                title="Preview mode"
                onClick={() => setShowPreview(true)}
              >
                <Eye size={13} />
              </button>
              <button
                className={cx(modeToggle(tagIds.length > 0), 'relative')}
                title="Tags"
                aria-label="Tags"
                onClick={() => setShowTagDropdown((on) => !on)}
              >
                <Tag size={13} />
                {tagIds.length > 0 && <span className="text-[9px]">{tagIds.length}</span>}
              </button>

              {/* Tag dropdown */}
              {showTagDropdown && !isEncrypted && (
                <div className="absolute bottom-full left-0 right-0 mb-1 mx-3 bg-surface border border-border rounded-lg shadow-xl p-2 z-50">
                  <p className="text-[10px] text-text-muted px-1 pb-1">
                    Tags are managed below the editor — use the chip row to add or remove them.
                  </p>
                  {/* AI Tag Suggestions */}
                  {aiAvailable && (
                    <div className="mt-2 pt-2 border-t border-border space-y-1.5">
                      <button
                        onClick={() => void fetchSuggestedTags()}
                        disabled={suggestingTags || !body.trim()}
                        className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] bg-accent/10 text-accent hover:bg-accent/20 disabled:opacity-50 cursor-pointer"
                      >
                        {suggestingTags ? (
                          <Loader size={10} className="animate-spin" />
                        ) : (
                          <Sparkles size={10} />
                        )}
                        {suggestingTags ? 'Suggesting...' : 'Suggest tags'}
                      </button>
                      {suggestedTags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {suggestedTags.map((tag) => (
                            <button
                              key={tag}
                              onClick={() => void applySuggestedTag(tag)}
                              className="px-2 py-0.5 rounded-full text-[10px] bg-accent/15 text-accent hover:bg-accent/30 cursor-pointer transition-colors"
                            >
                              + {tag}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <button
                className="p-1 rounded text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-colors"
                title="Use template"
                aria-label="Use template"
                onClick={() => setShowTemplates(true)}
              >
                <LayoutTemplate size={13} />
              </button>

              <span className="w-px h-4 bg-border mx-0.5" />
              <button
                className={barToggle(activeDrawer === 'ai')}
                title="AI Smart Actions"
                aria-label="AI Smart Actions"
                onClick={() => useUiStore.getState().toggleDrawer('ai')}
              >
                <Sparkles size={13} />
              </button>
              <button
                className={barToggle(activeDrawer === 'attachments')}
                title="Attach files"
                aria-label="Attach files"
                onClick={() => void openAttachDialog()}
              >
                <div className="flex items-center gap-0.5">
                  <Paperclip size={13} />
                  {attachments.length > 0 && (
                    <span className="text-[9px] leading-none">{attachments.length}</span>
                  )}
                </div>
              </button>
              <button
                className={barToggle(false)}
                title="Take photo"
                aria-label="Take photo"
                onClick={() => camera.takePhoto()}
              >
                <Camera size={13} />
              </button>
              <input
                ref={fileInput}
                type="file"
                multiple
                accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.txt,.md,.csv,.xlsx,.json"
                className="hidden"
                onChange={(e) => void onFilesPicked(e.target.files)}
              />
              {hasEntry && (
                <EncryptionBadge
                  isEncrypted={isEncrypted}
                  entityLabel="entry"
                  scopeNote="Encrypts the entry's text and mood only — attached media stays as-is on disk."
                  checkStatus={() => encryptionStatus(editingId()!)}
                  encrypt={(p) => encryptEntry(editingId()!, p)}
                  decrypt={(p) => decryptEntry(editingId()!, p)}
                  onChange={(encrypted) => void onEncryptionChange(encrypted)}
                />
              )}
              <button
                className={cx(
                  'p-1 rounded cursor-pointer transition-colors disabled:opacity-50',
                  recordings.recording
                    ? 'bg-danger/20 text-danger'
                    : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover',
                )}
                disabled={micDisabled}
                title={micLabel}
                aria-label={micLabel}
                onClick={() => void recordings.toggleRecord()}
              >
                {micIcon(13, 13)}
              </button>

              <div className="flex-1" />
            </div>
          </div>
        )}

        <Suspense fallback={null}>
          {viewerOpen && (
            <MediaViewer
              items={attachments}
              index={viewerIndex}
              onUpdateIndex={setViewerIndex}
              onClose={() => setViewerOpen(false)}
            />
          )}
        </Suspense>

        {/* Single inline media opened by double-click from the preview */}
        <Suspense fallback={null}>
          {inlineViewer && (
            <MediaViewer items={[]} single={inlineViewer} onClose={() => setInlineViewer(null)} />
          )}
        </Suspense>

        {/* OCR running toast */}
        {ocrBusy && (
          <div className="ocr-toast">
            <Loader size={13} className="animate-spin" /> Running OCR…
          </div>
        )}

        <Suspense fallback={null}>
          {showEmoji && (
            <EmojiPicker
              className="absolute top-20 right-4 z-50"
              onSelect={(emoji) => {
                core.insertAtCursor(emoji)
                setShowEmoji(false)
              }}
              onClose={() => setShowEmoji(false)}
            />
          )}
        </Suspense>

        <Suspense fallback={null}>
          {showTemplates && (
            <TemplatePicker onSelect={onTemplateSelect} onClose={() => setShowTemplates(false)} />
          )}
        </Suspense>

        {/* Crash-recovery prompt (spec §9 ED11): a stored draft differs from the
            persisted entry — offer restore (only unclean exits get here). */}
        {pendingDraft && (
          <ConfirmDialog
            title="Recover unsaved changes?"
            message={`Unsaved changes from ${new Date(pendingDraft.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — restore them?`}
            confirmLabel="Restore"
            cancelLabel="Discard"
            tone="primary"
            onConfirm={restoreDraft}
            onCancel={discardDraft}
          />
        )}

        {/* Delete confirmation (spec §9 ED9 — no native confirm) */}
        {showDeleteConfirm && (
          <ConfirmDialog
            title="Delete this entry?"
            message="The entry and its media will be removed."
            onConfirm={() => void confirmDelete()}
            onCancel={() => setShowDeleteConfirm(false)}
          />
        )}

        {/* Title / passphrase prompt (spec §9 ED9 — no native window.prompt) */}
        {promptDialog}

        {/* Context Menu / AI Result Panel */}
        <EditorContextMenu
          visible={showContextMenu}
          position={contextMenuPos}
          aiLoading={core.aiLoading}
          aiResult={core.aiResult}
          aiResultMode={core.aiResultMode}
          aiTruncation={core.aiTruncation}
          aiParamValue={core.aiParamValue}
          selectedText={getSelection()}
          onClose={() => setShowContextMenu(false)}
          onCopy={() => void copyToClipboard()}
          onCut={() => void cutToClipboard()}
          onBold={() => core.actions.bold()}
          onItalic={() => core.actions.italic()}
          onTable={() => core.actions.table()}
          onHr={() => core.actions.hr()}
          onEncrypt={() => void encryptDecryptSelection()}
          onOpenAiDrawer={() => useUiStore.getState().toggleDrawer('ai')}
          onRunAiTool={(mode) => void core.runAiTool(mode)}
          onAiResultReplace={() => core.aiResultReplace()}
          onAiResultInsert={() => core.aiResultInsert()}
          onAiResultRetry={() => void core.aiResultRetry()}
          onAiResultCopy={() => void core.aiResultCopy()}
          onApplyToolParam={(value) => void core.applyToolParam(value)}
          onCloseResult={() => core.clearAiResult()}
        />

        {/* Focus mode hides the controls bar; keep the recorder reachable. */}
        {focusMode && (
          <button
            className={cx(
              'fixed bottom-4 right-4 z-40 flex h-10 w-10 items-center justify-center rounded-full shadow-lg cursor-pointer transition-all hover:scale-105 disabled:opacity-50',
              recordings.recording
                ? 'bg-danger text-white'
                : 'bg-accent text-white hover:bg-accent-hover',
            )}
            disabled={micDisabled}
            title={micLabel}
            aria-label={micLabel}
            onClick={() => void recordings.toggleRecord()}
          >
            {micIcon(18, 16)}
          </button>
        )}

        <Suspense fallback={null}>
          {camera.cameraOpen && (
            <CameraCapture
              onCaptured={(file) => void camera.onCaptured(file)}
              onFallback={camera.onFallback}
              onClose={() => camera.setCameraOpen(false)}
            />
          )}
        </Suspense>

        {/* Floating voice recorder + playback player */}
        {!focusMode && <FloatingRecorder />}
        {!focusMode && <FloatingPlayback />}
      </div>
    </RecordingsContext>
  )
}
