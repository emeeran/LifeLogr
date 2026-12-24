import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useLongPress } from './useLongPress'

const ev = (type: string, x = 0, y = 0, pointerType = 'touch') =>
  ({ type, clientX: x, clientY: y, pointerType }) as unknown as PointerEvent

describe('useLongPress', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function setup() {
    const fn = vi.fn()
    const { result, unmount } = renderHook(() => useLongPress<PointerEvent>(fn))
    return { fn, lp: result.current, unmount }
  }

  it('fires after the delay and swallows the following click', () => {
    const { fn, lp, unmount } = setup()
    lp.handlers.onPointerDown(ev('pointerdown', 5, 6))
    vi.advanceTimersByTime(499)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledWith(5, 6, expect.anything())
    const click = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as Event
    expect(lp.consumeClick(click)).toBe(true)
    expect(lp.consumeClick(click)).toBe(false)
    unmount()
  })

  it('cancels when the finger moves (a scroll) or lifts early', () => {
    const { fn, lp, unmount } = setup()
    lp.handlers.onPointerDown(ev('pointerdown', 0, 0))
    lp.handlers.onPointerMove(ev('pointermove', 0, 20))
    vi.advanceTimersByTime(600)
    lp.handlers.onPointerDown(ev('pointerdown', 0, 0))
    lp.handlers.onPointerUp()
    vi.advanceTimersByTime(600)
    expect(fn).not.toHaveBeenCalled()
    unmount()
  })

  it('ignores mouse pointers (they have right-click)', () => {
    const { fn, lp, unmount } = setup()
    lp.handlers.onPointerDown(ev('pointerdown', 0, 0, 'mouse'))
    vi.advanceTimersByTime(600)
    expect(fn).not.toHaveBeenCalled()
    unmount()
  })
})
