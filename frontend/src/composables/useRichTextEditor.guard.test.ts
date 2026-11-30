/**
 * Null-guard on the Tab branch of `onTextareaKeydown` (T38b).
 *
 * The Enter branch already early-returns when the textarea ref is empty;
 * the Tab branch dereferenced `textarea.value!` — a Tab keydown arriving
 * before mount (or after teardown) threw instead of no-opping.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { useRichTextEditor } from './useRichTextEditor'

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('Tab handling without a mounted textarea', () => {
  it('is a guarded no-op, not a null deref', () => {
    const body = ref('  indented text')
    const textarea = ref<HTMLTextAreaElement | null>(null)
    const onChange = vi.fn()
    const core = useRichTextEditor({ body, textarea, onChange })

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
    const body = ref('plain')
    const el = document.createElement('textarea')
    el.value = 'plain'
    document.body.appendChild(el)
    const textarea = ref<HTMLTextAreaElement | null>(el)
    const core = useRichTextEditor({ body, textarea })

    el.focus()
    el.selectionStart = el.selectionEnd = 5
    core.onTextareaKeydown(
      new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }),
    )

    expect(body.value).toBe('plain  ')
    document.body.removeChild(el)
  })
})
