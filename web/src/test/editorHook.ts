import { act, renderHook } from '@testing-library/react'
import type { EditorBuffer } from '../composables/editorBuffer'
import { useStateRef } from '../composables/useStateRef'

type Fn = (...args: unknown[]) => unknown

/** Latest hook result: values read live, functions (also the ones inside
 *  `actions`) run in `act`. */
function liveResult<T extends object>(read: () => T): T {
  const wrap = (fn: Fn) => (...args: unknown[]) => {
    let out: unknown
    act(() => {
      out = fn(...args)
    })
    return out
  }
  return new Proxy({} as T, {
    get: (_target, key) => {
      const value: unknown = read()[key as keyof T]
      if (typeof value === 'function') return wrap(value as Fn)
      if (key === 'actions') return liveResult(() => value as object)
      return value
    },
  })
}

/**
 * Run an editing hook the way a shell does: the body is state of the calling
 * component. `body.value` reads and sets it like the Vue ref of the original
 * tests; `el` stands in for the textarea (not bound to the body) or is null.
 */
export function renderEditorHook<T extends object>(
  initial: string,
  el: HTMLTextAreaElement | null,
  useHook: (buffer: EditorBuffer) => T,
) {
  const textarea = { current: el }
  const { result, unmount } = renderHook(() => {
    const [, setBody, body] = useStateRef(initial)
    return { body, setBody, value: useHook({ body, setBody, textarea }) }
  })
  const body = {
    get value() {
      return result.current.body.current
    },
    set value(next: string) {
      act(() => result.current.setBody(next))
    },
  }
  return { body, hook: liveResult(() => result.current.value), unmount }
}
