import Placeholder from '../Placeholder'

export interface TagAutocompleteProps {
  rows: { id: number; name: string; create?: boolean }[]
  activeIndex: number
  coords: { x: number; y: number }
  /** 'tag' (#name) or 'note' ([[Title]] links in the notes editor). */
  kind?: 'tag' | 'note'
  onPick?: (name: string) => void
}

/** PLACEHOLDER — replaced by the port of editor/TagAutocomplete.vue. Props are the contract
 *  other areas compile against. */
export default function TagAutocomplete(_props: TagAutocompleteProps) {
  return <Placeholder name="TagAutocomplete" />
}
