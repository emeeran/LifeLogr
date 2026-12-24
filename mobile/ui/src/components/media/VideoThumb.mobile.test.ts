import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import VideoThumb from './VideoThumb.vue'

/**
 * On the phone /thumb/{id} serves the video file itself (the Rust media://
 * protocol keeps no thumbnails), so a poster <img> would only pull the whole
 * file into the page to fail decoding it. The tile must skip straight to the
 * <video> path there.
 */

vi.mock('../../utils/runtime', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../utils/runtime')>()
  return { ...real, runtime: 'mobile', isMobile: true, isDesktop: false }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VideoThumb on the phone', () => {
  it('never requests the poster', async () => {
    class IdleObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('IntersectionObserver', IdleObserver as never)
    const wrapper = mount(VideoThumb, {
      props: { src: 'http://media.localhost/file/5', posterSrc: 'http://media.localhost/thumb/5' },
    })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('img').exists()).toBe(false)
    // Not in view yet (the observer never fires): the icon placeholder only.
    expect(wrapper.find('video').exists()).toBe(false)
    expect(wrapper.find('svg').exists()).toBe(true) // the placeholder icon
  })
})
