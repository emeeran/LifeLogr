/**
 * useInlineWikiLinks — `[[`-triggered note-link autocomplete for the notes
 * editor (the `#` tag popover's sibling; same keyboard contract).
 *
 * Typing `[[` opens a list of note titles filtered by the text after it;
 * picking one rewrites the in-progress `[[query` into `[[Title]]`. An
 * unmatched query offers a "link to new note" row — the link is written and
 * the note is created on demand when the link is first followed.
 */
import { useMemo, useRef } from 'react'
import { getCaretCoordinates } from '../utils/caretCoords'
import { wikiLinkQueryAt } from '../utils/noteMarkdown'
import type { EditorBuffer, EditorKeyEvent } from './editorBuffer'
import { useNextTick } from './useNextTick'
import { useStableCallback } from './useStableCallback'
import { useStateRef } from './useStateRef'

export interface InlineWikiLinkOptions extends EditorBuffer {
  /** Candidate notes (the current note excluded by the caller). */
  notes: readonly { id: number; title: string | null }[]
  onChange?: () => void
}

function buildRows(query: string, notes: InlineWikiLinkOptions['notes']) {
  const q = query.trim().toLowerCase()
  const titled = notes.filter((n) => n.title?.trim())
  const scored = titled
    .map((n) => {
      const t = n.title!.trim()
      const lower = t.toLowerCase()
      const rank = !q ? 1 : lower.startsWith(q) ? 0 : lower.includes(q) ? 1 : -1
      return { id: n.id, name: t, rank }
    })
    .filter((r) => r.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    .slice(0, 8)
  const list = scored.map((r) => ({ id: r.id, name: r.name, create: false }))
  if (q && !titled.some((n) => n.title!.trim().toLowerCase() === q)) {
    list.push({ id: -1, name: query.trim(), create: true })
  }
  return list
}

const NO_ROWS: ReturnType<typeof buildRows> = []

export function useInlineWikiLinks(opts: InlineWikiLinkOptions) {
  const { body, setBody, textarea, notes } = opts
  const [active, setActive, activeRef] = useStateRef(false)
  const [query, setQuery, queryRef] = useStateRef('')
  const start = useRef(0)
  const [activeIndex, setActiveIndex, activeIndexRef] = useStateRef(0)
  const [coords, setCoords] = useStateRef({ x: 0, y: 0 })
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const nextTick = useNextTick()

  // Sorting every title is only worth it while the popover shows.
  const rows = useMemo(
    () => (active ? buildRows(query, notes) : NO_ROWS),
    [active, query, notes],
  )
  /** `rows` for the query as of now, which may not be rendered yet. */
  const currentRows = () => buildRows(queryRef.current, notes)

  function recompute() {
    const el = textarea.current
    if (!el) return close()
    const pos = el.selectionStart
    const hit = wikiLinkQueryAt(body.current, pos)
    if (!hit) return close()
    if (!activeRef.current) {
      setActive(true)
      setActiveIndex(0)
    }
    start.current = hit.start
    setQuery(hit.query)
    setActiveIndex((i) => Math.min(i, Math.max(0, currentRows().length - 1)))
    setCoords(getCaretCoordinates(el, pos))
  }

  const onInput = useStableCallback(() => {
    clearTimeout(closeTimer.current)
    recompute()
  })

  /** @returns true if the key was consumed. */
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
    if (e.key === 'Enter' || e.key === 'Tab') {
      const row = list[activeIndexRef.current]
      if (!row) return false
      commit(row.name)
      return consume()
    }
    if (e.key === 'Escape') {
      close()
      return consume()
    }
    return false
  })

  function commit(title: string) {
    const name = title.trim()
    if (!name) return close()
    const el = textarea.current
    let end = el ? el.selectionStart : body.current.length
    // Swallow an already-typed closing `]]` right after the caret.
    if (body.current.slice(end, end + 2) === ']]') end += 2
    const repl = `[[${name}]]`
    setBody(body.current.slice(0, start.current) + repl + body.current.slice(end))
    opts.onChange?.()
    const caret = start.current + repl.length
    close()
    if (el) {
      nextTick(() => {
        el.focus()
        el.selectionStart = el.selectionEnd = caret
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

  const scheduleClose = useStableCallback(() => {
    closeTimer.current = setTimeout(close, 150)
  })

  return { active, rows, activeIndex, coords, onInput, onKeydown, pick, close, scheduleClose }
}
