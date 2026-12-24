import Placeholder from '../Placeholder'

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

/** PLACEHOLDER — replaced by the port of editor/EditorToolbar.vue. Props are the contract
 *  other areas compile against. */
export default function EditorToolbar(_props: EditorToolbarProps) {
  return <Placeholder name="EditorToolbar" />
}
