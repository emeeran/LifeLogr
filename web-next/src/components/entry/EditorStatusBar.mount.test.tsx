import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import EditorStatusBar, { type EditorStatusBarProps } from './EditorStatusBar'

function mountBar(props: Partial<EditorStatusBarProps> = {}) {
  const { container } = render(
    <EditorStatusBar words={5} saveState="saved" hasContent {...props} />,
  )
  return {
    text: container.textContent,
    // Scoped to the chip (the save-state "Saved" text is also green).
    goalChip: container.querySelector('span[title*="Goal"]'),
  }
}

describe('EditorStatusBar daily goal chip', () => {
  it('hides the goal chip when no daily prop is given (goal off)', () => {
    const { text } = mountBar()
    expect(text).not.toContain('today:')
    // §9 ED7: word count is shown; char/line/paragraph/read-time are not.
    expect(text).toContain('5 words')
    expect(text).not.toContain('chars')
    expect(text).not.toContain('lines')
    expect(text).not.toContain('paragraphs')
    expect(text).not.toContain('min read')
  })

  it('shows today vs goal below the goal', () => {
    const { text, goalChip } = mountBar({ daily: { words: 120, goal: 500 } })
    expect(text).toContain('today: 120 / 500')
    expect(goalChip!.classList.contains('text-green-500')).toBe(false)
  })

  it('turns green with a check once the goal is met', () => {
    const { text, goalChip } = mountBar({ daily: { words: 500, goal: 500 } })
    expect(text).toContain('today: 500 / 500')
    expect(goalChip!.classList.contains('text-green-500')).toBe(true)
  })
})

describe('EditorStatusBar save-state chip', () => {
  it('shows "Unsaved draft" for a pristine never-saved buffer', () => {
    // E.g. a fresh day's editor prefilled with the template — nothing is in
    // the DB yet, so "All changes saved" would be a lie.
    const { text } = mountBar({ saveState: 'idle', isDraft: true })
    expect(text).toContain('Unsaved draft')
    expect(text).not.toContain('All changes saved')
  })

  it('keeps "All changes saved" for an existing entry at rest', () => {
    const { text } = mountBar({ saveState: 'idle', isDraft: false })
    expect(text).toContain('All changes saved')
    expect(text).not.toContain('Unsaved draft')
  })
})
