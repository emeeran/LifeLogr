import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import VideoThumb from './VideoThumb'

/**
 * LW-6.2 — a video tile must not hold a decoding <video> element unless it
 * has to: the poster <img> is the primary render, and the <video> fallback
 * (no poster) exists only while the tile is near the viewport. happy-dom has
 * no IntersectionObserver, so the suite stubs one whose instances can be
 * driven manually.
 */

let observers: FakeIntersectionObserver[] = []

class FakeIntersectionObserver {
  observed: Element[] = []
  cb: IntersectionObserverCallback
  options?: IntersectionObserverInit
  constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.cb = cb
    this.options = options
    observers.push(this)
  }
  observe(el: Element) {
    this.observed.push(el)
  }
  disconnect() {
    this.observed = []
  }
  /** Test helper: report every observed element with the given visibility. */
  fire(isIntersecting: boolean) {
    act(() =>
      this.cb(
        this.observed.map((target) => ({ target, isIntersecting }) as IntersectionObserverEntry),
        this as unknown as IntersectionObserver,
      ),
    )
  }
}

beforeEach(() => {
  observers = []
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const PROPS = { src: '/media/5/file', posterSrc: '/media/5/thumb?max=320' }

function mountThumb() {
  const { container } = render(<VideoThumb {...PROPS} />)
  return {
    root: container.firstElementChild!,
    img: () => container.querySelector('img'),
    video: () => container.querySelector('video'),
    icon: () => container.querySelector('svg'),
  }
}

describe('VideoThumb', () => {
  it('renders the poster image (no video element) and keeps observing while in view', () => {
    const tile = mountThumb()
    const img = tile.img()!
    expect(img.getAttribute('src')).toBe(PROPS.posterSrc)
    // Decorative tile inside a clickable parent.
    expect(img.getAttribute('alt')).toBe('')
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(img.getAttribute('decoding')).toBe('async')
    expect(tile.video()).toBeNull()

    // The observation targets the stable wrapper, with the viewport margin.
    expect(observers).toHaveLength(1)
    expect(observers[0].options?.rootMargin).toBe('300px')
    expect(observers[0].observed).toEqual([tile.root])

    // In view with a working poster: still nothing for a decoder to do.
    observers[0].fire(true)
    expect(tile.img()).toBeTruthy()
    expect(tile.video()).toBeNull()
  })

  it('falls back to the muted first-frame video once the poster fails and the tile nears the viewport', () => {
    const tile = mountThumb()
    fireEvent.error(tile.img()!)
    // No poster and not yet in view: the icon placeholder stands in.
    expect(tile.img()).toBeNull()
    expect(tile.video()).toBeNull()

    observers[0].fire(true)
    const video = tile.video()!
    expect(video.getAttribute('src')).toBe(PROPS.src)
    expect(video.muted).toBe(true)
    expect(video.getAttribute('preload')).toBe('metadata')
  })

  it('unmounts the fallback video when the tile leaves the viewport, and remounts it on return', () => {
    const tile = mountThumb()
    fireEvent.error(tile.img()!)
    observers[0].fire(true)
    expect(tile.video()).toBeTruthy()

    // Used to be a one-way upgrade: the element (and its decoder) then
    // stayed alive for the page's lifetime.
    observers[0].fire(false)
    expect(tile.video()).toBeNull()

    // The observation survived the swaps — it sits on the wrapper.
    expect(observers).toHaveLength(1)
    observers[0].fire(true)
    expect(tile.video()).toBeTruthy()
  })

  it('keeps the placeholder icon (and nothing else) while the observer reports nothing', () => {
    const tile = mountThumb()
    fireEvent.error(tile.img()!)
    expect(tile.video()).toBeNull()
    expect(tile.icon()).toBeTruthy()
    expect(tile.root.textContent).toBe('')
  })
})
