import { describe, expect, it, vi } from 'vitest'

// `urlOr` reads the module-level `isMobile` of the REAL runtime module (false
// in the test environment), so the phone's branch is selected by mocking the
// resolver itself rather than the flag.
vi.mock('../utils/runtime', async (importOriginal) => {
  const real = await importOriginal<typeof import('../utils/runtime')>()
  return { ...real, isMobile: true, urlOr: (mobileUrl: string) => mobileUrl }
})

describe('mediaApi.thumbUrl on the phone', () => {
  it('serves the media:// URL with no query — the Rust protocol ignores them', async () => {
    const { mediaApi } = await import('./media')
    expect(mediaApi.thumbUrl(7)).toBe('http://media.localhost/thumb/7')
    expect(mediaApi.thumbUrl(7, 320)).toBe('http://media.localhost/thumb/7')
  })
})
