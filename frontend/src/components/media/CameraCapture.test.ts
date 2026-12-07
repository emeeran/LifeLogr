import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import CameraCapture from './CameraCapture.vue'

/** The webcam modal: asks for video only, shows a friendly message (and the
 *  file fallback) when access is refused, and stops every track on close so
 *  the webcam light goes off. */

const stop = vi.fn()
const track = { stop, getSettings: () => ({ deviceId: 'cam-1' }) }
const stream = { getTracks: () => [track], getVideoTracks: () => [track] }
let getUserMedia: ReturnType<typeof vi.fn>

beforeEach(() => {
  stop.mockReset()
  getUserMedia = vi.fn(async () => stream)
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia,
      enumerateDevices: vi.fn(async () => [
        { kind: 'videoinput', deviceId: 'cam-1', label: 'Front' },
        { kind: 'videoinput', deviceId: 'cam-2', label: 'USB' },
        { kind: 'audioinput', deviceId: 'mic', label: 'Mic' },
      ]),
    },
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  // jsdom type-checks srcObject against a MediaStream it doesn't implement.
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    writable: true,
    value: null,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CameraCapture', () => {
  it('requests video only and goes live', async () => {
    const w = mount(CameraCapture, { attachTo: document.body })
    await flushPromises()
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }))
    expect(w.find('[aria-label="Take photo"]').attributes('disabled')).toBeUndefined()
    // Two cameras → the switch button appears.
    expect(w.find('[aria-label="Switch camera"]').exists()).toBe(true)
    w.unmount()
  })

  it('stops the stream on unmount', async () => {
    const w = mount(CameraCapture, { attachTo: document.body })
    await flushPromises()
    w.unmount()
    expect(stop).toHaveBeenCalled()
  })

  it('explains a blocked camera and offers the file fallback', async () => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const w = mount(CameraCapture, { attachTo: document.body })
    await flushPromises()
    expect(w.find('[role="alert"]').text()).toContain('Camera access was blocked')
    const choose = w.findAll('button').find((b) => b.text().includes('Choose a photo'))!
    await choose.trigger('click')
    expect(w.emitted('fallback')).toBeTruthy()
    w.unmount()
  })

  it('emits close from the close button', async () => {
    const w = mount(CameraCapture, { attachTo: document.body })
    await flushPromises()
    await w.find('[aria-label="Close camera"]').trigger('click')
    expect(w.emitted('close')).toBeTruthy()
    w.unmount()
  })
})
