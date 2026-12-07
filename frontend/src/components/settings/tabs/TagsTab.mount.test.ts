import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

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

const TAGS = [
  { id: 1, name: 'travel', parent_id: null, children: [], entry_count: 5, note_count: 2 },
  { id: 2, name: 'trip', parent_id: null, children: [], entry_count: 1, note_count: 0 },
  { id: 3, name: 'stale', parent_id: null, children: [], entry_count: 0, note_count: 0 },
  { id: 4, name: 'europe', parent_id: 1, children: [], entry_count: 3, note_count: 0 },
]

async function mountTab() {
  const { default: TagsTab } = await import('./TagsTab.vue')
  const w = mount(TagsTab, { attachTo: document.body })
  await flushPromises()
  return w
}

const rowNames = (w: Awaited<ReturnType<typeof mountTab>>) =>
  w.findAll('[data-testid="tag-row"] .font-medium').map((r) => r.text().replace(/^#/, ''))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  api.listAll.mockResolvedValue(TAGS)
})

describe('TagsTab', () => {
  it('lists all tags A–Z, nested ones included, with their parent', async () => {
    const w = await mountTab()
    expect(rowNames(w)).toEqual(['europe', 'stale', 'travel', 'trip'])
    expect(w.text()).toContain('in travel')
    expect(w.get('[data-testid="tag-total"]').text()).toContain('4 tags')
  })

  it('filters and sorts by usage', async () => {
    const w = await mountTab()
    await w.get('input[aria-label="Filter tags"]').setValue('#tr')
    expect(rowNames(w)).toEqual(['travel', 'trip'])
    await w.get('input[aria-label="Filter tags"]').setValue('')
    await w.get('select[aria-label="Sort tags"]').setValue('usage')
    expect(rowNames(w)[0]).toBe('travel')
  })

  it('renames a tag', async () => {
    const w = await mountTab()
    await w.get('[title="Rename trip"]').trigger('click')
    await w.get('input[aria-label="New name for trip"]').setValue('journey')
    await w.get('input[aria-label="New name for trip"]').trigger('submit')
    await flushPromises()
    expect(api.update).toHaveBeenCalledWith(2, { name: 'journey' })
  })

  it('turns a rename onto an existing tag into a merge', async () => {
    const w = await mountTab()
    await w.get('[title="Rename trip"]').trigger('click')
    await w.get('input[aria-label="New name for trip"]').setValue('Travel')
    await w.get('input[aria-label="New name for trip"]').trigger('submit')
    await flushPromises()
    expect(api.update).not.toHaveBeenCalled()
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Merge' }))
    expect(api.merge).toHaveBeenCalledWith(2, 1)
  })

  it('merges via the picker', async () => {
    const w = await mountTab()
    await w.get('[title="Merge travel into another tag"]').trigger('click')
    const select = w.get('select[aria-label="Merge travel into"]')
    const trip = select.findAll('option').find((o) => o.text() === '#trip')!
    ;(trip.element as HTMLOptionElement).selected = true
    await select.trigger('change')
    const btn = w.findAll('button').find((b) => b.text() === 'Merge')!
    await btn.trigger('click')
    await flushPromises()
    const req = confirmMock.mock.calls[0][0]
    // Notes use it, so the dialog says note text changes too.
    expect(req.message).toContain('"#travel" becomes "#trip"')
    expect(api.merge).toHaveBeenCalledWith(1, 2)
  })

  it('does nothing when a delete is cancelled', async () => {
    confirmMock.mockResolvedValueOnce(false)
    const w = await mountTab()
    await w.get('[title="Delete travel"]').trigger('click')
    await flushPromises()
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('deletes a tag', async () => {
    const w = await mountTab()
    await w.get('[title="Delete travel"]').trigger('click')
    await flushPromises()
    expect(api.delete).toHaveBeenCalledWith(1)
  })

  it('counts and deletes unused tags (parents of used tags are kept)', async () => {
    const w = await mountTab()
    const btn = w.get('[data-testid="delete-unused"]')
    expect(btn.text()).toContain('Delete 1 unused')
    await btn.trigger('click')
    await flushPromises()
    expect(api.deleteUnused).toHaveBeenCalled()
  })
})
