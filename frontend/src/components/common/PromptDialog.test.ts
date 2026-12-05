import { describe, expect, it } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import PromptDialog from './PromptDialog.vue'

describe('PromptDialog', () => {
  it('resolves the typed value on Enter and closes', async () => {
    const w = mount(PromptDialog)
    const p = w.vm.ask({ title: 'Title?', password: true })
    await flushPromises()
    const input = w.get('input')
    expect(input.attributes('type')).toBe('password')
    await input.setValue('secret')
    await input.trigger('keydown', { key: 'Enter' })
    await expect(p).resolves.toBe('secret')
    await flushPromises()
    expect(w.find('input').exists()).toBe(false)
    expect(w.vm.isOpen()).toBe(false)
  })

  it('resolves null on cancel', async () => {
    const w = mount(PromptDialog)
    const p = w.vm.ask({ title: 'Passphrase' })
    await flushPromises()
    expect(w.vm.isOpen()).toBe(true)
    w.vm.cancel()
    await expect(p).resolves.toBeNull()
  })
})
