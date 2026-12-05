import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useNotesStore } from '../../stores/notes'
import NotePageColorMenu from './NotePageColorMenu.vue'
import { NOTE_COLORS } from '../../utils/noteColors'
import type { NotePageResponse } from '../../types'

vi.mock('../../api/notes', () => ({ notesApi: {} }))

const page = { id: 3, color: null } as unknown as NotePageResponse

describe('NotePageColorMenu', () => {
  beforeEach(() => setActivePinia(createPinia()))

  function setup() {
    const store = useNotesStore()
    const update = vi.spyOn(store, 'updatePage').mockResolvedValue(undefined as never)
    const w = mount(NotePageColorMenu, { props: { pages: [page] }, attachTo: document.body })
    return { w, update }
  }

  it('opens at the pointer and patches the picked swatch', async () => {
    const { w, update } = setup()
    expect(w.find('.page-color-menu').exists()).toBe(false)
    w.vm.open(page, new MouseEvent('contextmenu', { clientX: 40, clientY: 60 }))
    await flushPromises()
    const menu = w.get('.page-color-menu')
    expect(menu.attributes('style')).toContain('left: 40px')
    await w.findAll('.swatch')[1].trigger('click')
    expect(update).toHaveBeenCalledWith(3, { color: NOTE_COLORS[1].value })
    await flushPromises()
    expect(w.find('.page-color-menu').exists()).toBe(false)
    w.unmount()
  })

  it('None clears the label with an empty string; Escape closes', async () => {
    const { w, update } = setup()
    w.vm.open(page, new MouseEvent('contextmenu'))
    await flushPromises()
    await w.get('.none').trigger('click')
    expect(update).toHaveBeenCalledWith(3, { color: '' })

    w.vm.open(page, new MouseEvent('contextmenu'))
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(w.find('.page-color-menu').exists()).toBe(false)
    w.unmount()
  })
})
