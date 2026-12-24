import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

/** Desktop camera (caps.nativeCamera): the backend runs the webcam. The
 *  preview is its MJPEG stream, the photo its snapshot, and closing the
 *  dialog releases the camera. getUserMedia is never touched (WebKitGTK's
 *  stalls after one frame). */

vi.mock('../../utils/runtime', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../utils/runtime')>()
  return { ...real, caps: { ...real.caps, nativeCamera: true } }
})

const api = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(async () => ({ ok: true })),
  snapshot: vi.fn(async () => new Blob(['jpeg'], { type: 'image/jpeg' })),
  streamUrl: (t: string) => `http://127.0.0.1:1/api/v1/camera/stream?token=${t}`,
  devices: vi.fn(),
}))
vi.mock('../../api/camera', () => ({ cameraApi: api }))

import CameraCapture from './CameraCapture.vue'

beforeEach(() => {
  vi.clearAllMocks()
  api.start.mockResolvedValue({
    token: 'tok1',
    device: { id: 'video0', name: 'Integrated Webcam' },
    devices: [
      { id: 'video0', name: 'Integrated Webcam' },
      { id: 'video2', name: 'USB Cam' },
    ],
  })
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(() => Promise.reject(new Error('must not be used'))) },
  })
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:review')
  globalThis.URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CameraCapture (desktop, backend camera)', () => {
  it('previews the backend stream and names the camera', async () => {
    const w = mount(CameraCapture, { attachTo: document.body })
    await flushPromises()
    expect(api.start).toHaveBeenCalledWith(undefined)
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
    expect(w.get('img[alt="Camera preview"]').attributes('src')).toContain('token=tok1')
    expect(w.text()).toContain('Integrated Webcam')
    w.unmount()
  })

  it('takes the snapshot, reviews it and emits a JPEG file', async () => {
    const w = mount(CameraCapture, { attachTo: document.body })
    await flushPromises()
    await w.get('[aria-label="Take a photo"] button[aria-label="Take photo"]').trigger('click')
    await flushPromises()
    expect(api.snapshot).toHaveBeenCalledWith('tok1')
    expect(w.get('img[alt="Captured photo"]').attributes('src')).toBe('blob:review')
    await w.findAll('button').find((b) => b.text().includes('Insert photo'))!.trigger('click')
    const file = w.emitted('captured')![0][0] as File
    expect(file.type).toBe('image/jpeg')
    expect(file.name).toMatch(/^photo-\d{8}-\d{6}\.jpg$/)
    w.unmount()
  })

  it('switches to the next camera', async () => {
    const w = mount(CameraCapture, { attachTo: document.body })
    await flushPromises()
    await w.get('[aria-label="Switch camera"]').trigger('click')
    await flushPromises()
    expect(api.start).toHaveBeenLastCalledWith('video2')
    w.unmount()
  })

  it('shows the backend error and still offers a file', async () => {
    api.start.mockRejectedValueOnce(new Error('ffmpeg is not installed (sudo apt install ffmpeg)'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const w = mount(CameraCapture, { attachTo: document.body })
    await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('ffmpeg is not installed')
    expect(w.findAll('button').some((b) => b.text().includes('Choose a photo'))).toBe(true)
    w.unmount()
  })

  it('releases the camera when closed', async () => {
    const w = mount(CameraCapture, { attachTo: document.body })
    await flushPromises()
    w.unmount()
    expect(api.stop).toHaveBeenCalled()
  })
})
