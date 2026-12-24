/** Runs one Vue-style class transition on an element; see Transition.tsx. */

function toMs(list: string): number[] {
  return list.split(',').map((part) => {
    const n = Number.parseFloat(part)
    if (Number.isNaN(n)) return 0
    return part.trim().endsWith('ms') ? n : n * 1000
  })
}

/** Longest transition or animation (delay + duration) applied to `el`, in ms. */
function longest(el: Element): number {
  const cs = getComputedStyle(el)
  const max = (durations: number[], delays: number[]) =>
    Math.max(0, ...durations.map((d, i) => (d ? d + (delays[i % delays.length] ?? 0) : 0)))
  return Math.max(
    max(toMs(cs.transitionDuration ?? ''), toMs(cs.transitionDelay ?? '')),
    max(toMs(cs.animationDuration ?? ''), toMs(cs.animationDelay ?? '')),
  )
}

/**
 * Apply `<name>-<phase>-from/-active/-to` to `el` the way Vue does, and call
 * `done` when the CSS finishes. With no matching CSS duration (unit tests, or
 * an instant leave) `done` runs synchronously. Returns a cancel function that
 * strips the classes without calling `done`.
 */
export function runTransition(
  el: Element,
  name: string,
  phase: 'enter' | 'leave',
  done: () => void = () => {},
): () => void {
  const from = `${name}-${phase}-from`
  const active = `${name}-${phase}-active`
  const to = `${name}-${phase}-to`
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const strip = () => el.classList.remove(from, active, to)
  const cancel = () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    strip()
  }

  el.classList.add(from)
  // Commit the start values before the transition itself is switched on.
  void (el as HTMLElement).offsetHeight
  el.classList.add(active)
  const duration = longest(el)
  if (!duration) {
    strip()
    done()
    return () => {}
  }
  // Two frames: the browser must have painted the `-from` state once.
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      el.classList.remove(from)
      el.classList.add(to)
      timer = setTimeout(() => {
        strip()
        done()
      }, duration + 1)
    })
  })
  return cancel
}
