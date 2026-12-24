import { StrictMode } from 'react'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Transition, { TransitionGroup } from './Transition'

let style: HTMLStyleElement

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  style = document.createElement('style')
  style.textContent = '.t-enter-active,.t-leave-active{transition-duration:0.2s}'
  document.head.append(style)
})
afterEach(() => {
  style.remove()
  vi.useRealTimers()
})

const box = (show: boolean, name = 't', appear = false) => (
  <StrictMode>
    <Transition name={name} show={show} appear={appear}>
      <p data-testid="box">hi</p>
    </Transition>
  </StrictMode>
)

describe('Transition', () => {
  it('leaves instantly when no CSS applies', () => {
    const { rerender } = render(box(true, 'none'))
    rerender(box(false, 'none'))
    expect(screen.queryByTestId('box')).toBeNull()
  })

  it('keeps the element for the leave and applies the Vue classes', () => {
    const { rerender } = render(box(true))
    expect(screen.getByTestId('box').className).toBe('')
    rerender(box(false))
    expect(screen.getByTestId('box').className).toBe('t-leave-from t-leave-active')
    act(() => vi.advanceTimersByTime(40))
    expect(screen.getByTestId('box').className).toBe('t-leave-active t-leave-to')
    act(() => vi.advanceTimersByTime(300))
    expect(screen.queryByTestId('box')).toBeNull()
  })

  it('enters on show, and on first render only with appear', () => {
    const first = render(box(true, 't', true))
    expect(screen.getByTestId('box').className).toBe('t-enter-from t-enter-active')
    act(() => vi.advanceTimersByTime(300))
    expect(screen.getByTestId('box').className).toBe('')
    first.unmount()

    const { rerender } = render(box(false))
    rerender(box(true))
    expect(screen.getByTestId('box').className).toBe('t-enter-from t-enter-active')
  })

  it('re-showing mid-leave brings the element back', () => {
    const { rerender } = render(box(true))
    rerender(box(false))
    act(() => vi.advanceTimersByTime(100))
    rerender(box(true))
    act(() => vi.advanceTimersByTime(500))
    expect(screen.getAllByTestId('box')).toHaveLength(1)
    expect(screen.getByTestId('box').className).toBe('')
  })
})

describe('TransitionGroup', () => {
  const list = (ids: number[]) => (
    <StrictMode>
      <TransitionGroup name="t">
        {ids.map((id) => (
          <i key={id}>{id}</i>
        ))}
      </TransitionGroup>
    </StrictMode>
  )
  it('keeps a leaving item in place until its transition ends', () => {
    const { container, rerender } = render(list([1, 2, 3]))
    rerender(list([1, 3, 4]))
    expect(container.textContent).toBe('1234')
    expect(container.children[1].className).toContain('t-leave-active')
    expect(container.children[3].className).toContain('t-enter-active')
    act(() => vi.advanceTimersByTime(400))
    expect(container.textContent).toBe('134')
  })
})
