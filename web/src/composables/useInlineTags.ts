/**
 * useInlineTags — `#`-triggered tag autocomplete for the shared editor.
 *
 * While typing in the textarea, a `#` followed by word chars opens a popover of
 * existing tags (filtered as you type, plus a "create new" row). Picking one
 * rewrites the in-progress `#query` token into `#name` and notifies the shell
 * (which ensures the Tag row exists). The shell wires `onInput`/`onKeydown` onto
 * the textarea; tag *linking* happens at save (see utils/tags.ts).
 */
import { useMemo, useRef } from 'react'
import { getCaretCoordinates } from '../utils/caretCoords'
import type { EditorBuffer, EditorKeyEvent } from './editorBuffer'
import { useNextTick } from './useNextTick'
import { useStableCallback } from './useStableCallback'
import { useStateRef } from './useStateRef'

export interface InlineTagOptions extends EditorBuffer {
  /** The available tags (only id + name are read). */
  tags: readonly { id: number; name: string }[]
  /** Fired after the body is mutated (so the shell can mark dirty). */
  onChange?: () => void
  /** Fired with the chosen tag name (so the shell can ensure the Tag exists). */
  onPick?: (name: string) => void
}

// Text immediately before the caret ending in an in-progress tag token.
const TOKEN_RE = /(?<![\w-])#([\w-]*)$/

function buildRows(query: string, pool: InlineTagOptions['tags']) {
  const q = query.trim().toLowerCase()
  const matched = (q ? pool.filter((t) => t.name.toLowerCase().includes(q)) : pool).slice(0, 8)
  const list = matched.map((t) => ({ id: t.id, name: t.name, create: false }))
  if (q && !matched.some((t) => t.name.toLowerCase() === q)) {
    list.push({ id: -1, name: query.trim(), create: true })
  }
  return list
}

export function useInlineTags(opts: InlineTagOptions) {
  const { body, setBody, textarea, tags } = opts
  const [active, setActive, activeRef] = useStateRef(false)
  const [query, setQuery, queryRef] = useStateRef('')
  const start = useRef(0) // index of the '#'
  const [activeIndex, setActiveIndex, activeIndexRef] = useStateRef(0)
  const [coords, setCoords] = useStateRef({ x: 0, y: 0 })
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const nextTick = useNextTick()

  const rows = useMemo(() => buildRows(query, tags), [query, tags])
  /** `rows` for the query as of now, which may not be rendered yet. */
  const currentRows = () => buildRows(queryRef.current, tags)

  function recompute() {
    const el = textarea.current
    if (!el) return close()
    const pos = el.selectionStart
    const m = body.current.slice(0, pos).match(TOKEN_RE)
    if (!m) return close()
    if (!activeRef.current) {
      setActive(true)
      setActiveIndex(0)
    }
    start.current = m.index ?? 0
    setQuery(m[1])
    setActiveIndex((i) => Math.min(i, Math.max(0, currentRows().length - 1)))
    setCoords(getCaretCoordinates(el, pos))
  }

  const onInput = useStableCallback(() => {
    clearTimeout(closeTimer.current)
    recompute()
  })

  /** @returns true if the key was consumed (popover nav/commit/escape). */
  const onKeydown = useStableCallback((e: EditorKeyEvent): boolean => {
    if (!activeRef.current) return false
    const list = currentRows()
    const consume = () => {
      e.preventDefault()
      e.stopPropagation()
      return true
    }
    if (e.key === 'ArrowDown') {
      setActiveIndex((i) => Math.min(i + 1, list.length - 1))
      return consume()
    }
    if (e.key === 'ArrowUp') {
      setActiveIndex((i) => Math.max(i - 1, 0))
      return consume()
    }
    if (e.key === 'Enter') {
      const row = list[activeIndexRef.current]
      commit(row ? row.name : queryRef.current.trim())
      return consume()
    }
    if (e.key === 'Escape') {
      close()
      return consume()
    }
    return false
  })

  function commit(name: string) {
    const cleaned = name.trim().replace(/^#/, '')
    if (!cleaned) return close()
    const el = textarea.current
    const end = el ? el.selectionStart : body.current.length
    const repl = '#' + cleaned
    setBody(body.current.slice(0, start.current) + repl + body.current.slice(end))
    opts.onChange?.()
    close()
    opts.onPick?.(cleaned)
    if (el) {
      nextTick(() => {
        el.focus()
        el.selectionStart = el.selectionEnd = start.current + repl.length
      })
    }
  }

  const pick = useStableCallback((name: string) => {
    clearTimeout(closeTimer.current)
    commit(name)
  })

  const close = useStableCallback(() => {
    setActive(false)
    setQuery('')
    setActiveIndex(0)
  })

  /** Call on textarea blur — delayed so a popover click lands first. */
  const scheduleClose = useStableCallback(() => {
    closeTimer.current = setTimeout(close, 150)
  })

  return { active, query, rows, activeIndex, coords, onInput, onKeydown, pick, close, scheduleClose }
}
