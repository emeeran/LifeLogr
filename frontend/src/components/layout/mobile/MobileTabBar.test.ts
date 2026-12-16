// Bottom-navigation contract for the Diarium-style revamp: five tabs in
// order, More stays lit for the views it hosts, and a tap routes via setView.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useUiStore } from '../../../stores/ui'
import MobileTabBar from './MobileTabBar.vue'

vi.mock('../../../router', () => ({ default: { push: vi.fn(() => Promise.resolve()) } }))

beforeEach(() => setActivePinia(createPinia()))

function labels(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAll('.tab-label').map((l) => l.text())
}

describe('MobileTabBar', () => {
  it('shows Today, Timeline, Calendar, Notes and More', () => {
    expect(labels(mount(MobileTabBar))).toEqual(['Today', 'Timeline', 'Calendar', 'Notes', 'More'])
  })

  it('highlights the active view', async () => {
    const ui = useUiStore()
    ui.activeView = 'timeline'
    const wrapper = mount(MobileTabBar)
    expect(wrapper.find('.tab.active .tab-label').text()).toBe('Timeline')
  })

  it.each(['media', 'trash', 'settings', 'more'] as const)('keeps More lit on %s', (view) => {
    const ui = useUiStore()
    ui.activeView = view
    const wrapper = mount(MobileTabBar)
    expect(wrapper.findAll('.tab.active').map((t) => t.find('.tab-label').text())).toEqual(['More'])
  })

  it('routes through setView on tap', async () => {
    const ui = useUiStore()
    const spy = vi.spyOn(ui, 'setView')
    const wrapper = mount(MobileTabBar)
    await wrapper.findAll('.tab')[2].trigger('click')
    expect(spy).toHaveBeenCalledWith('calendar')
  })
})
