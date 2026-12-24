import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import CalendarHeader from './CalendarHeader.vue'

describe('CalendarHeader write button', () => {
  it('reads "Write today" with no entry yet and emits write', async () => {
    const w = mount(CalendarHeader, { props: { label: 'December 2026' } })
    const btn = w.findAll('button').find((b) => b.text().includes('Write today'))!
    expect(btn).toBeDefined()
    await btn.trigger('click')
    expect(w.emitted('write')).toHaveLength(1)
  })
  it('reads "Continue today" when today already has an entry', () => {
    const w = mount(CalendarHeader, {
      props: { label: 'December 2026', todayHasEntry: true },
    })
    expect(w.text()).toContain('Continue today')
  })
})
