/**
 * Null-guard on the Tab branch of `onTextareaKeydown` (T38b).
 *
 * The Enter branch already early-returns when the textarea ref is empty;
 * the Tab branch dereferenced `textarea.value!` — a Tab keydown arriving
 * before mount (or after teardown) threw instead of no-opping.
 */
import { describe, expect, it, vi } from 'vitest'
import { renderEditorHook } from '../test/editorHook'
import { useRichTextEditor } from './useRichTextEditor'

describe('Tab handling without a mounted textarea', () => {
  it('is a guarded no-op, not a null deref', () => {
    const onChange = vi.fn()
    const { body, hook: core } = renderEditorHook('  indented text', null, (buffer) =>
      useRichTextEditor({ ...buffer, onChange }),
    )

    const tab = new KeyboardEvent('keydown', {
      key: 'Tab',
      cancelable: true,
    })
    expect(() => core.onTextareaKeydown(tab)).not.toThrow()
    // preventDefault still runs — the browser must not move focus out.
    expect(tab.defaultPrevented).toBe(true)
    // And nothing was inserted or marked dirty.
    expect(body.value).toBe('  indented text')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('still indents two spaces when the textarea IS mounted', () => {
    const el = document.createElement('textarea')
    el.value = 'plain'
    document.body.appendChild(el)
    const { body, hook: core } = renderEditorHook('plain', el, useRichTextEditor)

    el.focus()
    el.selectionStart = el.selectionEnd = 5
    core.onTextareaKeydown(
      new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }),
    )

    expect(body.value).toBe('plain  ')
    document.body.removeChild(el)
  })
})
