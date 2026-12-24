import { StrictMode, useLayoutEffect, useRef } from 'react'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { act, createEvent, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useDraftRecovery, type NoteDraft } from '../../composables/useDraftRecovery'
import { useDragDrop } from '../../composables/useDragDrop'
import { useInlineTags } from '../../composables/useInlineTags'
import { useInlineWikiLinks } from '../../composables/useInlineWikiLinks'
import { useMarkdownPreview } from '../../composables/useMarkdownPreview'
import { usePasteMedia } from '../../composables/usePasteMedia'
import { useResizableMedia } from '../../composables/useResizableMedia'
import { useRichTextEditor } from '../../composables/useRichTextEditor'
import { useStateRef } from '../../composables/useStateRef'
import EditorContextMenu, { type EditorContextMenuProps } from './EditorContextMenu'
import TagAutocomplete from './TagAutocomplete'

/**
 * The hooks wired the way EntryEditor and NoteEditor wire them: one controlled
 * <textarea> in StrictMode. React resets the caret when a controlled value
 * changes, so caret placement can only be checked here.
 */
const TAGS = [
  { id: 1, name: 'holiday' },
  { id: 2, name: 'home' },
  { id: 3, name: 'work' },
]
const NOTES = [
  { id: 1, title: 'Shopping' },
  { id: 2, title: 'My shoes' },
  { id: 3, title: null },
]

function Shell({
  initial = '',
  preview = false,
  onSave,
  onPick,
}: {
  initial?: string
  preview?: boolean
  onSave?: () => void
  onPick?: (name: string) => void
}) {
  const [body, setBody, bodyRef] = useStateRef(initial)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const buffer = { body: bodyRef, setBody, textarea }
  const core = useRichTextEditor({ ...buffer, onSave })
  const tags = useInlineTags({ ...buffer, tags: TAGS, onPick })
  const wiki = useInlineWikiLinks({ ...buffer, notes: NOTES })
  const { renderedPreview, previewHtml } = useMarkdownPreview(body, preview)
  const previewEl = useRef<HTMLDivElement>(null)
  const { wrapResizableMedia } = useResizableMedia({ storageKey: 'test-core-media' })
  useLayoutEffect(() => {
    if (preview) wrapResizableMedia(previewEl.current)
  }, [renderedPreview, preview, wrapResizableMedia])
  return (
    <>
      <textarea
        ref={textarea}
        value={body}
        onChange={(e) => {
          setBody(e.target.value)
          core.onInput()
          tags.onInput()
          wiki.onInput()
        }}
        onKeyDown={core.onTextareaKeydown}
        onKeyDownCapture={(e) => {
          if (wiki.onKeydown(e) || tags.onKeydown(e)) return
          core.onShortcutKeydown(e)
        }}
      />
      <button onClick={core.actions.bold}>bold</button>
      <button onClick={core.actions.h4}>h4</button>
      <button onClick={core.actions.paragraph}>paragraph</button>
      <button onClick={() => core.insertTable()}>table</button>
      <output>{[...core.activeFormats].join(',')}</output>
      <div ref={previewEl} data-testid="preview" dangerouslySetInnerHTML={previewHtml} />
      {tags.active && (
        <TagAutocomplete
          rows={tags.rows}
          activeIndex={tags.activeIndex}
          coords={tags.coords}
          onPick={tags.pick}
        />
      )}
      {wiki.active && (
        <TagAutocomplete
          kind="note"
          rows={wiki.rows}
          activeIndex={wiki.activeIndex}
          coords={wiki.coords}
          onPick={wiki.pick}
        />
      )}
    </>
  )
}

function mountShell(props: Parameters<typeof Shell>[0] = {}) {
  const ui = (p: typeof props) => (
    <StrictMode>
      <Shell {...p} />
    </StrictMode>
  )
  const view = render(ui(props))
  const el = view.container.querySelector('textarea')!
  return {
    el,
    container: view.container,
    update: (p: typeof props) => view.rerender(ui({ ...props, ...p })),
    /** Caret at the end of `text`, like typing up to there. */
    type(text: string) {
      el.focus()
      fireEvent.change(el, { target: { value: text } })
    },
    select(start: number, end = start) {
      el.focus()
      el.setSelectionRange(start, end)
    },
    caret: () => [el.selectionStart, el.selectionEnd],
    /** The popover's labels; the active one is starred. */
    rows: () =>
      [...view.container.querySelectorAll('.tag-ac-item')].map(
        (b) => (b.classList.contains('active') ? '*' : '') + b.textContent,
      ),
  }
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.useRealTimers())

