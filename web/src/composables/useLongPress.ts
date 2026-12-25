/**
 * useLongPress — touch-friendly "secondary click".
 *
 * Touch has no right-click/double-click/hover, so the notes UI also opens its
 * context menus on a long press. Spread the returned handlers on an element:
 *
 *   const lp = useLongPress((x, y) => openMenu(x, y))
 *   <div {...lp.handlers} onClick={(e) => { if (!lp.consumeClick(e)) open() }}>
 *
 * A press fires after `delay` ms unless the pointer moves more than `slop` px
 * (a scroll) or lifts first. The click that follows a fired long press is
 * swallowed via `consumeClick`, so the row doesn't also open.
 */
import { useEffect, useState } from 'react'
import { useStableCallback } from './useStableCallback'

type PointerLike = Pick<PointerEvent, 'pointerType' | 'clientX' | 'clientY'>
type Cancellable = Pick<Event, 'preventDefault' | 'stopPropagation'>

function createLongPress<E extends PointerLike>(
  onLongPress: (x: number, y: number, e: E) => void,
  delay: number,
  slop: number,
) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let startX = 0
  let startY = 0
  let fired = false

  function cancel() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  function onPointerDown(e: E) {
    // Mouse users have right-click; long press is for touch/pen.
    if (e.pointerType === 'mouse') return
    fired = false
    startX = e.clientX
    startY = e.clientY
    cancel()
    timer = setTimeout(() => {
      timer = null
      fired = true
      onLongPress(startX, startY, e)
    }, delay)
  }

  function onPointerMove(e: E) {
    if (!timer) return
    if (Math.abs(e.clientX - startX) > slop || Math.abs(e.clientY - startY) > slop) {
      cancel()
    }
  }

  /** Returns true (and stops the event) if this click ends a long press. */
  function consumeClick(e?: Cancellable): boolean {
    if (!fired) return false
    fired = false
    e?.preventDefault()
    e?.stopPropagation()
    return true
  }

  return {
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      // The OS long-press menu / text selection would fight ours.
      onContextMenu: (e: Pick<Event, 'preventDefault'>) => {
        if (fired || timer) e.preventDefault()
      },
    },
    consumeClick,
    cancel,
  }
}

export function useLongPress<E extends PointerLike = React.PointerEvent>(
  onLongPress: (x: number, y: number, e: E) => void,
  opts: { delay?: number; slop?: number } = {},
) {
  const run = useStableCallback(onLongPress)
  const [press] = useState(() => createLongPress<E>(run, opts.delay ?? 500, opts.slop ?? 8))
  useEffect(() => press.cancel, [press])
  return press
}
