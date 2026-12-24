/**
 * useInlineWikiLinks — `[[`-triggered note-link autocomplete for the notes
 * editor (the `#` tag popover's sibling; same keyboard contract).
 *
 * Typing `[[` opens a list of note titles filtered by the text after it;
 * picking one rewrites the in-progress `[[query` into `[[Title]]`. An
 * unmatched query offers a "link to new note" row — the link is written and
 * the note is created on demand when the link is first followed.
 */
import { computed, nextTick, ref, type Ref } from 'vue'
import { getCaretCoordinates } from '../utils/caretCoords'
import { wikiLinkQueryAt } from '../utils/noteMarkdown'

export interface InlineWikiLinkOptions {
  body: Ref<string>
  textarea: Ref<HTMLTextAreaElement | null>
  /** Candidate notes (the current note excluded by the caller). */
  notes: Readonly<{ value: { id: number; title: string | null }[] }>
  onChange?: () => void
}

export function useInlineWikiLinks(opts: InlineWikiLinkOptions) {
  const active = ref(false)
  const query = ref('')
  const start = ref(0)
  const activeIndex = ref(0)
  const coords = ref({ x: 0, y: 0 })
  let closeTimer: ReturnType<typeof setTimeout> | null = null

  const rows = computed(() => {
    const q = query.value.trim().toLowerCase()
    const titled = opts.notes.value.filter((n) => n.title?.trim())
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
      list.push({ id: -1, name: query.value.trim(), create: true })
    }
    return list
  })

  function recompute() {
    const el = opts.textarea.value
    if (!el) return close()
    const pos = el.selectionStart
    const hit = wikiLinkQueryAt(opts.body.value, pos)
    if (!hit) return close()
    if (!active.value) {
      active.value = true
      activeIndex.value = 0
    }
    start.value = hit.start
    query.value = hit.query
    activeIndex.value = Math.min(activeIndex.value, Math.max(0, rows.value.length - 1))
    coords.value = getCaretCoordinates(el, pos)
  }

  function onInput() {
    if (closeTimer) {
      clearTimeout(closeTimer)
      closeTimer = null
    }
    recompute()
  }

  /** @returns true if the key was consumed. */
  function onKeydown(e: KeyboardEvent): boolean {
    if (!active.value) return false
    const n = rows.value.length
    const consume = () => {
      e.preventDefault()
      e.stopPropagation()
      return true
    }
    if (e.key === 'ArrowDown') {
      activeIndex.value = Math.min(activeIndex.value + 1, n - 1)
      return consume()
    }
    if (e.key === 'ArrowUp') {
      activeIndex.value = Math.max(activeIndex.value - 1, 0)
      return consume()
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      const row = rows.value[activeIndex.value]
      if (!row) return false
      commit(row.name)
      return consume()
    }
    if (e.key === 'Escape') {
      close()
      return consume()
    }
    return false
  }

  function commit(title: string) {
    const name = title.trim()
    if (!name) return close()
    const el = opts.textarea.value
    let end = el ? el.selectionStart : opts.body.value.length
    // Swallow an already-typed closing `]]` right after the caret.
    if (opts.body.value.slice(end, end + 2) === ']]') end += 2
    const repl = `[[${name}]]`
    opts.body.value =
      opts.body.value.slice(0, start.value) + repl + opts.body.value.slice(end)
    opts.onChange?.()
    const caret = start.value + repl.length
    close()
    if (el) {
      nextTick(() => {
        el.focus()
        el.selectionStart = el.selectionEnd = caret
      })
    }
  }

  function pick(name: string) {
    if (closeTimer) {
      clearTimeout(closeTimer)
      closeTimer = null
    }
    commit(name)
  }

  function close() {
    active.value = false
    query.value = ''
    activeIndex.value = 0
  }

  function scheduleClose() {
    closeTimer = setTimeout(close, 150)
  }

  return { active, rows, activeIndex, coords, onInput, onKeydown, pick, close, scheduleClose }
}