describe('caret placement in a controlled textarea', () => {
  it('keeps the wrapped text selected', () => {
    const s = mountShell({ initial: 'hello world' })
    s.select(0, 5)
    fireEvent.click(screen.getByText('bold'))
    expect(s.el.value).toBe('**hello** world')
    expect(s.caret()).toEqual([2, 7])
  })

  it('puts the caret after the marker a list line continues with', () => {
    const s = mountShell({ initial: '1. one\ntail' })
    s.select(6)
    fireEvent.keyDown(s.el, { key: 'Enter' })
    expect(s.el.value).toBe('1. one\n2. \ntail')
    expect(s.caret()).toEqual([10, 10])
  })

  it('indents and outdents in place', () => {
    const s = mountShell({ initial: 'ab\ncd' })
    s.select(0)
    fireEvent.keyDown(s.el, { key: 'Tab' })
    expect([s.el.value, s.caret()]).toEqual(['  ab\ncd', [2, 2]])
    fireEvent.keyDown(s.el, { key: 'Tab', shiftKey: true })
    expect([s.el.value, s.caret()]).toEqual(['ab\ncd', [0, 0]])
  })

  it('h4 and paragraph complete the heading set', () => {
    const s = mountShell({ initial: 'one\ntwo\nthree' })
    s.select(5)
    fireEvent.click(screen.getByText('h4'))
    expect([s.el.value, s.caret()]).toEqual(['one\n#### two\nthree', [10, 10]])
    fireEvent.click(screen.getByText('paragraph'))
    expect([s.el.value, s.caret()]).toEqual(['one\ntwo\nthree', [5, 5]])
  })

  it('lights the active formats, throttled, after an edit', () => {
    vi.useFakeTimers()
    const s = mountShell()
    s.type('# a')
    expect(s.container.querySelector('output')!.textContent).toBe('h1')
    s.type('- a')
    expect(s.container.querySelector('output')!.textContent).toBe('h1')
    act(() => vi.advanceTimersByTime(200))
    expect(s.container.querySelector('output')!.textContent).toBe('ul')
  })

  it('Ctrl+S reaches the shell', () => {
    const onSave = vi.fn()
    const s = mountShell({ onSave })
    fireEvent.keyDown(s.el, { key: 's', ctrlKey: true })
    expect(onSave).toHaveBeenCalledTimes(1)
  })
})

describe('#tag and [[link]] popovers', () => {
  it('filters, navigates and commits a tag without leaking the key', () => {
    const onPick = vi.fn()
    const s = mountShell({ onPick })
    s.type('- see #ho')
    expect(s.rows()).toEqual(['*#holiday', '#home', '+#ho'])
    fireEvent.keyDown(s.el, { key: 'ArrowDown' })
    expect(s.rows()).toEqual(['#holiday', '*#home', '+#ho'])
    fireEvent.keyDown(s.el, { key: 'Enter' })
    // The list-continuation handler did not also see the Enter.
    expect(s.el.value).toBe('- see #home')
    expect(s.caret()).toEqual([11, 11])
    expect(onPick).toHaveBeenCalledWith('home')
    expect(s.rows()).toEqual([])
  })

  it('Escape closes the popover; clicking a row picks it', () => {
    const s = mountShell()
    s.type('#wo')
    fireEvent.keyDown(s.el, { key: 'Escape' })
    expect(s.rows()).toEqual([])
    s.type('#wor')
    const row = s.container.querySelector('.tag-ac-item')!
    const down = createEvent.mouseDown(row)
    fireEvent(row, down)
    expect(down.defaultPrevented).toBe(true)
    expect(s.el.value).toBe('#work')
  })

  it('ranks notes by prefix, offers a new note, and writes [[Title]]', () => {
    const s = mountShell()
    s.type('[[sho')
    expect(s.rows()).toEqual(['*Shopping', 'My shoes', '+New note “sho”'])
    expect(s.container.querySelector('.tag-ac-item.create')!.getAttribute('title')).toBe(
      'Link to new note “sho”',
    )
    fireEvent.keyDown(s.el, { key: 'Tab' })
    expect(s.el.value).toBe('[[Shopping]]')
    expect(s.caret()).toEqual([12, 12])
  })
})

describe('useMarkdownPreview', () => {
  it('renders at once on mount and on open, and debounces edits', () => {
    vi.useFakeTimers()
    const { result, rerender } = renderHook(
      ({ body, active }) => useMarkdownPreview(body, active),
      { initialProps: { body: '**a**', active: true } },
    )
    expect(result.current.renderedPreview).toContain('<strong>a</strong>')
    rerender({ body: '**b**', active: true })
    expect(result.current.renderedPreview).toContain('<strong>a</strong>')
    act(() => vi.advanceTimersByTime(300))
    expect(result.current.renderedPreview).toContain('<strong>b</strong>')

    rerender({ body: '**c**', active: false })
    act(() => vi.advanceTimersByTime(300))
    expect(result.current.renderedPreview).toContain('<strong>b</strong>')
    rerender({ body: '**c**', active: true })
    expect(result.current.renderedPreview).toContain('<strong>c</strong>')
  })

  it('keeps the resize wraps when the shell re-renders', () => {
    const s = mountShell({ initial: '![x](/api/v1/media/1/file)', preview: true })
    const wrap = s.container.querySelector('.rmedia')
    expect(wrap).not.toBeNull()
    s.update({ onSave: () => {} })
    expect(s.container.querySelector('.rmedia')).toBe(wrap)
    s.update({ preview: false })
    s.update({ preview: true })
    expect(s.container.querySelectorAll('.rmedia')).toHaveLength(1)
  })
})

