import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { useLongPress } from './useLongPress'

const ev = (type: string, x = 0, y = 0, pointerType = 'touch') =>
  ({ type, clientX: x, clientY: y, pointerType }) as unknown as PointerEvent

describe('useLongPress', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function setup() {
    const fn = vi.fn()
    const scope = effectScope()
    const lp = scope.run(() => useLongPress(fn))!
    return { fn, lp, scope }
  }

  it('fires after the delay and swallows the following click', () => {
    const { fn, lp, scope } = setup()
    lp.handlers.pointerdown(ev('pointerdown', 5, 6))
    vi.advanceTimersByTime(499)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledWith(5, 6, expect.anything())
    const click = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as Event
    expect(lp.consumeClick(click)).toBe(true)
    expect(lp.consumeClick(click)).toBe(false)
    scope.stop()
  })

  it('cancels when the finger moves (a scroll) or lifts early', () => {
    const { fn, lp, scope } = setup()
    lp.handlers.pointerdown(ev('pointerdown', 0, 0))
    lp.handlers.pointermove(ev('pointermove', 0, 20))
    vi.advanceTimersByTime(600)
    lp.handlers.pointerdown(ev('pointerdown', 0, 0))
    lp.handlers.pointerup()
    vi.advanceTimersByTime(600)
    expect(fn).not.toHaveBeenCalled()
    scope.stop()
  })

  it('ignores mouse pointers (they have right-click)', () => {
    const { fn, lp, scope } = setup()
    lp.handlers.pointerdown(ev('pointerdown', 0, 0, 'mouse'))
    vi.advanceTimersByTime(600)
    expect(fn).not.toHaveBeenCalled()
    scope.stop()
  })
})
