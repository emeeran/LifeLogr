import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import DatePopover from './DatePopover.vue'
import { todayIsoKey } from '../../composables/useFormat'

describe('DatePopover', () => {
  it('opens on the given month (Monday-first) and emits the picked day', async () => {
    const w = mount(DatePopover, { props: { modelValue: '2026-12-16' } })
    expect(w.text()).toContain('2026')
    // Dec 2026 starts on a Tuesday → one leading blank before the 1st.
    const first = w.find('button[aria-label="2026-12-01"]')
    expect(first.exists()).toBe(true)
    expect(w.find('button[aria-label="2026-12-16"]').attributes('aria-pressed')).toBe('true')
    await w.find('button[aria-label="2026-12-03"]').trigger('click')
    expect(w.emitted('update:modelValue')?.[0]).toEqual(['2026-12-03'])
    expect(w.emitted('close')).toBeTruthy()
  })

  it('navigates months across the year boundary', async () => {
    const w = mount(DatePopover, { props: { modelValue: '2026-12-16' } })
    await w.find('button[aria-label="Next month"]').trigger('click')
    expect(w.find('button[aria-label="2027-01-31"]').exists()).toBe(true)
    await w.find('button[aria-label="Previous month"]').trigger('click')
    await w.find('button[aria-label="Previous month"]').trigger('click')
    expect(w.find('button[aria-label="2026-11-30"]').exists()).toBe(true)
  })

  it('Today picks today', async () => {
    const w = mount(DatePopover, { props: { modelValue: '2020-01-01' } })
    const btn = w.findAll('button').find((b) => b.text() === 'Today')!
    await btn.trigger('click')
    expect(w.emitted('update:modelValue')?.[0]).toEqual([todayIsoKey()])
  })
})
