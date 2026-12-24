import Placeholder from '../Placeholder'

export interface MediaGridProps {
  entryId: number
  mediaCount: number
  onDeleted?: () => void
}

/** PLACEHOLDER — replaced by the port of media/MediaGrid.vue. Props are the contract
 *  other areas compile against. */
export default function MediaGrid(_props: MediaGridProps) {
  return <Placeholder name="MediaGrid" />
}
