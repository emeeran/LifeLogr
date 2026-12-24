import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'

/** Tag manager: lists every tag with entry + note counts, filters, renames,
 *  routes a rename onto an existing name into a merge, merges, deletes, and
 *  sweeps unused tags, each behind a confirmation. */

const api = vi.hoisted(() => ({
  listAll: vi.fn(),
  tree: vi.fn(async () => []),
  list: vi.fn(async () => []),
  create: vi.fn(),
  update: vi.fn(async () => ({})),
  merge: vi.fn(async () => ({})),
  deleteUnused: vi.fn(async () => ({ deleted: 1 })),
  delete: vi.fn(async () => undefined),
}))
vi.mock('../../../api/tags', () => ({ tagsApi: api }))

const confirmMock = vi.hoisted(() => vi.fn(async (_req: { message: string }) => true))
vi.mock('../../../composables/useConfirm', () => ({
  useConfirm: () => ({ confirm: confirmMock }),
}))

import { useTagsStore } from '../../../stores/tags'
import { resetStores } from '../../../test/stores'
import { mountSettled, settle } from '../testHelpers'
import TagsTab from './TagsTab'

const TAGS = [
  { id: 1, name: 'travel', parent_id: null, children: [], entry_count: 5, note_count: 2 },
  { id: 2, name: 'trip', parent_id: null, children: [], entry_count: 1, note_count: 0 },
  { id: 3, name: 'stale', parent_id: null, children: [], entry_count: 0, note_count: 0 },
  { id: 4, name: 'europe', parent_id: 1, children: [], entry_count: 3, note_count: 0 },
]

type Mounted = Awaited<ReturnType<typeof mountSettled>>
const rowNames = (w: Mounted) =>
  w.all('[data-testid="tag-row"] .font-medium').map((r) => r.textContent?.replace(/^#/, ''))
const setValue = (el: Element, value: string) => fireEvent.change(el, { target: { value } })

async function renameTripTo(w: Mounted, name: string) {
  await w.click(w.get('[title="Rename trip"]'))
  const input = w.get<HTMLInputElement>('input[aria-label="New name for trip"]')
  setValue(input, name)
  fireEvent.submit(input.form!)
  await settle()
}

beforeEach(() => {
  resetStores(useTagsStore)
  vi.clearAllMocks()
  api.listAll.mockResolvedValue(TAGS)
})

describe('TagsTab', () => {
  it('lists all tags A–Z, nested ones included, with their parent', async () => {
    const w = await mountSettled(<TagsTab />)
    expect(rowNames(w)).toEqual(['europe', 'stale', 'travel', 'trip'])
    expect(w.text()).toContain('in travel')
    expect(w.get('[data-testid="tag-total"]').textContent).toContain('4 tags')
  })

  it('filters and sorts by usage', async () => {
    const w = await mountSettled(<TagsTab />)
    setValue(w.get('input[aria-label="Filter tags"]'), '#tr')
    expect(rowNames(w)).toEqual(['travel', 'trip'])
    setValue(w.get('input[aria-label="Filter tags"]'), '')
    setValue(w.get('select[aria-label="Sort tags"]'), 'usage')
    expect(rowNames(w)[0]).toBe('travel')
  })

  it('renames a tag', async () => {
    const w = await mountSettled(<TagsTab />)
    await renameTripTo(w, 'journey')
    expect(api.update).toHaveBeenCalledWith(2, { name: 'journey' })
  })

  it('turns a rename onto an existing tag into a merge', async () => {
    const w = await mountSettled(<TagsTab />)
    await renameTripTo(w, 'Travel')
    expect(api.update).not.toHaveBeenCalled()
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Merge' }))
    expect(api.merge).toHaveBeenCalledWith(2, 1)
  })

  it('merges via the picker', async () => {
    const w = await mountSettled(<TagsTab />)
    await w.click(w.get('[title="Merge travel into another tag"]'))
    const select = w.get<HTMLSelectElement>('select[aria-label="Merge travel into"]')
    setValue(select, [...select.options].find((o) => o.textContent === '#trip')!.value)
    await w.click(w.buttons((t) => t === 'Merge')[0])
    // Notes use it, so the dialog says note text changes too.
    expect(confirmMock.mock.calls[0][0].message).toContain('"#travel" becomes "#trip"')
    expect(api.merge).toHaveBeenCalledWith(1, 2)
  })

  it('does nothing when a delete is cancelled', async () => {
    confirmMock.mockResolvedValueOnce(false)
    const w = await mountSettled(<TagsTab />)
    await w.click(w.get('[title="Delete travel"]'))
    expect(confirmMock).toHaveBeenCalled()
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('deletes a tag', async () => {
    const w = await mountSettled(<TagsTab />)
    await w.click(w.get('[title="Delete travel"]'))
    expect(api.delete).toHaveBeenCalledWith(1)
  })

  it('counts and deletes unused tags (parents of used tags are kept)', async () => {
    const w = await mountSettled(<TagsTab />)
    const btn = w.get('[data-testid="delete-unused"]')
    expect(btn.textContent).toContain('Delete 1 unused')
    await w.click(btn)
    expect(api.deleteUnused).toHaveBeenCalled()
  })
})
