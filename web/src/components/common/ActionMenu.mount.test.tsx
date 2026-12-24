import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import ActionMenu from './ActionMenu'

const items = [
  { id: 'rename', label: 'Rename' },
  { id: 'off', label: 'Disabled', disabled: true },
  {
    id: 'color',
    label: 'Colour',
    swatches: [
      { value: '#e11d48', label: 'Rose' },
      { value: '', label: 'None' },
    ],
    swatchValue: '',
  },
  { id: 'delete', label: 'Delete', danger: true },
]

function mountMenu(sheet = false) {
  const onSelect = vi.fn()
  const onClose = vi.fn()
  const onRowClick = vi.fn()
  render(
    <div onClick={onRowClick}>
      <ActionMenu
        items={items}
        x={10}
        y={10}
        title="Note"
        sheet={sheet}
        onSelect={onSelect}
        onClose={onClose}
      />
    </div>,
  )
  return { onSelect, onClose, onRowClick }
}

describe('ActionMenu', () => {
  it('reports the picked item, ignores disabled ones, and focuses the first', () => {
    const { onSelect, onRowClick } = mountMenu()
    const buttons = screen.getAllByRole('menuitem')
    expect(buttons.map((b) => b.textContent)).toEqual(['Rename', 'Disabled', 'Delete'])
    expect(document.activeElement).toBe(buttons[0])
    fireEvent.click(buttons[1])
    fireEvent.click(buttons[0])
    expect(onSelect.mock.calls).toEqual([['rename']])
    // The menu is a portal: its clicks must not reach the row that opened it.
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('reports swatch picks as <id>:<value>, with "" for none', () => {
    const { onSelect } = mountMenu()
    screen.getAllByRole('menuitemradio').forEach((s) => fireEvent.click(s))
    expect(onSelect.mock.calls).toEqual([['color:#e11d48'], ['color:']])
  })

  it('moves with the arrow keys', () => {
    mountMenu()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowUp' })
    expect(document.activeElement?.textContent).toBe('Delete')
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toBe('Rename')
  })

  it('closes on a backdrop press and renders as a sheet on request', () => {
    const { onClose } = mountMenu(true)
    expect(document.querySelector('.am-sheet')).toBeTruthy()
    fireEvent.pointerDown(document.querySelector('.am-backdrop')!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
