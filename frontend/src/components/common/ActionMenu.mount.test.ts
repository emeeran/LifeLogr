import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ActionMenu from './ActionMenu.vue'

const items = [
  { id: 'rename', label: 'Rename' },
  { id: 'off', label: 'Disabled', disabled: true },
  { id: 'color', label: 'Colour', swatches: [{ value: '#e11d48', label: 'Rose' }, { value: '', label: 'None' }], swatchValue: '' },
  { id: 'delete', label: 'Delete', danger: true },
]

function mountMenu(sheet = false) {
  return mount(ActionMenu, {
    props: { items, x: 10, y: 10, title: 'Note', sheet },
    global: { stubs: { Teleport: true } },
    attachTo: document.body,
  })
}

describe('ActionMenu', () => {
  it('emits the picked item and ignores disabled ones', async () => {
    const w = mountMenu()
    const buttons = w.findAll('button[role="menuitem"]')
    expect(buttons.map((b) => b.text())).toEqual(['Rename', 'Disabled', 'Delete'])
    await buttons[1].trigger('click')
    await buttons[0].trigger('click')
    expect(w.emitted('select')).toEqual([['rename']])
    w.unmount()
  })

  it('emits swatch picks as <id>:<value>, with "" for none', async () => {
    const w = mountMenu()
    const swatches = w.findAll('button[role="menuitemradio"]')
    await swatches[0].trigger('click')
    await swatches[1].trigger('click')
    expect(w.emitted('select')).toEqual([['color:#e11d48'], ['color:']])
    w.unmount()
  })

  it('closes on a backdrop press and renders as a sheet on request', async () => {
    const w = mountMenu(true)
    expect(w.find('.am-sheet').exists()).toBe(true)
    await w.find('.am-backdrop').trigger('pointerdown')
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
  })
})
