import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useTagsStore } from '../stores/tags'
import { useEntryTagEditor } from './useEntryTagEditor'

vi.mock('../api/tags', () => ({
  tagsApi: {
    tree: vi.fn().mockResolvedValue([]),
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
  },
}))

function setup(initial: number[] = []) {
  const store = useTagsStore()
  store.tags = [
    { id: 1, name: 'work' },
    { id: 2, name: 'family' },
    { id: 3, name: 'walk' },
  ] as typeof store.tags
  const tagIds = ref<number[]>(initial)
  const onChange = vi.fn()
  return { store, tagIds, onChange, ed: useEntryTagEditor(tagIds, onChange) }
}

describe('useEntryTagEditor', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('attaches an existing tag by name (case-insensitive, # stripped)', async () => {
    const { tagIds, onChange, ed } = setup()
    await ed.addTag('#Work')
    expect(tagIds.value).toEqual([1])
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(ed.chips.value.map((t) => t.name)).toEqual(['work'])
  })

  it('creates a missing tag through the store', async () => {
    const { store, tagIds, ed } = setup()
    vi.spyOn(store, 'createTag').mockResolvedValue({ id: 9, name: 'new' } as never)
    await ed.addTag('new')
    expect(store.createTag).toHaveBeenCalledWith({ name: 'new' })
    expect(tagIds.value).toEqual([9])
  })

  it('filters suggestions by query and hides chosen tags; keys pick a row', async () => {
    const { tagIds, ed } = setup([1])
    ed.query.value = 'w'
    expect(ed.menuRows.value.map((t) => t.name)).toEqual(['walk'])
    ed.query.value = ''
    ed.onQueryKeydown(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    expect(ed.menuIndex.value).toBe(1)
    ed.onQueryKeydown(new KeyboardEvent('keydown', { key: 'Enter' }))
    await Promise.resolve()
    await Promise.resolve()
    expect(tagIds.value).toEqual([1, 3])
  })

  it('removeTag detaches and reports the change', () => {
    const { tagIds, onChange, ed } = setup([1, 2])
    ed.removeTag(1)
    expect(tagIds.value).toEqual([2])
    expect(onChange).toHaveBeenCalled()
  })
})
