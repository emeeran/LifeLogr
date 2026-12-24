import { useState } from 'react'
import { compressPhoto } from '../utils/compressImage'
import { useStableCallback } from './useStableCallback'

/**
 * useCameraCapture: the "Take photo" entry point shared by the journal and
 * notes editors.
 *
 * Opens `CameraCapture.tsx` (live webcam preview via getUserMedia). If the
 * webcam can't be opened, that modal offers `pickPhoto()`, a plain image
 * picker; without getUserMedia the picker opens directly.
 *
 * The caller receives the photo as a compressed WebP `File` (utils/compressImage;
 * the original when the browser can't encode WebP) and embeds it like any
 * dropped image.
 */
export function useCameraCapture(handlePhoto: (file: File) => unknown) {
  const [cameraOpen, setCameraOpen] = useState(false)

  const onPhoto = useStableCallback(async (file: File) => {
    // Through a second stable call: compression awaits, and the caller's
    // closure may have moved on by then.
    await deliver(await compressPhoto(file))
  })
  const deliver = useStableCallback(handlePhoto)

  /** Native picker; with `capture` a mobile browser opens its camera app. */
  const pickPhoto = useStableCallback((capture = false) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    if (capture) input.setAttribute('capture', 'environment')
    input.style.display = 'none'
    const cleanup = () => input.remove()
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      cleanup()
      if (file) void onPhoto(file)
    })
    input.addEventListener('cancel', cleanup)
    // Attached to the document: some webviews ignore click() on a detached input.
    document.body.appendChild(input)
    input.click()
  })

  const takePhoto = useStableCallback(() => {
    if (typeof navigator.mediaDevices?.getUserMedia === 'function') setCameraOpen(true)
    else pickPhoto(true)
  })

  const onCaptured = useStableCallback(async (file: File) => {
    setCameraOpen(false)
    await onPhoto(file)
  })

  const onFallback = useStableCallback(() => {
    setCameraOpen(false)
    pickPhoto(false)
  })

  return { cameraOpen, setCameraOpen, takePhoto, pickPhoto, onCaptured, onFallback }
}

/** `photo-20261207-143005.jpg`: local time, sortable, no spaces. */
export function photoFilename(d = new Date(), ext = 'jpg'): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    `photo-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`
  )
}
