import { describe, expect, it, vi } from 'vitest'

vi.mock('./runtime', async (orig) => ({
  ...(await orig<typeof import('./runtime')>()),
  isMobile: true,
}))

describe('renderMarkdown on the phone', () => {
  it('serves portable media from the media:// protocol by uuid', async () => {
    const { renderMarkdown } = await import('./markdown')
    const uuid = 'ef'.repeat(16)
    const html = renderMarkdown(`![p](/api/v1/media/u/${uuid}/file?w=480&h=320)`)
    expect(html).toContain(`src="http://media.localhost/u/${uuid}?w=480&amp;h=320"`)
  })
})
