import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import {
  _resetSnipRouting,
  snipMarkdown,
  useScreenSnip,
  type ScreenSnipOptions,
} from './useScreenSnip'
import { initialMediaSize } from '../utils/markdownMedia'

/**
 * Screen snip shared by the journal and notes editors: a clip is always OCR'd
 * (regardless of the auto-OCR setting) and inserted as the recognised text
 * with the clipped image embedded BELOW it.
 */

const { toastError, toastInfo, listenMock } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  listenMock: vi.fn(),
}))

vi.mock('../stores/toast', () => ({
  useToastStore: vi.fn(() => ({ error: toastError, info: toastInfo })),
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('../utils/markdownMedia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/markdownMedia')>()
  return { ...actual, initialMediaSize: vi.fn() }
})

interface Media {
  id: number
}

function setup(over: Partial<ScreenSnipOptions<Media>> = {}) {
  const opts: ScreenSnipOptions<Media> = {
    enabled: true,
    ocrEnabled: true,
    upload: vi.fn(async () => ({ id: 7 })),
    fileUrl: (m) => `/media/${m.id}/file`,
    extractText: vi.fn(async () => 'Hello\nworld'),
    applyText: vi.fn(),
    setOcrBusy: vi.fn(),
    afterInsert: vi.fn(),
    ...over,
  }
  let api!: ReturnType<typeof useScreenSnip<Media>>
  const wrapper = mount(
    defineComponent({
      setup() {
        api = useScreenSnip(opts)
        return () => null
      },
    }),
  )
  return { opts, api: api!, wrapper }
}

const png = () => new File([new Uint8Array([1])], 'snip.png', { type: 'image/png' })

beforeEach(() => {
  vi.clearAllMocks()
  _resetSnipRouting()
  vi.mocked(initialMediaSize).mockResolvedValue(null)
})

describe('snipMarkdown', () => {
  it('puts the OCR text above the embedded image', () => {
    const md = snipMarkdown('/m/1/file', ' line one\nline two ')
    expect(md).toBe('\n\n> line one\n> line two\n\n![Screen clip](/m/1/file)\n\n')
    expect(md.indexOf('> line one')).toBeLessThan(md.indexOf('![Screen clip]'))
  })

  it('embeds only the image when there is no text', () => {
    expect(snipMarkdown('/m/1/file', '  ')).toBe('\n\n![Screen clip](/m/1/file)\n\n')
  })
})

describe('useScreenSnip', () => {
  it('uploads, always OCRs, then inserts text with the image below', async () => {
    const { opts, api, wrapper } = setup()
    await api.onSnipCropped(png())

    expect(opts.upload).toHaveBeenCalledOnce()
    expect(opts.extractText).toHaveBeenCalledWith(7)
    expect(opts.applyText).toHaveBeenCalledWith(
      '\n\n> Hello\n> world\n\n![Screen clip](/media/7/file)\n\n',
    )
    expect(opts.setOcrBusy).toHaveBeenNthCalledWith(1, true)
    expect(opts.setOcrBusy).toHaveBeenNthCalledWith(2, false)
    expect(opts.afterInsert).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('caps the embedded image size but keeps the plain URL for upload', async () => {
    vi.mocked(initialMediaSize).mockResolvedValue({ w: 800, h: 400 })
    const { opts, api, wrapper } = setup()
    await api.onSnipCropped(png())
    expect(vi.mocked(opts.applyText).mock.calls[0][0]).toContain(
      '![Screen clip](/media/7/file?w=800&h=400)',
    )
    wrapper.unmount()
  })

  it('still embeds the image when OCR fails', async () => {
    const { opts, api, wrapper } = setup({
      extractText: vi.fn(async () => {
        throw new Error('tesseract missing')
      }),
    })
    await api.onSnipCropped(png())
    expect(toastError).toHaveBeenCalledWith('OCR failed: tesseract missing')
    expect(opts.applyText).toHaveBeenCalledWith('\n\n![Screen clip](/media/7/file)\n\n')
    expect(opts.setOcrBusy).toHaveBeenLastCalledWith(false)
    wrapper.unmount()
  })

  it('skips OCR where no engine exists', async () => {
    const { opts, api, wrapper } = setup({ ocrEnabled: false })
    await api.onSnipCropped(png())
    expect(opts.extractText).not.toHaveBeenCalled()
    expect(opts.applyText).toHaveBeenCalledWith('\n\n![Screen clip](/media/7/file)\n\n')
    wrapper.unmount()
  })

  it('aborts before upload when prepareInsert declines (unsaved entry)', async () => {
    const { opts, api, wrapper } = setup({ prepareInsert: async () => false })
    await api.onSnipCropped(png())
    expect(opts.upload).not.toHaveBeenCalled()
    expect(opts.applyText).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('inserts nothing when the upload fails', async () => {
    const { opts, api, wrapper } = setup({
      upload: vi.fn(async () => {
        throw new Error('disk full')
      }),
    })
    await api.onSnipCropped(png())
    expect(toastError).toHaveBeenCalledWith('Media upload failed: disk full')
    expect(opts.extractText).not.toHaveBeenCalled()
    expect(opts.applyText).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('routes the global shortcut to the most recently mounted editor only', async () => {
    let fire: () => void = () => {}
    listenMock.mockImplementation(async (_e: string, cb: () => void) => {
      fire = cb
      return () => {}
    })
    const canA = vi.fn(() => false)
    const canB = vi.fn(() => false)
    const a = setup({ canStart: canA })
    const b = setup({ canStart: canB })
    await vi.waitFor(() => expect(listenMock).toHaveBeenCalledOnce())

    fire()
    expect(canB).toHaveBeenCalledOnce()
    expect(canA).not.toHaveBeenCalled()

    b.wrapper.unmount()
    fire()
    expect(canA).toHaveBeenCalledOnce()
    a.wrapper.unmount()
  })
})

describe('useScreenSnip capture', () => {
  async function mockInvoke(precropped: boolean | Error) {
    const core = await import('@tauri-apps/api/core')
    vi.mocked(core.invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'capture_screen') return new Uint8Array([1, 2]).buffer
      if (precropped instanceof Error) throw precropped
      return precropped
    })
  }

  it('shows the crop overlay for a full-screen capture', async () => {
    await mockInvoke(false)
    const { opts, api, wrapper } = setup()
    await api.startSnip()
    expect(api.snipping.value).toBe(true)
    expect(opts.upload).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('skips the overlay when GNOME already cropped the region', async () => {
    await mockInvoke(true)
    const { opts, api, wrapper } = setup()
    await api.startSnip()
    expect(api.snipping.value).toBe(false)
    expect(opts.upload).toHaveBeenCalledOnce()
    expect(opts.applyText).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('falls back to the overlay when the shell lacks the precropped command', async () => {
    await mockInvoke(new Error('unknown command'))
    const { opts, api, wrapper } = setup()
    await api.startSnip()
    expect(api.snipping.value).toBe(true)
    expect(opts.upload).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
