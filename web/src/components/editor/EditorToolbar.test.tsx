import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { useUiStore } from '../../stores/ui'
import { live, resetStores } from '../../test/stores'
import EditorToolbar, { type EditorToolbarProps } from './EditorToolbar'

/**
 * EditorToolbar — accessibility + wiring guard, plus the spec §9 ED1–ED5
 * toolbar item-set contract.
 *
 * The toolbar is presentational (props in, `onAction(name)` out). §9 requires
 * one heading set (H1–H4 + paragraph) in BOTH editors (ED1), no alignment
 * group (ED2), no table/hr buttons — they live in the context menu (ED3), no
 * emoji shortcut row — the shared picker is the only emoji surface (ED4), and
 * exactly one font-family / one font-size dropdown (ED5).
 */

const PROPS = {
  activeFormats: new Set<string>(),
  undoCount: 0,
  redoCount: 0,
  showEmoji: false,
  showFind: false,
}

function mountToolbar(mode: 'journal' | 'notes', extra: Partial<EditorToolbarProps> = {}) {
  const onAction = vi.fn()
  const { container, unmount } = render(
    <EditorToolbar mode={mode} {...PROPS} onAction={onAction} {...extra} />,
  )
  return {
    root: container.firstElementChild,
    all: (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)],
    find: (selector: string) => container.querySelector<HTMLElement>(selector),
    onAction,
    unmount,
  }
}

/** A button is nameable when it has an aria-label or non-empty text content. */
function accessibleName(el: HTMLElement): string {
  return el.getAttribute('aria-label') ?? el.getAttribute('title') ?? (el.textContent ?? '').trim()
}

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore)
})

const HEADING_TITLES = [
  'Heading 1',
  'Heading 2',
  'Heading 3',
  'Heading 4',
  'Paragraph (remove heading)',
]
const BANNED_TITLES = [
  'Align left',
  'Align center',
  'Align right',
  'Align justify',
  'Table',
  'Horizontal rule',
]

describe('EditorToolbar', () => {
  it('mounts in journal mode with named toolbar rows', () => {
    const wrapper = mountToolbar('journal')
    expect(wrapper.root).toBeTruthy()

    const rows = wrapper.all('[role="toolbar"]')
    // ED4 removed the quick-emoji row — both modes now have the same two rows.
    expect(rows.length).toBe(2)
    for (const row of rows) expect(row.getAttribute('aria-label')).toBeTruthy()
    wrapper.unmount()
  })

  it('mounts in notes mode with named toolbar rows', () => {
    const wrapper = mountToolbar('notes')
    expect(wrapper.root).toBeTruthy()

    const rows = wrapper.all('[role="toolbar"]')
    expect(rows.length).toBe(2)
    for (const row of rows) expect(row.getAttribute('aria-label')).toBeTruthy()
    wrapper.unmount()
  })

  it('gives every button an accessible name', () => {
    for (const mode of ['journal', 'notes'] as const) {
      const wrapper = mountToolbar(mode)
      const buttons = wrapper.all('button')
      expect(buttons.length).toBeGreaterThan(0)

      const unnamed = buttons.filter((b) => accessibleName(b) === '')
      expect(unnamed.map((b) => b.outerHTML)).toEqual([])

      // No icon-only button may rely on its tooltip alone for its name.
      for (const b of buttons) {
        expect(b.getAttribute('aria-label')).toBeTruthy()
      }
      wrapper.unmount()
    }
  })

  // ── spec §9 ED1–ED5: the toolbar item set ──
  for (const mode of ['journal', 'notes'] as const) {
    it(`${mode}: shows the full heading set and no alignment/table/hr buttons`, () => {
      const wrapper = mountToolbar(mode)
      const titles = wrapper
        .all('button')
        .map((b) => b.getAttribute('title'))
      for (const t of HEADING_TITLES) expect(titles).toContain(t)
      for (const t of BANNED_TITLES) expect(titles).not.toContain(t)
      wrapper.unmount()
    })

    it(`${mode}: has one font-family and one font-size dropdown`, () => {
      const wrapper = mountToolbar(mode)
      const selects = wrapper.all('select')
      expect(selects).toHaveLength(2)
      expect(selects[0].getAttribute('aria-label')).toBe('Font family')
      expect(selects[1].getAttribute('aria-label')).toBe('Font size')
      wrapper.unmount()
    })
  }

  it('emits action when a formatting button is clicked', () => {
    const wrapper = mountToolbar('journal')
    fireEvent.click(wrapper.find('button[aria-label="Bold (Ctrl+B)"]')!)

    expect(wrapper.onAction.mock.calls).toEqual([['bold']])
    wrapper.unmount()
  })

  it('emits action from the notes-only insert tools', () => {
    const wrapper = mountToolbar('notes')
    fireEvent.click(wrapper.find('button[aria-label="Clip web page"]')!)

    expect(wrapper.onAction.mock.calls).toEqual([['clipWeb']])
    wrapper.unmount()
  })

  it('hides web clip where the runtime lacks it, and never offers screen snip', () => {
    for (const mode of ['journal', 'notes'] as const) {
      const wrapper = mountToolbar(mode, { canClipWeb: false })
      expect(wrapper.find('button[aria-label="Clip web page"]')).toBeNull()
      expect(wrapper.find('button[aria-label^="Snip screen region"]')).toBeNull()
      wrapper.unmount()
    }
  })

  it('sets the display font and size through the ui store', () => {
    const ui = live(useUiStore)
    const wrapper = mountToolbar('journal')
    const [font, size] = wrapper.all('select') as HTMLSelectElement[]
    expect(font.value).toBe('system-ui')
    expect(size.value).toBe('14')
    fireEvent.change(font, { target: { value: 'Lora, serif' } })
    fireEvent.change(size, { target: { value: '18' } })
    expect(ui.fontFamily).toBe('Lora, serif')
    expect(ui.fontSize).toBe(18)
    // A size only the Settings slider offers: blank, not the first option.
    ui.fontSize = 17
    expect(size.selectedIndex).toBe(-1)
  })
})
