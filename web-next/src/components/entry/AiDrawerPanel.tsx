import Placeholder from '../Placeholder'

export interface AiDrawerPanelProps {
  /** The editor's selected text ('' when nothing is selected). */
  getSelection: () => string
  /** Replace the selection (or insert at the caret). */
  applyText: (text: string) => void
}

/** PLACEHOLDER — replaced by the port of entry/AiDrawerPanel.vue. */
export default function AiDrawerPanel(_props: AiDrawerPanelProps) {
  return <Placeholder name="AiDrawerPanel" />
}
