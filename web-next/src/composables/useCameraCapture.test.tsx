import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

/** The webcam modal opens whenever getUserMedia exists; without it the native
 *  file input is used, with `capture` so a mobile browser opens its camera. */

const compress = vi.hoisted(() => ({ compressPhoto: vi.fn(async (f: File) => f) }))
vi.mock('../utils/compressImage', () => compress)

import { photoFilename, useCameraCapture } from './useCameraCapture'

function stubMediaDevices(present: boolean) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: present ? { getUserMedia: vi.fn() } : undefined,
  })
}
const setup = (onPhoto: (file: File) => unknown = vi.fn()) =>
  renderHook(() => useCameraCapture(onPhoto)).result

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  compress.compressPhoto.mockClear()
})

describe('useCameraCapture', () => {
  it('opens the webcam modal when getUserMedia exists', () => {
    stubMediaDevices(true)
    const cam = setup()
    act(() => cam.current.takePhoto())
    expect(cam.current.cameraOpen).toBe(true)
    expect(document.querySelector('input[type=file]')).toBeNull()
  })

  it('falls back to the native input without getUserMedia', () => {
    stubMediaDevices(false)
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    const cam = setup()
    act(() => cam.current.takePhoto())
    expect(cam.current.cameraOpen).toBe(false)
    expect(document.querySelector('input[capture]')).not.toBeNull()
  })

  it('hands the picked file to the caller and removes the input', async () => {
    stubMediaDevices(false)
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    const onPhoto = vi.fn()
    const cam = setup(onPhoto)
    cam.current.pickPhoto()
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!
    expect(input.hasAttribute('capture')).toBe(false)
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' })
    const small = new File(['y'], 'a.webp', { type: 'image/webp' })
    compress.compressPhoto.mockResolvedValueOnce(small)
    Object.defineProperty(input, 'files', { value: [file] })
    input.dispatchEvent(new Event('change'))
    await vi.waitFor(() => expect(onPhoto).toHaveBeenCalledWith(small))
    expect(compress.compressPhoto).toHaveBeenCalledWith(file)
    expect(document.querySelector('input[type=file]')).toBeNull()
  })

  it('compresses the photo before handing it over', async () => {
    const small = new File(['y'], 'p.webp', { type: 'image/webp' })
    compress.compressPhoto.mockResolvedValueOnce(small)
    const onPhoto = vi.fn()
    const cam = setup(onPhoto)
    const file = new File(['x'], 'p.jpg', { type: 'image/jpeg' })
    await act(() => cam.current.onCaptured(file))
    expect(compress.compressPhoto).toHaveBeenCalledWith(file)
    expect(onPhoto).toHaveBeenCalledWith(small)
  })

  it('onCaptured closes the modal and forwards the photo', async () => {
    stubMediaDevices(true)
    const onPhoto = vi.fn()
    const cam = setup(onPhoto)
    act(() => cam.current.takePhoto())
    const file = new File(['x'], 'p.jpg', { type: 'image/jpeg' })
    await act(() => cam.current.onCaptured(file))
    expect(cam.current.cameraOpen).toBe(false)
    expect(onPhoto).toHaveBeenCalledWith(file)
  })
})

describe('photoFilename', () => {
  it('is a sortable local timestamp', () => {
    expect(photoFilename(new Date(2026, 11, 7, 9, 5, 3))).toBe('photo-20261207-090503.jpg')
  })
})
