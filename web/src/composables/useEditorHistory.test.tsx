import { describe, expect, it } from 'vitest'
import { renderEditorHook } from '../test/editorHook'
import { useEditorHistory } from './useEditorHistory'

function setup(initial: string) {
  const { body, hook: history } = renderEditorHook(initial, null, useEditorHistory)
  history.resetHistory() // the base snapshot an editor takes on load
  return { body, history }
}

describe('useEditorHistory', () => {
  it('undo right after load is a no-op, never an empty body', () => {
    const h = setup('A')
    h.history.doUndo()
    expect(h.body.value).toBe('A')
    expect(h.history.undoStack).toHaveLength(1)
  })

  it('undoing an untracked change keeps the base snapshot', () => {
    const h = setup('A')
    h.body.value = 'B' // e.g. Enter on an empty list item: no pushHistory
    h.history.doUndo()
    expect(h.body.value).toBe('A')
    expect(h.history.undoStack.map((e) => e.content)).toEqual(['A'])

    // Redo then undo must return to the loaded text again.
    h.history.doRedo()
    expect(h.body.value).toBe('B')
    h.history.doUndo()
    expect(h.body.value).toBe('A')
  })

  it('typing after undoing an untracked change can itself be undone', () => {
    const h = setup('A')
    h.body.value = 'B'
    h.history.doUndo()
    h.body.value = 'Ax'
    h.history.pushHistory()
    h.history.doUndo()
    expect(h.body.value).toBe('A')
  })

  it('an untracked change above later snapshots returns to the newest one', () => {
    const h = setup('A')
    h.body.value = 'AB'
    h.history.pushHistory()
    h.body.value = 'ABC' // untracked
    h.history.doUndo()
    expect(h.body.value).toBe('AB')
    h.history.doUndo()
    expect(h.body.value).toBe('A')
  })

  it('tracked edits undo and redo in order', () => {
    const h = setup('A')
    h.body.value = 'AB'
    h.history.pushHistory()
    h.history.doUndo()
    expect(h.body.value).toBe('A')
    h.history.doRedo()
    expect(h.body.value).toBe('AB')
  })
})
