import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mediaApi } from '../api/media'
import { useToastStore } from '../stores/toast'
import { resetStores } from '../test/stores'
import { useAttachments } from './useAttachments'

vi.mock('../api/media', async () => {
  const { makeMediaApiMock } = await import('../test/apiMocks')
  return { mediaApi: makeMediaApiMock() }
})

const image = { id: 1, media_type: 'image/png' }
const pdf = { id: 2, media_type: 'application/pdf' }
const refreshAll = vi.fn()
const file = new File(['x'], 'x.pdf', { type: 'application/pdf' })

function mount(id = 42) {
  return renderHook(() => useAttachments(() => id > 0, () => id, refreshAll)).result
}

beforeEach(() => {
  vi.clearAllMocks()
  resetStores(useToastStore)
})

describe('useAttachments', () => {
  it('lists only non-image media, and nothing for an unsaved entry', async () => {
    vi.mocked(mediaApi.listByEntry).mockResolvedValue([image, pdf] as never)
    const hook = mount()
    await act(() => hook.current.loadAttachments())
    expect(hook.current.attachments).toEqual([pdf])

    vi.mocked(mediaApi.listByEntry).mockClear()
    const unsaved = mount(-1)
    await act(() => unsaved.current.loadAttachments())
    expect(unsaved.current.attachments).toEqual([])
    expect(mediaApi.listByEntry).not.toHaveBeenCalled()
  })

  it('uploads and removes, refreshing the views', async () => {
    vi.mocked(mediaApi.upload).mockResolvedValue(pdf as never)
    const hook = mount()
    await act(() => hook.current.handleFileUpload([file]))
    expect(mediaApi.upload).toHaveBeenCalledWith(42, file)
    expect(hook.current.attachments).toEqual([pdf])
    await act(() => hook.current.removeAttachment(2))
    expect(hook.current.attachments).toEqual([])
    expect(refreshAll).toHaveBeenCalledTimes(2)
  })

  it('toasts a failed upload and keeps the list', async () => {
    vi.mocked(mediaApi.upload).mockRejectedValue(new Error('too big'))
    const hook = mount()
    await act(() => hook.current.handleFileUpload([file]))
    expect(hook.current.attachments).toEqual([])
    expect(useToastStore.getState().toasts[0].message).toBe('Upload failed: too big')
  })
})
