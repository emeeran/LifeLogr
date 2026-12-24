import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, waitFor } from '@testing-library/react'
import { renderEditorHook } from '../test/editorHook'
import { callAiTool } from '../api/ai'
import { useAiTools } from './useAiTools'

/**
 * Result-handling guards (T31): a rejected clipboard write and an empty 200
 * body are the two ways the AI result flow used to fail silently — one as an
 * unhandled promise rejection, one as a spinner that stops with nothing shown.
 */

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))

vi.mock('../api/ai', () => ({ callAiTool: vi.fn() }))
vi.mock('../stores/toast', () => ({
  useToastStore: { getState: () => ({ error: toastError }) },
}))
// Fully mocked (not importOriginal): the real registry also pulls the ui
// store, and none of its logic is under test here — only the guards around
// the RESULT are.
vi.mock('./aiToolRegistry', () => ({
  AI_TOOL_BY_ID: {
    grammar: {
      id: 'grammar',
      label: 'Grammar',
      endpoint: '/ai/grammar-check',
      resultField: 'corrected_text',
    },
  },
  currentEntryContext: () => null,
  truncateForAi: (text: string) => ({ text, truncation: null }),
}))

const mockedCall = vi.mocked(callAiTool)
const writeText = vi.fn()

function makeTools(bodyText: string) {
  const { hook: tools } = renderEditorHook(bodyText, null, (buffer) =>
    useAiTools({
      ...buffer,
      getSelection: () => buffer.body.current.slice(0, 5),
      applyToSelection: (text) => buffer.setBody(text + buffer.body.current.slice(5)),
      cachedSelStart: { current: 0 },
      cachedSelEnd: { current: 5 },
      pushHistory: () => {},
      markDirty: () => {},
    }),
  )
  return { tools }
}

/** Arm callAiTool with a pending result we resolve manually (a slow model). */
function makeDeferredResult() {
  let resolve!: (result: { text: string; suggestions: never[] }) => void
  mockedCall.mockReturnValue(
    new Promise((r) => {
      resolve = r
    }) as unknown as ReturnType<typeof callAiTool>,
  )
  return (text: string) => resolve({ text, suggestions: [] })
}

beforeEach(() => {
  mockedCall.mockReset()
  toastError.mockClear()
  writeText.mockReset()
  // happy-dom has no real clipboard permission flow — swap the API wholesale.
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
})

describe('aiResultCopy clipboard guard', () => {
  it('reports a rejected write and keeps the result for a retry', async () => {
    const deliver = makeDeferredResult()
    const { tools } = makeTools('hello world')
    void tools.runAiTool('grammar')
    deliver('HELLO')
    await waitFor(() => expect(tools.aiResult).toBe('HELLO'))
    writeText.mockRejectedValueOnce(new Error('not allowed'))

    await act(async () => tools.aiResultCopy())

    expect(writeText).toHaveBeenCalledWith('HELLO')
    expect(toastError).toHaveBeenCalledWith(
      'Clipboard unavailable — copy was blocked by the browser.',
    )
    // The result stays up: a failed copy must not discard it.
    expect(tools.aiResult).toBe('HELLO')
  })

  it('clears the result after a successful copy', async () => {
    const deliver = makeDeferredResult()
    const { tools } = makeTools('hello world')
    void tools.runAiTool('grammar')
    deliver('HELLO')
    await waitFor(() => expect(tools.aiResult).toBe('HELLO'))
    writeText.mockResolvedValueOnce(undefined)

    await act(async () => tools.aiResultCopy())

    expect(toastError).not.toHaveBeenCalled()
    expect(tools.aiResult).toBeNull()
  })
})

describe('empty AI result guard', () => {
  it('toasts and leaves aiResult untouched on a 200 with empty text', async () => {
    mockedCall.mockResolvedValueOnce({ text: '', suggestions: [] })
    const { tools } = makeTools('hello world')

    await act(async () => tools.runAiTool('grammar'))

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('The model returned no text.')
    expect(tools.aiResult).toBeNull()
    expect(tools.aiLoading).toBe(false)
  })
})
