import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { MediaResponse } from '../../types'

/**
 * On the phone an <a download> to the media:// protocol does nothing (the
 * Android webview has no download handler), so the viewer's Download asks
 * the shell to save the file into Download/LifeSuvadi instead.
 */

vi.mock('../../utils/runtime', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../utils/runtime')>()
  return { ...real, runtime: 'mobile', isMobile: true, isDesktop: false }
})
const { mediaSave } = vi.hoisted(() => ({ mediaSave: vi.fn() }))
vi.mock('../../api/mobile/sync', () => ({ mediaSave }))

const photo = {
  id: 42,
  entry_id: 1,
  filename: 'chai.jpg',
  media_type: 'image',
  file_size: 2048,
  caption: null,
  created_at: '2026-12-01T00:00:00',
} as unknown as MediaResponse

describe('MediaViewer on the phone', () => {
  it('saves the file to the phone instead of an inert download link', async () => {
    setActivePinia(createPinia())
    mediaSave.mockResolvedValue({ path: '/storage/emulated/0/Download/LifeSuvadi/chai.jpg' })
    const { default: MediaViewer } = await import('./MediaViewer.vue')
    const { useToastStore } = await import('../../stores/toast')
    const wrapper = mount(MediaViewer, {
      props: { items: [photo] },
      global: { stubs: { Teleport: true } },
    })
    expect(wrapper.find('a[download]').exists()).toBe(false)
    await wrapper.find('button[aria-label="Save to phone"]').trigger('click')
    await flushPromises()
    expect(mediaSave).toHaveBeenCalledWith(42)
    expect(JSON.stringify(useToastStore().$state)).toContain('Download/LifeSuvadi/chai.jpg')
    wrapper.unmount()
  })

  it('reports a failed save', async () => {
    setActivePinia(createPinia())
    mediaSave.mockRejectedValue({ status: 404, detail: 'not available' })
    const { default: MediaViewer } = await import('./MediaViewer.vue')
    const { useToastStore } = await import('../../stores/toast')
    const wrapper = mount(MediaViewer, {
      props: { items: [photo] },
      global: { stubs: { Teleport: true } },
    })
    await wrapper.find('button[aria-label="Save to phone"]').trigger('click')
    await flushPromises()
    expect(JSON.stringify(useToastStore().$state)).toContain("Couldn't save")
    wrapper.unmount()
  })
})
