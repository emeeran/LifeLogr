/**
 * useRichTextEditor — the shared editing core for the journal (EntryEditor) and
 * notes (NoteEditor) editors.
 *
 * Both editors are the same model: a <textarea> bound to a markdown string, with
 * cursor-selection caching and wrap/prepend/insert string-manipulation
 * formatting. This hook owns that engine — selection, formatting actions,
 * active-format detection, undo/redo history, find/replace, AI tools, and
 * keyboard shortcuts — so the two editor shells stay thin.
 *
 * The SHELL owns the `body` state and the `textarea` ref (see editorBuffer.ts).
 * The core only calls `setBody`. Autosave stays shell-owned (save targets
 * differ); the core fires `onChange` after any mutation the shell should treat
 * as dirty, and `onSave` on Ctrl+S.
 *
 * Every returned function is created once and reads refs, so it is stable,
 * safe after an await, and (for the getters) callable during render.
 */
import { useEffect, useRef, useState } from 'react'
import type { EditorBuffer, EditorKeyEvent } from './editorBuffer'
import { useAiTools } from './useAiTools'
import { useEditorHistory } from './useEditorHistory'
import { useFindReplace } from './useFindReplace'
import { useNextTick } from './useNextTick'
import { useStableCallback } from './useStableCallback'
import { useUnmounted } from './useMounted'

export interface RichTextEditorOptions extends EditorBuffer {
  /** Fired after any edit mutation (input, formatting, AI) so the shell can
   *  mark dirty + autosave. NOT fired on programmatic body loads or by
   *  find/replace. */
  onChange?: () => void
  /** Ctrl+S handler (the shell's save). */
  onSave?: () => void
}

const FORMATS_THROTTLE_MS = 200

const sameSet = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((x) => b.has(x))

