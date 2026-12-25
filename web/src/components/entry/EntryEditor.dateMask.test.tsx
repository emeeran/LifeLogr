import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { maskDDMMYYYY } from '../../composables/useFormat'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useTemplatesStore } from '../../stores/templates'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import EntryEditor from './EntryEditor'
import { maskedDateCaret } from './maskedDateCaret'

/**
 * Date-mask caret preservation (T34): editing a middle digit of the masked
 * dd-mm-yyyy field must leave the caret at the edited position, not jump to
 * the end. The pure mapping lives in maskedDateCaret.ts; the DOM tests drive
 * the real mounted input.
 */

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test/apiMocks')
  return { entriesApi: makeEntriesApiMock() }
})
vi.mock('../../api/media', async () => {
  const { makeMediaApiMock } = await import('../../test/apiMocks')
  return { mediaApi: makeMediaApiMock() }
})
vi.mock('../../api/ai', async () => {
  const { makeAiMocks } = await import('../../test/apiMocks')
  return makeAiMocks()
})
vi.mock('../../api/encryption', async () => {
  const { makeEncryptionMocks } = await import('../../test/apiMocks')
  return makeEncryptionMocks({ encryptionStatus: vi.fn(async () => ({ is_encrypted: false })) })
})
vi.mock('../../api/recordings', async () => {
  const { makeRecordingsApiMock } = await import('../../test/apiMocks')
  return { recordingsApi: makeRecordingsApiMock() }
})
vi.mock('../../api/templates', async () => {
  const { makeTemplatesApiMock } = await import('../../test/apiMocks')
  return { templatesApi: makeTemplatesApiMock() }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return { tagsApi: makeTagsApiMock({ listAll: vi.fn(async () => []) }) }
})

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore, useEntriesStore, useTagsStore, useTemplatesStore)
})

/** Mount and simulate a keystroke in the date field: raw value + caret. */
async function typeInto(raw: string, caret: number) {
  render(<EntryEditor />)
  await act(async () => {})
  const el = screen.getByLabelText<HTMLInputElement>('Entry date (dd-mm-yyyy)')
  fireEvent.change(el, { target: { value: raw, selectionStart: caret, selectionEnd: caret } })
  await act(async () => {})
  return el
}

describe('maskedDateCaret (pure mapping)', () => {
  it('places the caret right after the same digit count', () => {
    // 3 digits before the caret → offset 4 in '25-18-2026' (after the typed 1).
    expect(maskedDateCaret('25-18-2026', 3)).toBe(4)
    // 5 digits → offset 7 in '30-11-9202' (after the typed 9).
    expect(maskedDateCaret('30-11-9202', 5)).toBe(7)
  })

  it('clamps at both ends', () => {
    expect(maskedDateCaret('25-08-2026', 0)).toBe(0)
    // More digits before the caret than the mask kept (overlong input).
    expect(maskedDateCaret('25-08-2026', 9)).toBe(10)
    expect(maskedDateCaret('', 0)).toBe(0)
    // All digits typed → end of the mask.
    expect(maskedDateCaret('25-08-2026', 8)).toBe(10)
  })
})

describe('EntryEditor date input caret (mounted)', () => {
  it('keeps the caret at the edited month digit', async () => {
    // Was '30-11-2026'; the user replaced the month's first digit with 2.
    const el = await typeInto('30-21-2026', 4)
    expect(el.value).toBe('30-21-2026')
    expect(el.selectionStart).toBe(4)
    expect(el.selectionEnd).toBe(4)
  })

  it('does not jump to the end when the mask rewrites the value', async () => {
    // Caret before the year, typed 9: raw '30-11-92026' → mask drops the
    // trailing 6 → '30-11-9202'. The caret must stay after the typed 9 (7),
    // not at the end (10) as the old length-based placement did.
    const el = await typeInto('30-11-92026', 7)
    expect(el.value).toBe('30-11-9202')
    expect(el.selectionStart).toBe(7)
  })

  it('still parks at the end when appending the final digit', async () => {
    const el = await typeInto('30-11-2026', 10)
    expect(el.value).toBe('30-11-2026')
    expect(el.selectionStart).toBe(10)
  })

  it('masking itself is unchanged (digits + dashes, max 8)', () => {
    expect(maskDDMMYYYY('25082026')).toBe('25-08-2026')
    expect(maskDDMMYYYY('250820269')).toBe('25-08-2026')
    expect(maskDDMMYYYY('2508')).toBe('25-08')
  })
})
