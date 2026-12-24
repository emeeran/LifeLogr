import type { AiTruncation } from '../../composables/aiToolRegistry'
import Placeholder from '../Placeholder'

export interface EditorContextMenuProps {
  visible: boolean
  position: { x: number; y: number }
  aiLoading: boolean
  aiResult: string | null
  aiResultMode: string | null
  aiTruncation?: AiTruncation | null
  aiParamValue: string
  selectedText: string
  /** Show the Encrypt/Decrypt menu item (journal yes, notes no; default true). */
  enableEncrypt?: boolean
  /** Show the AI Tools submenu (default true). */
  enableAi?: boolean
  onClose?: () => void
  onCopy?: () => void
  onCut?: () => void
  onBold?: () => void
  onItalic?: () => void
  onTable?: () => void
  onHr?: () => void
  onEncrypt?: () => void
  onRunAiTool?: (mode: string) => void
  onOpenAiDrawer?: () => void
  onAiResultReplace?: () => void
  onAiResultInsert?: () => void
  onAiResultRetry?: () => void
  onAiResultCopy?: () => void
  onApplyToolParam?: (value: string) => void
  onCloseResult?: () => void
}

/** PLACEHOLDER — replaced by the port of editor/EditorContextMenu.vue. Props are the contract
 *  other areas compile against. */
export default function EditorContextMenu(_props: EditorContextMenuProps) {
  return <Placeholder name="EditorContextMenu" />
}
