import type { ReactElement } from 'react'
import { act, fireEvent, render } from '@testing-library/react'

/** Tests only: let pending promises settle inside act(). */
export async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve))
  })
}

/** Render a tab or panel and let its on-mount requests settle. */
export async function mountSettled(ui: ReactElement) {
  const { container, unmount } = render(ui)
  await settle()

  /** First element matching the selector; throws when there is none. */
  function get<E extends Element = HTMLElement>(selector: string): E {
    const el = container.querySelector<E>(selector)
    if (!el) throw new Error(`no element matches ${selector}`)
    return el
  }
  const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)]
  const buttons = (match: (text: string) => boolean) =>
    all('button').filter((b) => match((b.textContent ?? '').trim()))

  return {
    container,
    unmount,
    get,
    all,
    buttons,
    text: () => container.textContent ?? '',
    /** Click an element, or the first button whose text contains the string. */
    async click(target: Element | string) {
      const el = typeof target === 'string' ? buttons((t) => t.includes(target))[0] : target
      if (!el) throw new Error(`no button contains ${String(target)}`)
      fireEvent.click(el)
      await settle()
    },
  }
}
