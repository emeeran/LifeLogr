/**
 * useLongPress — touch-friendly "secondary click".
 *
 * Mobile has no right-click/double-click/hover, so the notes UI opens its
 * context menus on a long press. Bind the returned handlers to an element:
 *
 *   const lp = useLongPress((x, y) => openMenu(x, y))
 *   <div v-on="lp.handlers" @click="lp.consumeClick($event) || open()">
 *
 * A press fires after `delay` ms unless the pointer moves more than `slop` px
 * (a scroll) or lifts first. The click that follows a fired long press is
 * swallowed via `consumeClick`, so the row doesn't also open.
 */
import { onScopeDispose } from 'vue'

export function useLongPress(
  onLongPress: (x: number, y: number, e: PointerEvent) => void,
  opts: { delay?: number; slop?: number } = {},
) {
  const delay = opts.delay ?? 500
  const slop = opts.slop ?? 8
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

  function onPointerdown(e: PointerEvent) {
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

  function onPointermove(e: PointerEvent) {
    if (!timer) return
    if (Math.abs(e.clientX - startX) > slop || Math.abs(e.clientY - startY) > slop) {
      cancel()
    }
  }

  /** Returns true (and stops the event) if this click ends a long press. */
  function consumeClick(e?: Event): boolean {
    if (!fired) return false
    fired = false
    e?.preventDefault()
    e?.stopPropagation()
    return true
  }

  onScopeDispose(cancel)

  return {
    handlers: {
      pointerdown: onPointerdown,
      pointermove: onPointermove,
      pointerup: cancel,
      pointercancel: cancel,
      pointerleave: cancel,
      // The OS long-press menu / text selection would fight ours.
      contextmenu: (e: Event) => {
        if (fired || timer) e.preventDefault()
      },
    },
    consumeClick,
    cancel,
  }
}
