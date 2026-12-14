import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import VideoThumb from './VideoThumb.vue'

/**
 * LW-6.2 — a video tile must not hold a decoding <video> element unless it
 * has to: the poster <img> is the primary render, and the <video> fallback
 * (no poster) exists only while the tile is near the viewport. happy-dom has
 * no IntersectionObserver, so the suite stubs one whose instances can be
 * driven manually.
 */

let observers: FakeIntersectionObserver[] = []

class FakeIntersectionObserver {
  static callback: IntersectionObserverCallback | null = null
  observed: Element[] = []
  cb: IntersectionObserverCallback
  options?: IntersectionObserverInit
  constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.cb = cb
    this.options = options
    observers.push(this)
    FakeIntersectionObserver.callback = cb
  }
  observe(el: Element) {
    this.observed.push(el)
  }
  unobserve(el: Element) {
    this.observed = this.observed.filter((x) => x !== el)
  }
  disconnect() {
    this.observed = []
  }
  /** Test helper: report every observed element with the given visibility. */
  fire(isIntersecting: boolean) {
    this.cb(
      this.observed.map(
        (target) =>
          ({ target, isIntersecting }) as IntersectionObserverEntry,
      ),
      this as unknown as IntersectionObserver,
    )
  }
}

beforeEach(() => {
  observers = []
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver as never)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const PROPS = { src: '/media/5/file', posterSrc: '/media/5/thumb?max=320' }

async function mountThumb() {
  const wrapper = mount(VideoThumb, { props: PROPS })
  // useIntersectionObserver observes in a post-flush watcher.
  await wrapper.vm.$nextTick()
  return wrapper
}

describe('VideoThumb', () => {
  it('renders the poster image (no video element) and keeps observing while in view', async () => {
    const wrapper = await mountThumb()
    const img = wrapper.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe(PROPS.posterSrc)
    // Decorative tile inside a clickable parent.
    expect(img.attributes('alt')).toBe('')
    expect(img.attributes('loading')).toBe('lazy')
    expect(img.attributes('decoding')).toBe('async')
    expect(wrapper.find('video').exists()).toBe(false)

    // The observation targets the stable wrapper, with the viewport margin.
    expect(observers).toHaveLength(1)
    expect(observers[0].options?.rootMargin).toBe('300px')
    expect(observers[0].observed).toEqual([wrapper.element])

    // In view with a working poster: still nothing for a decoder to do.
    observers[0].fire(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('img').exists()).toBe(true)
    expect(wrapper.find('video').exists()).toBe(false)
    wrapper.unmount()
  })

  it('falls back to the muted first-frame video once the poster fails and the tile nears the viewport', async () => {
    const wrapper = await mountThumb()
    await wrapper.find('img').trigger('error')
    await wrapper.vm.$nextTick()
    // No poster and not yet in view: the icon placeholder stands in.
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('video').exists()).toBe(false)

    observers[0].fire(true)
    await wrapper.vm.$nextTick()
    const video = wrapper.find('video')
    expect(video.exists()).toBe(true)
    expect(video.attributes('src')).toBe(PROPS.src)
    expect(video.attributes('muted')).toBeDefined()
    expect(video.attributes('preload')).toBe('metadata')
    wrapper.unmount()
  })

  it('unmounts the fallback video when the tile leaves the viewport, and remounts it on return', async () => {
    const wrapper = await mountThumb()
    await wrapper.find('img').trigger('error')
    observers[0].fire(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('video').exists()).toBe(true)

    // Used to be a one-way upgrade: the element (and its decoder) then
    // stayed alive for the page's lifetime.
    observers[0].fire(false)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('video').exists()).toBe(false)

    // The observation survived the v-if switches — it sits on the wrapper.
    expect(observers).toHaveLength(1)
    observers[0].fire(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('video').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps the placeholder icon (and nothing else) while the observer reports nothing', async () => {
    const wrapper = await mountThumb()
    await wrapper.find('img').trigger('error')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('video').exists()).toBe(false)
    expect(wrapper.find('svg').exists()).toBe(true)
    expect(wrapper.text()).toBe('')
    wrapper.unmount()
  })
})
