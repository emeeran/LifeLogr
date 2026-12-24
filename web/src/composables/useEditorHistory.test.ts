import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { useEditorHistory } from './useEditorHistory'

function setup(initial: string) {
  const body = ref(initial)
  const textarea = ref<HTMLTextAreaElement | null>(null)
  const history = useEditorHistory(body, textarea)
  history.resetHistory() // the base snapshot an editor takes on load
  return { body, ...history }
}

describe('useEditorHistory', () => {
  it('undo right after load is a no-op, never an empty body', () => {
    const h = setup('A')
    h.doUndo()
    expect(h.body.value).toBe('A')
    expect(h.undoStack.value).toHaveLength(1)
  })

  it('undoing an untracked change keeps the base snapshot', () => {
    const h = setup('A')
    h.body.value = 'B' // e.g. Enter on an empty list item: no pushHistory
    h.doUndo()
    expect(h.body.value).toBe('A')
    expect(h.undoStack.value.map((e) => e.content)).toEqual(['A'])

    // Redo then undo must return to the loaded text again.
    h.doRedo()
    expect(h.body.value).toBe('B')
    h.doUndo()
    expect(h.body.value).toBe('A')
  })

  it('typing after undoing an untracked change can itself be undone', () => {
    const h = setup('A')
    h.body.value = 'B'
    h.doUndo()
    h.body.value = 'Ax'
    h.pushHistory()
    h.doUndo()
    expect(h.body.value).toBe('A')
  })

  it('an untracked change above later snapshots returns to the newest one', () => {
    const h = setup('A')
    h.body.value = 'AB'
    h.pushHistory()
    h.body.value = 'ABC' // untracked
    h.doUndo()
    expect(h.body.value).toBe('AB')
    h.doUndo()
    expect(h.body.value).toBe('A')
  })

  it('tracked edits undo and redo in order', () => {
    const h = setup('A')
    h.body.value = 'AB'
    h.pushHistory()
    h.doUndo()
    expect(h.body.value).toBe('A')
    h.doRedo()
    expect(h.body.value).toBe('AB')
  })
})
