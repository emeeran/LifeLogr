import Placeholder from '../Placeholder'

export interface ContextDrawerPanelProps {
  entryDate: string
  entryId: number | null
  /** Calendar "add to entry" — the drawer host inserts the text into the editor. */
  onInsertText?: (text: string) => void
  onRefreshAttachments?: () => void
}

/** PLACEHOLDER — replaced by the port of entry/ContextDrawerPanel.vue. */
export default function ContextDrawerPanel(_props: ContextDrawerPanelProps) {
  return <Placeholder name="ContextDrawerPanel" />
}
