/**
 * EditorToolbar — the shared formatting toolbar for the journal and notes
 * editors. Presentational: props in, `onAction(name)` out (the shell maps names
 * to `core.actions[name]`). The `mode` prop controls which tool groups are
 * visible so each editor shows only its relevant tools.
 *
 * Spec §9: one heading set (H1–H4 + paragraph) in both editors; no alignment
 * group; table/hr live in the context menu; the shared emoji picker is the only
 * emoji entry point; font family and size are single dropdowns.
 */
import { useLayoutEffect, useRef } from 'react'
import {
  Bold,
  Italic,
  Strikethrough,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Pilcrow,
  List,
  ListOrdered,
  Quote,
  Code,
  Link,
  Image as ImageIcon,
  ImagePlus,
  Camera,
  Video,
  Music,
  Undo2,
  Redo2,
  Search,
  Type,
  Highlighter,
  Smile,
  CheckSquare,
  Focus,
  Layout,
  Globe,
  type LucideIcon,
} from 'lucide-react'
import { useUiStore } from '../../stores/ui'
import { cx } from '../../utils/cx'

export interface EditorToolbarProps {
  mode: 'journal' | 'notes'
  activeFormats: Set<string>
  undoCount: number
  redoCount: number
  showEmoji: boolean
  showFind: boolean
  /** journal-only toggles */
  focusMode?: boolean
  typewriterMode?: boolean
  /** notes-only: the web-clip button. */
  canClipWeb?: boolean
  onAction?: (name: string) => void
  onToggleEmoji?: () => void
  onToggleFind?: () => void
  onToggleFocus?: () => void
  onToggleTypewriter?: () => void
}

// Shared font/size lists. Both editors set the display font/size of the whole
// editor via the ui store — nothing is written into the note/entry body.
const FONT_FAMILIES: { label: string; value: string }[] = [
  { label: 'System', value: 'system-ui' },
  { label: 'Sans', value: "'Segoe UI', sans-serif" },
  { label: 'Serif', value: 'Lora, serif' },
  { label: 'Mono', value: "'JetBrains Mono', monospace" },
  { label: 'Merriweather', value: "'Merriweather', serif" },
  { label: 'Inter', value: "'Inter', sans-serif" },
  { label: 'Roboto', value: "'Roboto', sans-serif" },
]
const FONT_SIZES = [12, 13, 14, 15, 16, 18, 20, 22, 24]

const PLAIN =
  'p-1 rounded text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-colors'
const ACTIVE = 'bg-accent/20 text-accent'
/** Lit while the caret sits in that format. */
const formatClass = (on: boolean) =>
  cx(
    'p-1 rounded hover:bg-surface-hover cursor-pointer transition-colors',
    on ? ACTIVE : 'text-text-secondary hover:text-text-primary',
  )
/** Lit while the panel or mode it toggles is on. */
const toggleClass = (on: boolean) =>
  cx(
    'p-1 rounded cursor-pointer transition-colors',
    on ? ACTIVE : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover',
  )

interface ToolProps {
  /** Tooltip and accessible name. */
  label: string
  icon: LucideIcon
  className: string
  disabled?: boolean
  onClick: () => void
}
function Tool({ label, icon: Icon, className, disabled, onClick }: ToolProps) {
  return (
    <button className={className} disabled={disabled} title={label} aria-label={label} onClick={onClick}>
      <Icon size={13} />
    </button>
  )
}

