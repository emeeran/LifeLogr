/**
 * useNoteColourStyle — how desktop Notes draws colour labels.
 *
 * - `dot` (default): a small dot on notes and page tabs, a thin stripe on
 *   notebooks (the original look).
 * - `band`: a tinted band with a solid colour edge behind notebook and note
 *   names in the tree, note cards, every page tab, and the open note's title.
 *
 * Stored in localStorage (Settings → Appearance), shared by every Notes view.
 */
import { computed } from 'vue'
import { useLocalStorage } from '@vueuse/core'

export type NoteColourStyle = 'dot' | 'band'

export const NOTE_COLOUR_STYLE_KEY = 'lifelogr-notes-colour-style'

export function useNoteColourStyle() {
  const style = useLocalStorage<NoteColourStyle>(NOTE_COLOUR_STYLE_KEY, 'dot')
  const band = computed(() => style.value === 'band')
  return { style, band }
}
