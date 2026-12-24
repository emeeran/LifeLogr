import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import {
  MAX_INLINE_MEDIA,
  kindForMime,
  useInlineMediaEmbed,
  type InlineMediaEmbedOptions,
} from './useInlineMediaEmbed'
import { useResizableMedia } from './useResizableMedia'
import { initialMediaSize } from '../utils/markdownMedia'

/**
 * The inline-media embed pipeline shared by EntryEditor and NoteEditor
 * (extracted from two near-copies). Pins: extension classification, the
 * markdown shape per media family, the File-embed flow (upload → size cap →
 * embed → gated OCR), and the shared inline-media cap that drives useResizableMedia's placeholder deferral.
 */

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))

vi.mock('../stores/toast', () => ({
  useToastStore: { getState: () => ({ error: toastError }) },
}))
// happy-dom never fires <img> load events, so the real initialMediaSize would
// hang on every image embed — control it instead and keep the rest real.
vi.mock('../utils/markdownMedia', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../utils/markdownMedia')
  >()
  return { ...actual, initialMediaSize: vi.fn() }
})

const mockedSize = vi.mocked(initialMediaSize)

interface Media {
  id: number
}

let mediaSeq = 0
function makeMedia(): Media {
  mediaSeq += 1
  return { id: mediaSeq }
}

function makeFile(name: string, type: string): File {
  return new File(['bytes'], name, { type })
}

/** Mount the hook with spied callbacks (plus overrides). */
function setupEmbed(overrides: Partial<InlineMediaEmbedOptions<Media>> = {}) {
  const applyText = vi.fn()
  const upload = vi.fn(async () => makeMedia())
  const fileUrl = vi.fn((m: Media) => `/api/v1/media/${m.id}/file`)
  const runOcr = vi.fn(async () => {})
  const showPreview = vi.fn()
  const { result } = renderHook(() =>
    useInlineMediaEmbed<Media>({ applyText, upload, fileUrl, runOcr, showPreview, ...overrides }),
  )
  return { api: result.current, applyText, upload, fileUrl, runOcr, showPreview }
}

function setAutoOcr(on: boolean) {
  localStorage.setItem('lifelogr-auto-ocr-images', JSON.stringify(on))
}

beforeEach(() => {
  toastError.mockClear()
  mockedSize.mockReset().mockResolvedValue(null)
  mediaSeq = 0
  localStorage.clear()
  setAutoOcr(false)
})

describe('extension classification', () => {
  it('maps MIME types to embed families', () => {
    expect(kindForMime('image/png')).toBe('image')
    expect(kindForMime('video/webm')).toBe('video')
    expect(kindForMime('audio/ogg')).toBe('audio')
    expect(kindForMime('application/pdf')).toBe('file')
    expect(kindForMime('')).toBe('file')
  })
})

describe('markdown embedding format', () => {
  it('embeds images as markdown and strips the extension for the alt text', () => {
    const s = setupEmbed()
    s.api.embedMarkdownFor('sunset.jpg', 'image', '/m/1/file')
    expect(s.applyText).toHaveBeenCalledWith('![sunset](/m/1/file)')
    expect(s.showPreview).toHaveBeenCalledWith('image')
  })

  it('embeds audio and video as HTML tags with preload="metadata"', () => {
    const s = setupEmbed()
    s.api.embedMarkdownFor('memo.wav', 'audio', '/m/2/file')
    s.api.embedMarkdownFor('clip.mp4', 'video', '/m/3/file')
    expect(s.applyText).toHaveBeenNthCalledWith(
      1,
      '\n<audio controls preload="metadata" src="/m/2/file"></audio>\n',
    )
    expect(s.applyText).toHaveBeenNthCalledWith(
      2,
      '\n<video controls preload="metadata" src="/m/3/file" style="max-width:100%"></video>\n',
    )
    expect(s.showPreview).toHaveBeenCalledWith('audio')
    expect(s.showPreview).toHaveBeenCalledWith('video')
  })

  it('falls back to a plain link and a "media" alt for bare extensions', () => {
    const s = setupEmbed()
    s.api.embedMarkdownFor('report.pdf', 'file', '/m/4/file')
    s.api.embedMarkdownFor('.png', 'image', '/m/5/file')
    expect(s.applyText).toHaveBeenNthCalledWith(1, '[report](/m/4/file)')
    expect(s.applyText).toHaveBeenNthCalledWith(2, '![media](/m/5/file)')
  })
})