describe('useDraftRecovery', () => {
  const KEY = 'lifelogr-note-drafts'
  const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, NoteDraft>
  const seed = (body: string) =>
    localStorage.setItem(
      KEY,
      JSON.stringify({ '1:main': { noteId: 1, pageId: null, title: 't', body, savedAt: Date.now() } }),
    )

  function mountDrafts(opts: { encrypted?: boolean } = {}) {
    const applyDraft = vi.fn()
    const view = renderHook(
      ({ body }) =>
        useDraftRecovery({
          noteId: () => 1,
          pageId: () => null,
          title: () => 't',
          body: () => body,
          savedTitle: () => 't',
          savedBody: () => 'saved',
          encrypted: () => opts.encrypted ?? false,
          applyDraft,
        }),
      { initialProps: { body: 'saved' }, wrapper: StrictMode },
    )
    return { ...view, applyDraft }
  }

  beforeEach(() => vi.useFakeTimers())

  it('mirrors edits after 1s, and at least every 3s while typing', () => {
    const { rerender } = mountDrafts()
    rerender({ body: 'x' })
    act(() => vi.advanceTimersByTime(999))
    expect(stored()).toEqual({})
    act(() => vi.advanceTimersByTime(1))
    expect(stored()['1:main'].body).toBe('x')

    for (let i = 1; i <= 6; i++) {
      rerender({ body: 'x' + i })
      act(() => vi.advanceTimersByTime(500))
    }
    expect(stored()['1:main'].body).toBe('x6')
    rerender({ body: 'saved' }) // undone → the mirror is obsolete
    act(() => vi.advanceTimersByTime(1000))
    expect(stored()).toEqual({})
  })

  it('writes the last edit on unmount', () => {
    const { rerender, unmount } = mountDrafts()
    rerender({ body: 'last words' })
    unmount()
    expect(stored()['1:main'].body).toBe('last words')
  })

  it('offers a stored draft that differs, and restores or discards it', () => {
    seed('lost work')
    const first = mountDrafts()
    expect(first.result.current.pendingDraft?.body).toBe('lost work')
    act(() => first.result.current.restore())
    expect(first.applyDraft).toHaveBeenCalledWith(expect.objectContaining({ body: 'lost work' }))
    expect(first.result.current.pendingDraft).toBeNull()
    expect(stored()).toEqual({})
    first.unmount()

    seed('lost work')
    const second = mountDrafts()
    act(() => second.result.current.discard())
    expect(second.applyDraft).not.toHaveBeenCalled()
    expect(stored()).toEqual({})
    second.unmount()

    seed('saved')
    expect(mountDrafts().result.current.pendingDraft).toBeNull()
  })

  it('never keeps a draft of an encrypted note', () => {
    seed('plaintext')
    const { result, rerender, unmount } = mountDrafts({ encrypted: true })
    expect(result.current.pendingDraft).toBeNull()
    expect(stored()).toEqual({})
    rerender({ body: 'secret' })
    act(() => vi.advanceTimersByTime(3000))
    unmount()
    expect(stored()).toEqual({})
  })
})

