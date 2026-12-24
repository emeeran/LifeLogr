import { act, fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { useToastStore } from '../../stores/toast'
import { resetStores } from '../../test/stores'
import TrashView from './TrashView'

/**
 * Mount smoke + restore/purge interaction test for TrashView.
 *
 * The view must handle a loaded trash list, surface restore/purge affordances,
 * and gate "delete forever" behind the confirm dialog (it is irreversible).
 */

const trashMock = vi.hoisted(() =>
  vi.fn(async () => ({
    items: [
      {
        id: 7,
        entry_date: '2026-11-01',
        title: 'Ridge walk',
        body_snippet: 'Notes about the hike.',
        mood: null,
        is_encrypted: false,
        tags: [{ id: 1, name: 'hiking' }],
        media_count: 2,
        has_recording: false,
        deleted_at: '2026-11-08T10:00:00Z',
        created_at: '2026-11-01T10:00:00Z',
      },
      {
        id: 9,
        entry_date: '2026-11-02',
        title: null,
        body_snippet: '',
        mood: null,
        is_encrypted: true,
        tags: [],
        media_count: 0,
        has_recording: true,
        deleted_at: '2026-11-08T11:00:00Z',
        created_at: '2026-11-02T10:00:00Z',
      },
    ],
    total: 2,
    offset: 0,
    limit: 50,
  })),
)

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test/apiMocks')
  return { entriesApi: makeEntriesApiMock({ trash: trashMock }) }
})

vi.mock('../../api/media', async () => {
  const { makeMediaApiMock } = await import('../../test/apiMocks')
  return { mediaApi: makeMediaApiMock() }
})

// The trash view's actions hit entriesApi only — no other API surface to mock.

beforeEach(() => {
  resetStores(useToastStore)
  vi.clearAllMocks()
})

async function mountView() {
  const { container } = render(<TrashView />)
  await act(async () => {})
  return container
}

async function click(el: HTMLElement) {
  await act(async () => {
    fireEvent.click(el)
  })
}

describe('TrashView', () => {
  it('renders trashed entries with restore and delete-forever affordances', async () => {
    const container = await mountView()
    const text = container.textContent
    expect(text).toContain('Ridge walk')
    expect(text).toContain('Encrypted')
    expect(text).toContain('#hiking')
    expect(container.querySelectorAll<HTMLElement>('button[title="Restore entry"]')).toHaveLength(2)
    expect(container.querySelectorAll<HTMLElement>('button[title="Delete forever"]')).toHaveLength(2)
    expect(trashMock).toHaveBeenCalledTimes(1)
  })

  it('restore() calls the API and drops the row locally', async () => {
    vi.mocked(entriesApi.restore).mockResolvedValue({} as never)
    const container = await mountView()
    await click(container.querySelectorAll<HTMLElement>('button[title="Restore entry"]')[0])
    expect(entriesApi.restore).toHaveBeenCalledWith(7)
    expect(container.querySelectorAll<HTMLElement>('button[title="Restore entry"]')).toHaveLength(1)
  })

  it('"delete forever" requires the confirm dialog before purging', async () => {
    vi.mocked(entriesApi.purge).mockResolvedValue(undefined)
    const container = await mountView()

    await click(container.querySelectorAll<HTMLElement>('button[title="Delete forever"]')[0])
    // Dialog is up; nothing purged yet.
    expect(container.textContent).toContain('This permanently destroys')
    expect(entriesApi.purge).not.toHaveBeenCalled()

    const dialogButton = (label: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!
    await click(dialogButton('Cancel'))
    expect(entriesApi.purge).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('This permanently destroys')

    // Confirm path: reopen and confirm this time.
    await click(container.querySelectorAll<HTMLElement>('button[title="Delete forever"]')[0])
    await click(dialogButton('Confirm'))
    expect(entriesApi.purge).toHaveBeenCalledWith(7)
  })
})
