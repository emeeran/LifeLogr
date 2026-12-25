import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { confirm, settle } from '../../composables/useConfirm'
import ConfirmDialog from './ConfirmDialog'
import ConfirmDialogHost from './ConfirmDialogHost'

/**
 * ConfirmDialog — the app's destructive-action gate (delete note / page /
 * notebook all funnel through `confirm()`-style prompts).
 */
function mountDialog() {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  const view = render(
    <ConfirmDialog
      title="Delete note"
      message="This can be restored later."
      onConfirm={onConfirm}
      onCancel={onCancel}
    />,
  )
  return { ...view, onConfirm, onCancel }
}
const pressEscape = () =>
  act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))

describe('ConfirmDialog', () => {
  it('renders the title and message', () => {
    const { container } = mountDialog()
    expect(container.querySelector('h3')?.textContent).toBe('Delete note')
    expect(container.querySelector('p')?.textContent).toBe('This can be restored later.')
  })

  it('confirms from the Confirm button only', () => {
    const { onConfirm, onCancel } = mountDialog()
    fireEvent.click(screen.getByText('Confirm'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('cancels from the Cancel button only', () => {
    const { onConfirm, onCancel } = mountDialog()
    fireEvent.click(screen.getByText('Cancel'))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('cancels on a backdrop click but not on a click inside the card', () => {
    const { container, onCancel } = mountDialog()
    fireEvent.click(container.querySelector('.fixed.inset-0')!)
    expect(onCancel).toHaveBeenCalledTimes(1)
    // A click on the card body (e.g. selecting text) must not dismiss.
    fireEvent.click(container.querySelector('h3')!)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('cancels on Escape via a document-level listener, until unmounted', () => {
    const { unmount, onCancel } = mountDialog()
    pressEscape()
    expect(onCancel).toHaveBeenCalledTimes(1)
    unmount()
    pressEscape()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

describe('ConfirmDialogHost', () => {
  it('shows the pending request and settles it', async () => {
    render(<ConfirmDialogHost />)
    let answer!: Promise<boolean>
    act(() => {
      answer = confirm({ title: 'Leave?', message: 'M', confirmLabel: 'Leave' })
    })
    fireEvent.click(screen.getByText('Leave'))
    await expect(answer).resolves.toBe(true)
    expect(screen.queryByText('Leave?')).toBeNull()
    settle(false)
  })
})