describe('embedFile (File uploads: size cap + gated OCR)', () => {
  it('caps a large photo with ?w=&h= but OCRs against the plain URL', async () => {
    setAutoOcr(true)
    mockedSize.mockResolvedValue({ w: 480, h: 320 })
    const s = setupEmbed()
    await s.api.embedFile(makeFile('big.jpg', 'image/jpeg'))

    expect(s.upload).toHaveBeenCalledTimes(1)
    expect(s.applyText).toHaveBeenCalledWith(
      `![big](/api/v1/media/1/file?w=480&h=320)`,
    )
    expect(s.runOcr).toHaveBeenCalledWith(1, '/api/v1/media/1/file')
  })

  it('keeps the URL untouched when no cap is needed', async () => {
    const s = setupEmbed()
    await s.api.embedFile(makeFile('tiny.png', 'image/png'))
    expect(s.applyText).toHaveBeenCalledWith('![tiny](/api/v1/media/1/file)')
  })

  it('never OCRs and never size-caps non-image embeds', async () => {
    setAutoOcr(true)
    const s = setupEmbed()
    await s.api.embedFile(makeFile('memo.mp3', 'audio/mpeg'))
    expect(mockedSize).not.toHaveBeenCalled()
    expect(s.runOcr).not.toHaveBeenCalled()
    expect(s.applyText).toHaveBeenCalledWith(
      '\n<audio controls preload="metadata" src="/api/v1/media/1/file"></audio>\n',
    )
  })

  it('skips OCR when the auto-OCR setting is off', async () => {
    const s = setupEmbed()
    await s.api.embedFile(makeFile('pic.png', 'image/png'))
    expect(s.runOcr).not.toHaveBeenCalled()
  })

  it('toasts and returns null when the upload fails', async () => {
    const s = setupEmbed({
      upload: vi.fn(async () => {
        throw new Error('too large')
      }),
    })
    const media = await s.api.embedFile(makeFile('pic.png', 'image/png'))
    expect(media).toBeNull()
    expect(s.applyText).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Media upload failed: too large')
  })
})

describe('inline-media cap (over-cap placeholder deferral)', () => {
  class FakeIO {
    observed = new Set<Element>()
    cb: IntersectionObserverCallback
    constructor(cb: IntersectionObserverCallback) {
      this.cb = cb
    }
    observe(el: Element) {
      this.observed.add(el)
    }
    unobserve(el: Element) {
      this.observed.delete(el)
    }
    disconnect() {
      this.observed.clear()
    }
  }

  it('defers embeds past the shared cap to scroll-in placeholders', () => {
    vi.stubGlobal(
      'IntersectionObserver',
      FakeIO as unknown as typeof IntersectionObserver,
    )
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    localStorage.clear()

    const count = MAX_INLINE_MEDIA + 3
    const { result } = renderHook(() =>
      useResizableMedia({
        storageKey: 'test-inline-embed',
        maxInline: MAX_INLINE_MEDIA,
      }),
    )
    const root = document.createElement('div')
    for (let i = 0; i < count; i += 1) {
      const img = document.createElement('img')
      img.setAttribute('src', `/api/v1/media/${i + 1}/file`)
      root.appendChild(img)
    }
    result.current.wrapResizableMedia(root)

    const wraps = Array.from(root.querySelectorAll<HTMLElement>('.rmedia'))
    expect(wraps).toHaveLength(count)
    wraps.slice(0, MAX_INLINE_MEDIA).forEach((w) => {
      expect(w.querySelector('img')).not.toBeNull()
    })
    wraps.slice(MAX_INLINE_MEDIA).forEach((w) => {
      expect(w.querySelector('img')).toBeNull()
      expect(w.querySelector('.rmedia-deferred')?.textContent).toBe(
        'Image loads on scroll',
      )
    })

    vi.unstubAllGlobals()
  })
})
