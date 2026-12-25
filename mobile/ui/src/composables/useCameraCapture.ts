import { ref } from 'vue'
import { isMobile } from '../utils/runtime'
import { compressPhoto } from '../utils/compressImage'

/**
 * useCameraCapture: the "Take photo" entry point shared by the journal and
 * notes editors.
 *
 * - Phone (Android shell): an `<input type=file accept=image/* capture>` makes
 *   the webview launch the system camera app (wry's
 *   `RustWebChromeClient.onShowFileChooser`), which beats a webview camera on
 *   focus, flash and resolution.
 * - Desktop / web: opens `CameraCapture.vue` (live webcam preview via
 *   getUserMedia). If the webcam can't be opened, that modal offers
 *   `pickPhoto()`, a plain image picker.
 *
 * The caller receives the photo as a compressed WebP `File` (utils/compressImage;
 * the original when the webview can't encode WebP) and embeds it like any
 * dropped image.
 */
export function useCameraCapture(handlePhoto: (file: File) => unknown) {
  const cameraOpen = ref(false)

  async function onPhoto(file: File) {
    await handlePhoto(await compressPhoto(file))
  }

  function canUseWebcam(): boolean {
    return !isMobile && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
  }

  /** Native picker; with `capture` the phone opens its camera app. */
  function pickPhoto(capture = false) {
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
  }

  function takePhoto() {
    if (canUseWebcam()) cameraOpen.value = true
    else pickPhoto(true)
  }

  async function onCaptured(file: File) {
    cameraOpen.value = false
    await onPhoto(file)
  }

  function onFallback() {
    cameraOpen.value = false
    pickPhoto(false)
  }

  return { cameraOpen, takePhoto, pickPhoto, onCaptured, onFallback }
}

/** `photo-20261207-143005.jpg`: local time, sortable, no spaces. */
export function photoFilename(d = new Date(), ext = 'jpg'): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    `photo-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`
  )
}