export function useRichTextEditor(opts: RichTextEditorOptions) {
  const onChange = useStableCallback(() => opts.onChange?.())
  const onSave = useStableCallback(() => opts.onSave?.())
  const nextTick = useNextTick()

  // ── History + find/replace ──
  const history = useEditorHistory(opts)
  const find = useFindReplace(opts, history.pushHistory)

  // ── Cached selection (preserved when the editor loses focus) ──
  const cachedSelStart = useRef(0)
  const cachedSelEnd = useRef(0)
  const [activeFormats, setFormats] = useState<Set<string>>(() => new Set())

  const [engine] = useState(() => {
    const { body, setBody, textarea } = opts
    const { pushHistory, doUndo, doRedo } = history
    const { setShowFind, showFindRef, findQueryRef, jumpToMatch } = find
    const setActiveFormats = (next: Set<string>) =>
      setFormats((prev) => (sameSet(prev, next) ? prev : next))
    let selCacheTimer: ReturnType<typeof setTimeout> | null = null

    function cacheSelection() {
      const el = textarea.current
      if (el) {
        cachedSelStart.current = el.selectionStart
        cachedSelEnd.current = el.selectionEnd
      }
    }
    function startSelCache() {
      // Cache on blur with a short delay so click handlers in drawers/menus can
      // still read the selection.
      selCacheTimer = setTimeout(cacheSelection, 0)
    }
    function clearSelCache() {
      if (selCacheTimer) {
        clearTimeout(selCacheTimer)
        selCacheTimer = null
      }
      cacheSelection() // cache immediately on focus too
    }

    // ── Selection access ──
    function getSelectionRaw(): string {
      const el = textarea.current
      if (!el) return ''
      const focused = document.activeElement === el
      const start = focused ? el.selectionStart : cachedSelStart.current
      const end = focused ? el.selectionEnd : cachedSelEnd.current
      return body.current.slice(start, end)
    }
    /** Trimmed selection — for AI empty-selection guards and display. */
    function getSelection(): string {
      return getSelectionRaw().trim()
    }
    function applyToSelection(newText: string) {
      const el = textarea.current
      if (!el) return
      const focused = document.activeElement === el
      const start = focused ? el.selectionStart : cachedSelStart.current
      const end = focused ? el.selectionEnd : cachedSelEnd.current
      setBody(body.current.slice(0, start) + newText + body.current.slice(end))
      pushHistory()
      onChange()
      nextTick(() => {
        el.focus()
        el.selectionStart = start
        el.selectionEnd = start + newText.length
      })
    }

    // ── Formatting primitives ──
    function wrap(before: string, after: string, placeholder = '') {
      const el = textarea.current
      if (!el) return
      const start = el.selectionStart
      const end = el.selectionEnd
      const selected = body.current.slice(start, end) || placeholder
      const replacement = before + selected + after
      setBody(
        body.current.slice(0, start) + replacement + body.current.slice(end),
      )
      pushHistory()
      onChange()
      nextTick(() => {
        el.focus()
        el.selectionStart = start + before.length
        el.selectionEnd = start + before.length + selected.length
      })
    }
    function prependLine(prefix: string) {
      const el = textarea.current
      if (!el) return
      const start = el.selectionStart
      const lineStart = body.current.lastIndexOf('\n', start - 1) + 1
      setBody(
        body.current.slice(0, lineStart) + prefix + body.current.slice(lineStart),
      )
      pushHistory()
      onChange()
      nextTick(() => {
        el.focus()
        el.selectionStart = el.selectionEnd = start + prefix.length
      })
    }
    /** Put the caret after the current selection. For inserts that may be
     *  followed by another one (several embeds in a row): `applyToSelection`
     *  leaves its text selected, so the next insert would replace it. */
    function collapseSelection() {
      nextTick(() => {
        const el = textarea.current
        if (!el) return
        el.selectionStart = el.selectionEnd
        cacheSelection()
      })
    }
    function insertAtCursor(text: string) {
      const el = textarea.current
      if (!el) return
      const start = el.selectionStart
      setBody(
        body.current.slice(0, start) + text + body.current.slice(el.selectionEnd),
      )
      pushHistory()
      onChange()
      nextTick(() => {
        el.focus()
        el.selectionStart = el.selectionEnd = start + text.length
      })
    }
    /** Markdown table. `insertTable()` → 2×2 template; notes' grid picker passes rows/cols. */
    function insertTable(rows = 2, cols = 2) {
      const header = '| ' + Array(cols).fill('Header').join(' | ') + ' |'
      const sep = '|' + Array(cols).fill('--------').join('|') + '|'
      const row = '| ' + Array(cols).fill('Cell').join('   | ') + '   |'
      insertAtCursor(
        '\n' +
          header +
          '\n' +
          sep +
          '\n' +
          (row + '\n').repeat(Math.max(1, rows)),
      )
    }
    /** Horizontal rule sized to the textarea's rendered content width. */
    function makeDivider(char = '*'): string {
      const el = textarea.current
      if (!el) return char.repeat(40)
      const style = window.getComputedStyle(el)
      const ruler = document.createElement('span')
      Object.assign(ruler.style, {
        position: 'absolute',
        visibility: 'hidden',
        whiteSpace: 'pre',
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
      })
      const SAMPLE = 40
      ruler.textContent = char.repeat(SAMPLE)
      document.body.appendChild(ruler)
      const unit =
        ruler.getBoundingClientRect().width / SAMPLE ||
        parseFloat(style.fontSize) ||
        8
      ruler.remove()
      const padding =
        parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      const usable = el.clientWidth - padding
      const count = Math.max(8, Math.floor((usable - 1) / unit))
      return char.repeat(count)
    }

    // ── Action registry (toolbar queries by id; superset of both editors) ──
    const actions: Record<string, () => void> = {
      bold: () => wrap('**', '**', 'bold text'),
      italic: () => wrap('*', '*', 'italic text'),
      strikethrough: () => wrap('~~', '~~', 'strikethrough'),
      code: () => wrap('`', '`', 'code'),
      codeBlock: () => wrap('\n```\n', '\n```\n', 'code block'),
      h1: () => prependLine('# '),
      h2: () => prependLine('## '),
      h3: () => prependLine('### '),
      ul: () => prependLine('- '),
      ol: () => prependLine('1. '),
      checklist: () => prependLine('- [ ] '),
      quote: () => prependLine('> '),
      link: () => wrap('[', '](url)', 'link text'),
      image: () => wrap('![', '](url)', 'alt text'),
      hr: () => insertAtCursor('\n\n' + makeDivider() + '\n\n'),
      table: () => insertTable(),
      highlight: () => wrap('<mark>', '</mark>', 'highlighted text'),
      alignLeft: () =>
        wrap('<div style="text-align: left">\n', '\n</div>', 'left aligned text'),
      alignCenter: () =>
        wrap('<div style="text-align: center">\n', '\n</div>', 'centered text'),
      alignRight: () =>
        wrap(
          '<div style="text-align: right">\n',
          '\n</div>',
          'right aligned text',
        ),
      alignJustify: () =>
        wrap('<div style="text-align: justify">\n', '\n</div>', 'justified text'),
      // Spec §9 ED1: one heading set (H1–H4 + paragraph) in both editors.
      h4: () => prependLine('#### '),
      paragraph: () => {
        const el = textarea.current
        if (!el) return
        const pos = el.selectionStart
        const lineStart = body.current.lastIndexOf('\n', pos - 1) + 1
        const nl = body.current.indexOf('\n', pos)
        const lineEnd = nl < 0 ? body.current.length : nl
        const old = body.current.slice(lineStart, lineEnd)
        const next = old.replace(/^\s{0,3}#{1,6}\s+/, '')
        if (next === old) return // already a paragraph line
        setBody(body.current.slice(0, lineStart) + next + body.current.slice(lineEnd))
        onInput()
        nextTick(() => {
          el.focus()
          el.selectionStart = el.selectionEnd = Math.max(
            lineStart,
            pos - (old.length - next.length),
          )
        })
      },
      undo: doUndo,
      redo: doRedo,
    }

    // ── Active-format detection (throttled) ──
    function computeFormats() {
      const el = textarea.current
      if (!el) {
        setActiveFormats(new Set<string>())
        return
      }
      const pos = el.selectionStart
      const lineStart = body.current.lastIndexOf('\n', pos - 1) + 1
      const currentLine = body.current.slice(lineStart, pos)
      const s = new Set<string>()
      if (currentLine.startsWith('# ')) s.add('h1')
      if (currentLine.startsWith('## ')) s.add('h2')
      if (currentLine.startsWith('### ')) s.add('h3')
      if (
        currentLine.startsWith('- ') ||
        currentLine.startsWith('* ') ||
        currentLine.startsWith('+ ')
      )
        s.add('ul')
      if (/^\d+\.\s/.test(currentLine)) s.add('ol')
      if (currentLine.startsWith('> ')) s.add('quote')
      if (currentLine.startsWith('- [ ] ') || currentLine.startsWith('- [x] '))
        s.add('checklist')

      const before = body.current.slice(Math.max(0, pos - 20), pos)
      const after = body.current.slice(pos, pos + 20)
      const full = body.current.slice(Math.max(0, pos - 40), pos + 40)
      if (
        (before.endsWith('**') && after.startsWith('**')) ||
        (before.endsWith('**') && body.current.slice(pos).startsWith('**'))
      )
        s.add('bold')
      if (
        (before.endsWith('*') &&
          !before.endsWith('**') &&
          after.startsWith('*')) ||
        (before.endsWith('*') &&
          !before.endsWith('**') &&
          body.current.slice(pos).startsWith('*'))
      )
        s.add('italic')
      if (full.includes('<mark>') && full.includes('</mark>')) s.add('highlight')
      if (full.includes('text-align: left')) s.add('alignLeft')
      if (full.includes('text-align: center')) s.add('alignCenter')
      if (full.includes('text-align: right')) s.add('alignRight')
      if (full.includes('text-align: justify')) s.add('alignJustify')
      setActiveFormats(s)
    }

    // ── Keyboard: auto-indent + tab (textarea @keydown) ──
    function onTextareaKeydown(e: EditorKeyEvent) {
      if (e.key === 'Enter') {
        const el = textarea.current
        if (!el) return
        const pos = el.selectionStart
        const lineStart = body.current.lastIndexOf('\n', pos - 1) + 1
        const currentLine = body.current.slice(lineStart, pos)
        const listMatch = currentLine.match(/^(\s*)([-*+]|\d+\.)\s/)
        const checkboxMatch = currentLine.match(/^(\s*)- \[[ x]\]\s/)
        if (listMatch || checkboxMatch) {
          e.preventDefault()
          const prefix = checkboxMatch
            ? checkboxMatch[1] + '- [ ] '
            : listMatch![0]
          if (
            currentLine.trim() === listMatch?.[0]?.trim() ||
            currentLine.trim() === checkboxMatch?.[0]?.trim()
          ) {
            setBody(body.current.slice(0, lineStart) + body.current.slice(pos))
            nextTick(() => {
              el.selectionStart = el.selectionEnd = lineStart
            })
            return
          }
          let newPrefix = prefix
          const numMatch = prefix.match(/^(\s*)(\d+)\.\s/)
          if (numMatch)
            newPrefix = numMatch[1] + (parseInt(numMatch[2]) + 1) + '. '
          setBody(
            body.current.slice(0, pos) + '\n' + newPrefix + body.current.slice(pos),
          )
          pushHistory()
          onChange()
          nextTick(() => {
            el.selectionStart = el.selectionEnd = pos + 1 + newPrefix.length
          })
          return
        }
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        // Guarded like the Enter branch above — a Tab before the textarea is
        // mounted (or after teardown) is a no-op, not a null deref.
        const el = textarea.current
        if (!el) return
        const pos = el.selectionStart
        if (e.shiftKey) {
          const lineStart = body.current.lastIndexOf('\n', pos - 1) + 1
          const lineContent = body.current.slice(lineStart)
          if (lineContent.startsWith('  ')) {
            setBody(body.current.slice(0, lineStart) + lineContent.slice(2))
            nextTick(() => {
              el.selectionStart = el.selectionEnd = Math.max(lineStart, pos - 2)
            })
          }
        } else {
          insertAtCursor('  ')
        }
      }
    }

    // ── Keyboard: shortcuts (textarea @keydown.capture) ──
    function onShortcutKeydown(e: EditorKeyEvent) {
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key === 'z' && !e.shiftKey) {
        e.preventDefault()
        doUndo()
        return
      }
      if (
        mod &&
        (e.key === 'y' || (e.key === 'z' && e.shiftKey) || e.key === 'Z')
      ) {
        e.preventDefault()
        doRedo()
        return
      }
      if (mod && e.key === 's') {
        e.preventDefault()
        onSave()
        return
      }
      if (mod && e.key === 'f') {
        e.preventDefault()
        setShowFind(true)
        return
      }
      if (e.key === 'Escape' && showFindRef.current) {
        setShowFind(false)
        return
      }
      if (e.key === 'Enter' && showFindRef.current && findQueryRef.current) {
        e.preventDefault()
        jumpToMatch(e.shiftKey ? -1 : 1)
        return
      }
      if (!mod) return
      const handlers: Record<string, () => void> = {
        b: actions.bold,
        i: actions.italic,
        k: actions.code,
        u: actions.strikethrough,
      }
      if (mod && e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        actions.hr()
        return
      }
      const handler = handlers[e.key.toLowerCase()]
      if (handler) {
        e.preventDefault()
        handler()
      }
    }

    // ── @input handler ──
    function onInput() {
      pushHistory()
      onChange()
    }

    return {
      cacheSelection,
      startSelCache,
      clearSelCache,
      getSelection,
      getSelectionRaw,
      applyToSelection,
      collapseSelection,
      wrap,
      prependLine,
      insertAtCursor,
      insertTable,
      makeDivider,
      actions,
      computeFormats,
      onTextareaKeydown,
      onShortcutKeydown,
      onInput,
    }
  })

  // Re-detect the active formats when the body changes, at most once per
  // interval plus a trailing run. The owner re-renders on every `setBody`, so
  // an effect without deps sees each change.
  const { body } = opts
  const { computeFormats } = engine
  const throttle = useRef({
    seen: body.current,
    last: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  })
  useEffect(() => {
    const t = throttle.current
    if (body.current === t.seen) return
    t.seen = body.current
    clearTimeout(t.timer)
    const run = () => {
      t.last = Date.now()
      computeFormats()
    }
    const wait = FORMATS_THROTTLE_MS - (Date.now() - t.last)
    if (wait <= 0) run()
    else t.timer = setTimeout(run, wait)
  })
  useUnmounted(() => clearTimeout(throttle.current.timer))

  // ── AI tools (selection-based context menu + drawer) ──
  const ai = useAiTools({
    ...opts,
    getSelection: engine.getSelection,
    applyToSelection: engine.applyToSelection,
    cachedSelStart,
    cachedSelEnd,
    pushHistory: history.pushHistory,
    markDirty: onChange,
  })

  return {
    cachedSelStart,
    cachedSelEnd,
    activeFormats,
    /** Run after the state set in this tick is in the DOM (caret work). */
    nextTick,
    ...engine,
    ...history,
    ...find,
    ...ai,
  }
}

/** The object the editor shells pass around. */
export type RichTextEditor = ReturnType<typeof useRichTextEditor>
