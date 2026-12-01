/* eslint-disable vue/one-component-per-file -- tiny inline test components */
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { lazyComponent } from './lazyComponent'

describe('lazyComponent', () => {
  it('retries a failed chunk load and renders once it succeeds', async () => {
    vi.useFakeTimers()
    const Real = defineComponent({ render: () => h('p', 'loaded') })
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error('chunk fetch failed'))
      .mockResolvedValue(Real)
    const Lazy = lazyComponent(loader)
    const wrapper = mount(defineComponent({ render: () => h('div', [h(Lazy)]) }))
    await flushPromises()
    expect(wrapper.text()).toBe('')
    await vi.advanceTimersByTimeAsync(250)
    vi.useRealTimers()
    await flushPromises()
    await nextTick()
    expect(loader).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toBe('loaded')
  })

  it('gives up after the retry budget', async () => {
    vi.useFakeTimers()
    const loader = vi.fn().mockRejectedValue(new Error('gone'))
    const Lazy = lazyComponent(loader, 2)
    const errors: unknown[] = []
    const wrapper = mount(defineComponent({ render: () => h('div', [h(Lazy)]) }), {
      global: { config: { errorHandler: (e) => void errors.push(e) } },
    })
    await vi.advanceTimersByTimeAsync(2000)
    vi.useRealTimers()
    await flushPromises()
    expect(loader).toHaveBeenCalledTimes(3)
    expect(errors).toHaveLength(1)
    expect(wrapper.text()).toBe('')
  })
})