describe('useDragDrop and usePasteMedia', () => {
  it('survives crossing child elements and filters the dropped files', () => {
    const { result } = renderHook(() => useDragDrop())
    const ok = new File(['x'], 'a.png', { type: 'image/png' })
    const bad = new File(['x'], 'a.exe', { type: 'application/x-msdownload' })
    const event = () =>
      ({
        preventDefault: vi.fn(),
        dataTransfer: { types: ['Files'], files: [ok, bad], dropEffect: '' },
      }) as unknown as DragEvent
    act(() => result.current.handlers.onDragenter(event()))
    act(() => result.current.handlers.onDragenter(event()))
    act(() => result.current.handlers.onDragleave(event()))
    expect(result.current.isDragging).toBe(true)
    let dropped: File[] | undefined
    act(() => {
      dropped = result.current.handlers.onDrop(event())
    })
    expect(dropped).toEqual([ok])
    expect(result.current.isDragging).toBe(false)
  })

  function paste(data: { files?: File[]; 'text/plain'?: string; 'text/html'?: string }) {
    const uploadMedia = vi.fn(async () => {})
    const applyText = vi.fn()
    const { result } = renderHook(() => usePasteMedia({ uploadMedia, applyText }))
    const preventDefault = vi.fn()
    const clipboardData = {
      items: (data.files ?? []).map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
      getData: (type: 'text/plain' | 'text/html') => data[type] ?? '',
    } as unknown as DataTransfer
    void result.current.onPaste({ clipboardData, preventDefault })
    return { uploadMedia, applyText, preventDefault }
  }

  it('uploads pasted media', () => {
    const f = new File(['x'], 'p.png', { type: 'image/png' })
    const s = paste({ files: [f] })
    expect(s.uploadMedia).toHaveBeenCalledWith(f)
    expect(s.preventDefault).toHaveBeenCalled()
  })

  it('turns tables into markdown and leaves prose to the browser', () => {
    const table = '\n| a | b |\n| --- | --- |\n| 1 | 2 |\n'
    expect(paste({ 'text/plain': 'a\tb\n1\t2' }).applyText).toHaveBeenCalledWith(table)
    expect(
      paste({
        'text/html': '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>',
      }).applyText,
    ).toHaveBeenCalledWith(table)
    const prose = paste({ 'text/plain': 'just text' })
    expect(prose.applyText).not.toHaveBeenCalled()
    expect(prose.preventDefault).not.toHaveBeenCalled()
  })
})

describe('EditorContextMenu', () => {
  function mountMenu(props: Partial<EditorContextMenuProps> = {}) {
    const base: EditorContextMenuProps = {
      visible: true,
      position: { x: 100, y: 50 },
      aiLoading: false,
      aiResult: null,
      aiResultMode: null,
      aiParamValue: '',
      selectedText: 'text',
      ...props,
    }
    const view = render(<EditorContextMenu {...base} />)
    return {
      container: view.container,
      update: (p: Partial<EditorContextMenuProps>) =>
        view.rerender(<EditorContextMenu {...base} {...p} />),
    }
  }

  it('runs an action, closes, and keeps the click from the page', () => {
    const calls: string[] = []
    const onPageClick = vi.fn()
    document.addEventListener('click', onPageClick)
    mountMenu({ onCut: () => calls.push('cut'), onClose: () => calls.push('close') })
    fireEvent.click(screen.getByRole('button', { name: 'Cut' }))
    document.removeEventListener('click', onPageClick)
    expect(calls).toEqual(['cut', 'close'])
    expect(onPageClick).not.toHaveBeenCalled()
  })

  it('opens the AI submenu on hover and runs a tool', () => {
    const onRunAiTool = vi.fn()
    mountMenu({ onRunAiTool })
    expect(screen.queryByText('Translate')).toBeNull()
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'AI Tools' }))
    fireEvent.click(screen.getByRole('button', { name: 'Translate' }))
    expect(onRunAiTool).toHaveBeenCalledWith('translate')
    expect(screen.queryByText('Translate')).toBeNull()
  })

  it('hides the encrypt and AI items on request, and names the encrypt item', () => {
    const s = mountMenu({ enableEncrypt: false, enableAi: false })
    expect(screen.queryByText(/Encrypt/)).toBeNull()
    expect(screen.queryByText(/AI Tools/)).toBeNull()
    s.update({ enableEncrypt: true, selectedText: '<!--ENC{"a":1}-->' })
    expect(screen.getByRole('button', { name: 'Decrypt Selection' })).toBeTruthy()
  })

  it('shows progress, then the result panel, which can be dragged', () => {
    const onApplyToolParam = vi.fn()
    const s = mountMenu({ visible: false, onApplyToolParam })
    s.update({
      aiLoading: true,
      aiResultMode: 'rewrite',
      aiTruncation: { sent: 4000, total: 5000 },
      visible: false,
    })
    expect(s.container.textContent).toContain('Rewrite Running...')
    expect(s.container.textContent).toContain('5,000 chars selected — first 4,000 sent')
    s.update({ visible: false, aiResult: 'Better', aiResultMode: 'rewrite', aiParamValue: 'polish' })
    const panel = s.container.querySelector<HTMLElement>('.fixed')!
    expect(panel.textContent).toContain('Rewrite Result')
    expect([panel.style.left, panel.style.top]).toEqual(['100px', '50px'])
    fireEvent.click(screen.getByRole('button', { name: 'formal' }))
    expect(onApplyToolParam).toHaveBeenCalledWith('formal')

    fireEvent.mouseDown(panel.querySelector('.cursor-grab')!, { clientX: 110, clientY: 60 })
    fireEvent.mouseMove(window, { clientX: 210, clientY: 160 })
    fireEvent.mouseUp(window)
    fireEvent.mouseMove(window, { clientX: 300, clientY: 300 })
    expect([panel.style.left, panel.style.top]).toEqual(['200px', '150px'])
  })
})
