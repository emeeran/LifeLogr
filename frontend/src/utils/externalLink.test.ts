import { afterEach, describe, expect, it, vi } from 'vitest'

import { installExternalLinkInterceptor, isExternalHref } from './externalLink'

describe('isExternalHref', () => {
  it('accepts absolute http(s)/mailto/tel URLs (handed to the OS)', () => {
    expect(isExternalHref('https://example.com')).toBe(true)
    expect(isExternalHref('http://example.com/path')).toBe(true)
    expect(isExternalHref('mailto:user@example.com')).toBe(true)
    expect(isExternalHref('tel:+12025550100')).toBe(true)
  })

  it('rejects relative / anchor / query links so vue-router keeps handling them', () => {
    // Regression guard: treating these as external would preventDefault() the
    // click and break all in-app navigation (see the docstring).
    expect(isExternalHref('/settings')).toBe(false)
    expect(isExternalHref('notes/1')).toBe(false)
    expect(isExternalHref('#anchor')).toBe(false)
    expect(isExternalHref('?q=1')).toBe(false)
  })

  it('rejects empty / null-ish input', () => {
    expect(isExternalHref('')).toBe(false)
    expect(isExternalHref(null as unknown as string)).toBe(false)
    expect(isExternalHref(undefined as unknown as string)).toBe(false)
  })
})

describe('installExternalLinkInterceptor', () => {
  let cleanup = () => {}
  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  /** Click a link and report who saw it: our opener and a <body> listener,
   *  which is where the Tauri plugins install their own link handler. */
  function click(href: string, attrs = '') {
    const open = vi.fn()
    const body = vi.fn((e: Event) => e.preventDefault())
    vi.stubGlobal('open', open)
    cleanup = installExternalLinkInterceptor()
    document.body.addEventListener('click', body, { once: true })
    document.body.innerHTML = `<a href="${href}" ${attrs}><b>x</b></a>`
    document.querySelector('b')!.click()
    document.body.removeEventListener('click', body)
    return { opened: open.mock.calls.length, body: body.mock.calls.length }
  }

  it('opens an external link once, hiding the click from the Tauri plugins', () => {
    expect(click('https://example.com', 'target="_blank"')).toEqual({ opened: 1, body: 0 })
  })

  it('leaves in-app links alone', () => {
    expect(click('#section')).toEqual({ opened: 0, body: 1 })
  })
})
