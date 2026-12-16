/**
 * Journal editor width: proportional default until dragged, clamped to the
 * window (min EDITOR_MIN_WIDTH, max EDITOR_MAX_RATIO of it), resettable.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  clampEditorWidth,
  EDITOR_DEFAULT_RATIO,
  EDITOR_MAX_RATIO,
  EDITOR_MIN_WIDTH,
  useUiStore,
} from './ui'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})

describe('clampEditorWidth', () => {
  it('keeps the editor between the minimum and the max share', () => {
    expect(clampEditorWidth(100, 1440)).toBe(EDITOR_MIN_WIDTH)
    expect(clampEditorWidth(5000, 1440)).toBe(Math.round(1440 * EDITOR_MAX_RATIO))
    expect(clampEditorWidth(700, 1440)).toBe(700)
  })
  it('never drops below the minimum on a tiny window', () => {
    expect(clampEditorWidth(900, 300)).toBe(EDITOR_MIN_WIDTH)
  })
})

describe('ui.rightPanelWidth', () => {
  it('defaults to a share of the window, not a fixed 480px', () => {
    const ui = useUiStore()
    expect(ui.rightPanelWidth).toBe(
      clampEditorWidth(window.innerWidth * EDITOR_DEFAULT_RATIO, window.innerWidth),
    )
  })
  it('remembers a dragged width and resets to the default', async () => {
    const ui = useUiStore()
    const def = ui.rightPanelWidth
    ui.setRightPanelWidth(EDITOR_MIN_WIDTH + 10)
    expect(ui.rightPanelWidth).toBe(EDITOR_MIN_WIDTH + 10)
    await nextTick()
    expect(localStorage.getItem('lifelogr-editor-width')).toBe(
      String(EDITOR_MIN_WIDTH + 10),
    )
    ui.resetRightPanelWidth()
    expect(ui.rightPanelWidth).toBe(def)
  })
})

describe('ui.requestNewNote', () => {
  it('flags a pending note for NotesView to create', () => {
    const ui = useUiStore()
    expect(ui.pendingNewNote).toBe(false)
    ui.requestNewNote()
    expect(ui.pendingNewNote).toBe(true)
  })
})
