import type { MediaResponse } from '../../types'
import Placeholder from '../Placeholder'

export interface MediaViewerProps {
  items: MediaResponse[]
  startIndex?: number
  /** Open a single inline media (src + type) — no list navigation. */
  single?: { src: string; mediaType: string; filename?: string } | null
  /** `v-model:index` (default 0). */
  index?: number
  onUpdateIndex?: (index: number) => void
  onClose?: () => void
}

/** PLACEHOLDER — replaced by the port of media/MediaViewer.vue. Props are the contract
 *  other areas compile against. */
export default function MediaViewer(_props: MediaViewerProps) {
  return <Placeholder name="MediaViewer" />
}
