/**
 * Vue's `<Transition>` / `<TransitionGroup>`, driving the same class names, so
 * the ported CSS (`.fade-enter-active`, `.fade-leave-to`, …) works unchanged.
 *
 *   <Transition name="fade" show={open}>
 *     <div className="…">…</div>
 *   </Transition>
 *
 * The child is one element. If it is a component, that component must accept a
 * `ref` prop and put it on its root element. While the leave plays, the last
 * child stays mounted (its effects included) and is then unmounted.
 */
import {
  Children,
  cloneElement,
  isValidElement,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react'
import { useStableCallback } from '../../composables/useStableCallback'
import { runTransition } from './transitionClasses'

type Child = ReactElement<{ ref?: Ref<Element> }>

function setRef(ref: Ref<Element> | undefined, el: Element | null): void | (() => void) {
  if (typeof ref === 'function') return ref(el)
  if (ref) ref.current = el
}

interface TransitionProps {
  name: string
  /** The `v-if` condition. */
  show: boolean
  /** Also play the enter transition on first render. */
  appear?: boolean
  onAfterLeave?: () => void
  /** One element; ignored (the last one is kept) while `show` is false. */
  children: ReactNode
}

export default function Transition({
  name,
  show,
  appear = false,
  onAfterLeave,
  children,
}: TransitionProps) {
  const current = show && isValidElement(children) ? (children as Child) : null
  // `child` outlives `show` until the leave has played.
  const [child, setChild] = useState<Child | null>(current)
  // Re-shown mid-leave: a fresh instance, like Vue's v-if.
  const [generation, setGeneration] = useState(0)
  const [wasShown, setWasShown] = useState(show)
  if (show !== wasShown) {
    setWasShown(show)
    if (show) setGeneration((g) => g + 1)
  }
  if (current && current !== child) setChild(current)

  const el = useRef<Element | null>(null)
  const previous = useRef<{ show: boolean; interrupted: boolean } | null>(null)
  const afterLeave = useStableCallback(() => {
    setChild(null)
    onAfterLeave?.()
  })

  useLayoutEffect(() => {
    const prev = previous.current
    const mine = { show, interrupted: false }
    previous.current = mine
    const unchanged = prev?.show === show && !prev.interrupted
    if (unchanged || (!prev && !(show && appear))) return
    if (!el.current) return
    let running = true
    const cancel = runTransition(el.current, name, show ? 'enter' : 'leave', () => {
      running = false
      if (!show) afterLeave()
    })
    return () => {
      if (!running) return
      cancel()
      // StrictMode's extra cleanup: let the re-run start over.
      mine.interrupted = true
    }
  }, [show, name, appear, afterLeave])

  const rendered = current ?? child
  const childRef = rendered?.props.ref
  const ref = useCallback(
    (node: Element | null) => {
      el.current = node
      return setRef(childRef, node)
    },
    [childRef],
  )
  return rendered ? cloneElement(rendered, { key: generation, ref }) : null
}

interface TransitionGroupProps {
  name: string
  appear?: boolean
  /** Keyed elements (`list.map(…)`). */
  children: ReactNode
}

/** Animates keyed children in and out of a list. Renders no wrapper element. */
export function TransitionGroup({ name, appear = false, children }: TransitionGroupProps) {
  const present = Children.toArray(children).filter(isValidElement) as Child[]
  const presentKeys = present.map((c) => String(c.key))
  // Present items plus the ones still leaving, which keep their position.
  const [items, setItems] = useState(present)
  const [mounted, setMounted] = useState(false)
  useLayoutEffect(() => setMounted(true), [])

  const merged = [...present]
  items.forEach((item, i) => {
    if (presentKeys.includes(String(item.key))) return
    const before = items[i - 1]
    const at = before ? merged.findIndex((c) => c.key === before.key) + 1 : 0
    merged.splice(at, 0, item)
  })
  const keysOf = (list: Child[]) => list.map((c) => String(c.key)).join('\n')
  if (keysOf(merged) !== keysOf(items)) setItems(merged)

  return merged.map((item) => (
    <Transition
      key={item.key}
      name={name}
      show={presentKeys.includes(String(item.key))}
      appear={appear || mounted}
      onAfterLeave={() => setItems((list) => list.filter((c) => c.key !== item.key))}
    >
      {item}
    </Transition>
  ))
}
