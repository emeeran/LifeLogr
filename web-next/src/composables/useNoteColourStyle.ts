/**
 * useNoteColourStyle — how Notes draws colour labels.
 *
 * - `dot` (default): a small dot on notes and page tabs, a thin stripe on
 *   notebooks (the original look).
 * - `band`: a tinted band with a solid colour edge behind notebook and note
 *   names in the tree, note cards, every page tab, and the open note's title.
 *
 * Stored in localStorage (Settings → Appearance), shared by every Notes view.
 */
import { useLocalStorage } from './useLocalStorage'

export type NoteColourStyle = 'dot' | 'band'

export const NOTE_COLOUR_STYLE_KEY = 'lifelogr-notes-colour-style'

export function useNoteColourStyle() {
  const [style, setStyle] = useLocalStorage<NoteColourStyle>(NOTE_COLOUR_STYLE_KEY, 'dot')
  return { style, setStyle, band: style === 'band' }
}
