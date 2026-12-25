import { describe, expect, it } from 'vitest'
import { portableMediaUrl, renderMarkdown } from './markdown'

describe('renderMarkdown() — the shared pipeline', () => {
  it('renders GFM-style markdown (gfm + breaks are on)', () => {
    const html = renderMarkdown('# Hi\n\n- a\n- b')
    expect(html).toContain('<h1>Hi</h1>')
    expect(html).toContain('<li>a</li>')
  })

  it('turns an escaped ENC comment into a decrypt chip (how marked emits it)', () => {
    const html = renderMarkdown('before &lt;!--ENC{c2VjcmV0}--&gt; after')
    expect(html).toContain('enc-block')
    expect(html).toContain('data-enc="c2VjcmV0"')
    expect(html).toContain('Decrypt selection')
    // The ciphertext must not survive as text.
    expect(html).not.toContain('<!--ENC{c2VjcmV0}-->')
  })

  it('turns a raw ENC comment into the same chip', () => {
    const html = renderMarkdown('<!--ENC{abc}-->')
    expect(html).toContain('data-enc="abc"')
  })

  it('keeps the data-enc attribute (sanitizer allowlist)', () => {
    const html = renderMarkdown('<!--ENC{xyz}-->')
    expect(html).toContain('data-enc="xyz"')
  })

  it('still strips dangerous markup', () => {
    const html = renderMarkdown('<script>alert(1)</script>hello')
    expect(html).not.toContain('<script')
    expect(html).toContain('hello')
  })

  it('leaves ordinary markdown untouched by the ENC substitution', () => {
    expect(renderMarkdown('plain **bold**')).toContain('<strong>bold</strong>')
  })

  it('renders preview images from the thumbnail endpoint', () => {
    const html = renderMarkdown('![A lake](/api/v1/media/7/file)')
    expect(html).toContain('src="/api/v1/media/7/thumb"')
    expect(html).toContain('alt="A lake"')
    expect(html).toContain('loading="lazy"')
    expect(html).toContain('decoding="async"')
  })

  it('keeps the full source only when the requested width exceeds the thumbnail', () => {
    const wide = renderMarkdown('![A lake](/api/v1/media/7/file?w=800&h=450)')
    expect(wide).toContain('src="/api/v1/media/7/file?w=800&amp;h=450"')
    expect(wide).not.toContain('/thumb')
  })

  it('uses the thumbnail for small requested sizes (the insert cap)', () => {
    const html = renderMarkdown('![A lake](/api/v1/media/7/file?w=480&h=320)')
    // The size query survives the rewrite: the resize composable reads the
    // wrapper's encoded size from the DOM src, and applyMediaSize matches the
    // body's /file token through it (thumb -> file normalization).
    expect(html).toContain('src="/api/v1/media/7/thumb?w=480&amp;h=320"')
  })

  it('rewrites note media to its thumbnail route too, keeping the query', () => {
    const html = renderMarkdown(
      '![Scan](/api/v1/notes/1/media/2/file?w=480&h=320)',
    )
    expect(html).toContain(
      'src="/api/v1/notes/1/media/2/thumb?w=480&amp;h=320"',
    )
    // The form the notes editor actually writes: origin-prefixed.
    const absolute = renderMarkdown(
      '![Scan](http://127.0.0.1:18765/api/v1/notes/1/media/2/file)',
    )
    expect(absolute).toContain(
      'src="http://127.0.0.1:18765/api/v1/notes/1/media/2/thumb"',
    )
  })

  it('keeps the full note source only when the requested width exceeds the thumbnail', () => {
    const html = renderMarkdown('![Scan](/api/v1/notes/1/media/2/file?w=800&h=450)')
    expect(html).toContain('src="/api/v1/notes/1/media/2/file?w=800&amp;h=450"')
    expect(html).not.toContain('/thumb')
  })
})

describe('portable (phone-captured) media URLs', () => {
  const uuid = 'ab'.repeat(16)

  it('portableMediaUrl builds the uuid form, and rejects anything else', () => {
    expect(portableMediaUrl(uuid)).toBe(`/api/v1/media/u/${uuid}/file`)
    expect(portableMediaUrl(undefined)).toBeNull()
    expect(portableMediaUrl('../etc')).toBeNull()
  })

  it('renders through the backend thumb on desktop/web, keeping the size query', () => {
    const html = renderMarkdown(`![p](/api/v1/media/u/${uuid}/file?w=480&h=320)`)
    expect(html).toContain(`/api/v1/media/u/${uuid}/thumb?w=480&amp;h=320"`)
    const wide = renderMarkdown(`![p](/api/v1/media/u/${uuid}/file?w=900&h=600)`)
    expect(wide).toContain(`/api/v1/media/u/${uuid}/file?w=900`)
  })
})

