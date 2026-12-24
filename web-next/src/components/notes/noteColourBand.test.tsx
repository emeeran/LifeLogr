/**
 * Note colour labels as bands (Settings → Appearance → Note colour labels).
 *
 * Default "dot" keeps the original markers; "band" draws a tinted band behind
 * notebook and note names in the tree, note cards, every page tab (leaf) and
 * the open note's title.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { notesApi } from '../../api/notes'
import { NOTE_COLOUR_STYLE_KEY } from '../../composables/useNoteColourStyle'
import { useNotesStore } from '../../stores/notes'
import { resetStores } from '../../test/stores'
import type { NoteListItem } from '../../types'
import NoteCardList from './NoteCardList'
import NotePageTabs from './NotePageTabs'
import NotesView from './NotesView'
import { flushPromises, makeNote, makePage, stubBrowser } from './testNotes'

vi.mock('@tanstack/react-virtual', async () => (await import('./testNotes')).virtualAllRows())
vi.mock('../../api/notes', async () => {
  const { makeNotesApiMock } = await import('./testNotes')
  return { notesApi: makeNotesApiMock() }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return { tagsApi: makeTagsApiMock() }
})
vi.mock('./NoteEditor', () => ({ default: () => null }))

const ROSE = '#e11d48'
const SKY = '#0284c7'
const note = makeNote({ folder_id: 3, pages: [makePage({ color: SKY })] })

function setStyle(style: 'dot' | 'band' | null) {
  if (style === null) localStorage.removeItem(NOTE_COLOUR_STYLE_KEY)
  else localStorage.setItem(NOTE_COLOUR_STYLE_KEY, style)
}

beforeEach(() => {
  resetStores(useNotesStore)
  stubBrowser()
})
afterEach(() => setStyle(null))

describe('NotePageTabs colour bands', () => {
  function mountTabs() {
    useNotesStore.setState({
      folders: [{ id: 3, name: 'Work', parent_id: null, color: ROSE }] as never,
    })
    return render(<NotePageTabs note={note} activePageId={null} />).container
  }

  it('keeps dots and plain tabs by default', () => {
    setStyle(null)
    const c = mountTabs()
    expect(c.querySelectorAll('.ptab-dot')).toHaveLength(1)
    expect(c.querySelectorAll('.ptab.tinted')).toHaveLength(0)
  })

  it('bands every leaf, and the Main tab in the note’s notebook colour', () => {
    setStyle('band')
    const c = mountTabs()
    const tabs = c.querySelectorAll('.ptab')
    expect(c.querySelectorAll('.ptab-dot')).toHaveLength(0)
    // Main tab: the note has no colour of its own, so it takes the notebook's.
    expect(tabs[0].classList.contains('tinted')).toBe(true)
    expect(tabs[0].getAttribute('style')).toContain(ROSE)
    // The page keeps its own colour.
    expect(tabs[1].classList.contains('tinted')).toBe(true)
    expect(tabs[1].getAttribute('style')).toContain(SKY)
  })
})

describe('NoteCardList colour bands', () => {
  const item = { ...note, color: ROSE, body_snippet: '' } as unknown as NoteListItem
  const mountCard = () =>
    render(<NoteCardList notes={[item]} activeId={null} />).container.querySelector('.note-card')

  it('only tints cards in band mode', () => {
    setStyle('dot')
    const plain = mountCard()
    expect(plain).toBeTruthy()
    expect(plain?.classList.contains('banded')).toBe(false)

    setStyle('band')
    const card = mountCard()
    expect(card?.classList.contains('banded')).toBe(true)
    // The band's colour comes from --card-tint; without it the band is blank.
    expect(card?.getAttribute('style')).toMatch(new RegExp(`--card-tint: ?${ROSE}`))
  })
})

describe('NotesView tree colour bands', () => {
  async function mountView() {
    vi.mocked(notesApi.list).mockResolvedValue({
      items: [{ ...note, color: SKY, body_snippet: '' }],
      total: 1,
    } as never)
    vi.mocked(notesApi.listFolders).mockResolvedValue([
      { id: 3, name: 'Work', parent_id: null, note_count: 1, color: ROSE },
    ] as never)
    const { container } = render(<NotesView />)
    await flushPromises()
    return container
  }

  it('draws a stripe and a dot by default', async () => {
    setStyle(null)
    const c = await mountView()
    expect(c.querySelector('.folder-stripe')).toBeTruthy()
    expect(c.querySelector('.note-dot')).toBeTruthy()
    expect(c.querySelector('.banded')).toBeNull()
  })

  it('bands the notebook and note names in band mode', async () => {
    setStyle('band')
    const c = await mountView()
    expect(c.querySelector('.folder-stripe')).toBeNull()
    expect(c.querySelector('.note-dot')).toBeNull()
    expect(c.querySelector('.tree-row.banded')?.getAttribute('style')).toContain(ROSE)
    expect(c.querySelector('.note-leaf.banded')?.getAttribute('style')).toContain(SKY)
  })
})
