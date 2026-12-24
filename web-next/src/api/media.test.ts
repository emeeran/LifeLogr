import { describe, expect, it } from 'vitest'
import { mediaApi } from './media'

/**
 * Tile-sized variants of the cached thumbnail. A ≤640 px thumbnail shown at
 * ~100 px still decodes a 640 px bitmap, so tiles ask for a smaller `max`.
 */

describe('mediaApi.thumbUrl', () => {
  it('keeps the default (≤640px) URL unchanged when no max is given', () => {
    expect(mediaApi.thumbUrl(7)).toBe('/api/v1/media/7/thumb')
  })

  it('appends ?max=<px> for a smaller thumbnail', () => {
    expect(mediaApi.thumbUrl(7, 320)).toBe(
      '/api/v1/media/7/thumb?max=320',
    )
  })
})
