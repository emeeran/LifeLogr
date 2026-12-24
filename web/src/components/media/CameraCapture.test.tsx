import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import CameraCapture, { type CameraCaptureProps } from './CameraCapture'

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
  // The DOM shim type-checks srcObject against a MediaStream it doesn't implement.
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    writable: true,
    value: null,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function mount(props: CameraCaptureProps = {}) {
  const view = render(<CameraCapture {...props} />)
  await act(async () => {
    await new Promise((r) => setTimeout(r))
  })
  return view
}

describe('CameraCapture', () => {
  it('requests video only and goes live', async () => {
    await mount()
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }))
    expect(screen.getByLabelText('Take photo').hasAttribute('disabled')).toBe(false)
    // Two cameras → the switch button appears.
    expect(screen.queryByLabelText('Switch camera')).toBeTruthy()
  })

  it('stops the stream on unmount', async () => {
    const { unmount } = await mount()
    unmount()
    expect(stop).toHaveBeenCalled()
  })

  it('explains a blocked camera and offers the file fallback', async () => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const onFallback = vi.fn()
    await mount({ onFallback })
    expect(screen.getByRole('alert').textContent).toContain('Camera access was blocked')
    fireEvent.click(screen.getByText('Choose a photo'))
    expect(onFallback).toHaveBeenCalled()
  })

  it('emits close from the close button', async () => {
    const onClose = vi.fn()
    await mount({ onClose })
    fireEvent.click(screen.getByLabelText('Close camera'))
    expect(onClose).toHaveBeenCalled()
  })
})
