import type { MediaResponse } from '../../types'
import Placeholder from '../Placeholder'

export interface AttachmentsPanelProps {
  attachments: MediaResponse[]
  onAdd?: () => void
  onRemove?: (id: number) => void
  onView?: (index: number) => void
  onExtractText?: (id: number) => void
}

/** PLACEHOLDER — replaced by the port of entry/AttachmentsPanel.vue. */
export default function AttachmentsPanel(_props: AttachmentsPanelProps) {
  return <Placeholder name="AttachmentsPanel" />
}
