import { useHotkey } from '../../composables/useHotkey'
import { useUiStore } from '../../stores/ui'
import Placeholder from '../Placeholder'

/** PLACEHOLDER — replaced by the port of search/SearchPalette.vue. */
export default function SearchPalette() {
  const close = useUiStore((s) => s.closeSearchPalette)
  // Without the real palette's Esc handling the overlay would be stuck open.
  useHotkey('escape', close, { scope: 'modal', allowInInput: true })
  return <Placeholder name="SearchPalette" />
}