export default function EditorToolbar({
  mode,
  activeFormats,
  undoCount,
  redoCount,
  showEmoji,
  showFind,
  focusMode = false,
  typewriterMode = false,
  canClipWeb = true,
  onAction,
  onToggleEmoji,
  onToggleFind,
  onToggleFocus,
  onToggleTypewriter,
}: EditorToolbarProps) {
  const fontFamily = useUiStore((s) => s.fontFamily)
  const fontSize = useUiStore((s) => s.fontSize)

  // The Settings slider allows sizes that are not in the list. The dropdown is
  // blank then; React alone would show the first option as if it were chosen.
  const fontSelect = useRef<HTMLSelectElement>(null)
  const sizeSelect = useRef<HTMLSelectElement>(null)
  useLayoutEffect(() => {
    if (fontSelect.current && !FONT_FAMILIES.some((f) => f.value === fontFamily))
      fontSelect.current.selectedIndex = -1
    if (sizeSelect.current && !FONT_SIZES.includes(fontSize)) sizeSelect.current.selectedIndex = -1
  })

  return (
    <div className="bg-editor/50">
      {/* Row 1: Font + inline formatting + undo/redo */}
      <div
        role="toolbar"
        aria-label="Text formatting"
        className="flex items-center gap-0.5 px-1.5 py-0.5 flex-wrap"
      >
        {/* Display font (whole editor) via the ui store */}
        <select
          ref={fontSelect}
          className="bg-surface border border-border rounded px-1 py-0.5 text-[11px] text-text-primary outline-none cursor-pointer hover:border-accent transition-colors"
          value={fontFamily}
          aria-label="Font family"
          onChange={(e) => useUiStore.getState().setFontFamily(e.target.value)}
        >
          {FONT_FAMILIES.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        <select
          ref={sizeSelect}
          className="bg-surface border border-border rounded px-1 py-0.5 text-[11px] text-text-primary outline-none cursor-pointer hover:border-accent transition-colors"
          value={fontSize}
          aria-label="Font size"
          onChange={(e) => useUiStore.getState().setFontSize(Number(e.target.value))}
        >
          {FONT_SIZES.map((s) => (
            <option key={s} value={s}>
              {`${s}px`}
            </option>
          ))}
        </select>
        <span className="w-px h-4 bg-border mx-0.5" />
        <Tool label="Undo (Ctrl+Z)" icon={Undo2} className={`${PLAIN} disabled:opacity-30`} disabled={undoCount < 2} onClick={() => onAction?.('undo')} />
        <Tool label="Redo (Ctrl+Y)" icon={Redo2} className={`${PLAIN} disabled:opacity-30`} disabled={!redoCount} onClick={() => onAction?.('redo')} />
        <span className="w-px h-4 bg-border mx-0.5" />
        <Tool label="Bold (Ctrl+B)" icon={Bold} className={formatClass(activeFormats.has('bold'))} onClick={() => onAction?.('bold')} />
        <Tool label="Italic (Ctrl+I)" icon={Italic} className={formatClass(activeFormats.has('italic'))} onClick={() => onAction?.('italic')} />
        <Tool label="Strikethrough (Ctrl+U)" icon={Strikethrough} className={PLAIN} onClick={() => onAction?.('strikethrough')} />
        <Tool label="Inline code (Ctrl+K)" icon={Code} className={PLAIN} onClick={() => onAction?.('code')} />
        <Tool label="Code block" icon={Type} className={PLAIN} onClick={() => onAction?.('codeBlock')} />
        <span className="w-px h-4 bg-border mx-0.5" />
        <Tool label="Link" icon={Link} className={PLAIN} onClick={() => onAction?.('link')} />
        {mode === 'journal' && (
          <Tool label="Image (markdown)" icon={ImageIcon} className={PLAIN} onClick={() => onAction?.('image')} />
        )}
        {mode === 'notes' && (
          <>
            <Tool label="Embed image" icon={ImagePlus} className={PLAIN} onClick={() => onAction?.('embedImage')} />
            <Tool label="Take photo" icon={Camera} className={PLAIN} onClick={() => onAction?.('takePhoto')} />
            <Tool label="Embed audio" icon={Music} className={PLAIN} onClick={() => onAction?.('embedAudio')} />
            <Tool label="Embed video" icon={Video} className={PLAIN} onClick={() => onAction?.('embedVideo')} />
            {canClipWeb && (
            <Tool label="Clip web page" icon={Globe} className={PLAIN} onClick={() => onAction?.('clipWeb')} />
          )}
          </>
        )}
        <span className="w-px h-4 bg-border mx-0.5" />
        <Tool label="Insert Emoji" icon={Smile} className={toggleClass(showEmoji)} onClick={() => onToggleEmoji?.()} />
        {mode === 'journal' && (
          <>
            <Tool label="Focus Mode" icon={Focus} className={toggleClass(focusMode)} onClick={() => onToggleFocus?.()} />
            <Tool label="Typewriter Mode" icon={Layout} className={toggleClass(typewriterMode)} onClick={() => onToggleTypewriter?.()} />
          </>
        )}
        <span className="flex-1" />
        <Tool label="Find & Replace (Ctrl+F)" icon={Search} className={cx(PLAIN, showFind && ACTIVE)} onClick={() => onToggleFind?.()} />
      </div>
      {/* Row 2: Headings + block formatting (identical in both editors, spec §9 ED1) */}
      <div
        role="toolbar"
        aria-label="Block formatting"
        className="flex items-center gap-0.5 px-1.5 py-0.5 flex-wrap"
      >
        <Tool label="Heading 1" icon={Heading1} className={formatClass(activeFormats.has('h1'))} onClick={() => onAction?.('h1')} />
        <Tool label="Heading 2" icon={Heading2} className={formatClass(activeFormats.has('h2'))} onClick={() => onAction?.('h2')} />
        <Tool label="Heading 3" icon={Heading3} className={formatClass(activeFormats.has('h3'))} onClick={() => onAction?.('h3')} />
        <Tool label="Heading 4" icon={Heading4} className={formatClass(false)} onClick={() => onAction?.('h4')} />
        <Tool label="Paragraph (remove heading)" icon={Pilcrow} className={formatClass(false)} onClick={() => onAction?.('paragraph')} />
        <span className="w-px h-4 bg-border mx-0.5" />
        <Tool label="Bullet list" icon={List} className={formatClass(activeFormats.has('ul'))} onClick={() => onAction?.('ul')} />
        <Tool label="Numbered list" icon={ListOrdered} className={formatClass(activeFormats.has('ol'))} onClick={() => onAction?.('ol')} />
        <Tool label="Checklist" icon={CheckSquare} className={formatClass(activeFormats.has('checklist'))} onClick={() => onAction?.('checklist')} />
        <Tool label="Blockquote" icon={Quote} className={formatClass(activeFormats.has('quote'))} onClick={() => onAction?.('quote')} />
        <Tool label="Highlight" icon={Highlighter} className={formatClass(activeFormats.has('highlight'))} onClick={() => onAction?.('highlight')} />
      </div>
    </div>
  )
}
