/**
 * CameraCapture: live webcam preview → snapshot → review → emit a JPEG File.
 *
 * Mounted only while open (see composables/useCameraCapture.ts); the camera is
 * released on unmount so the webcam light goes off as soon as the dialog
 * closes.
 *
 * Keys: Space/Enter takes the photo (or confirms the review), Esc closes.
 */
import { Fragment, useRef, useState, type KeyboardEvent } from 'react'
import { Camera, Check, ImageUp, Loader, RefreshCw, SwitchCamera, Timer, X } from 'lucide-react'
import { photoFilename } from '../../composables/useCameraCapture'
import { useModalFocus } from '../../composables/useModalFocus'
import { useMounted } from '../../composables/useMounted'
import { useStateRef } from '../../composables/useStateRef'
import { cx } from '../../utils/cx'
import { onSelf } from '../../utils/events'

export interface CameraCaptureProps {
  onCaptured?: (file: File) => void
  onClose?: () => void
  /** The webcam couldn't be used; caller opens a regular image picker. */
  onFallback?: () => void
}

interface Device {
  id: string
  label: string
}

type Phase = 'starting' | 'live' | 'countdown' | 'review' | 'error'

function describeError(e: unknown): string {
  const name = (e as { name?: string })?.name
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Camera access was blocked. Allow camera access for LifeSuvadi, or choose an existing photo instead.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'No camera was found on this device.'
  if (name === 'NotReadableError' || name === 'AbortError')
    return 'The camera is busy. Close any other app using it and try again.'
  return 'The camera could not be started.'
}

export default function CameraCapture({ onCaptured, onClose, onFallback }: CameraCaptureProps) {
  const [phase, setPhase, phaseRef] = useStateRef<Phase>('starting')
  const [errorText, setErrorText] = useState('')
  const [devices, setDevices, devicesRef] = useStateRef<Device[]>([])
  const [deviceIndex, setDeviceIndex] = useState(0)
  const [selfTimer, setSelfTimer] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const [reviewUrl, setReviewUrl, reviewUrlRef] = useStateRef<string | null>(null)
  const [busy, setBusy, busyRef] = useStateRef(false)
  const video = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const reviewBlob = useRef<Blob | null>(null)
  const countdownTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  /** Bumped by every start and by unmounting; a start that resolves under a
   *  newer number releases its camera again. */
  const session = useRef(0)

  const modal = useModalFocus(true, onClose)

  function stopStream() {
    stream.current?.getTracks().forEach((t) => t.stop())
    stream.current = null
  }

  async function start(deviceId?: string) {
    const mine = ++session.current
    stopStream()
    setPhase('starting')
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
          : { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
      })
      if (mine !== session.current) {
        s.getTracks().forEach((t) => t.stop())
        return
      }
      stream.current = s
      if (video.current) {
        video.current.srcObject = s
        await video.current.play().catch((e: unknown) => {
          console.warn('[CameraCapture] video.play() failed:', e)
        })
      }
      // Labels/ids are only populated once permission was granted.
      if (!devicesRef.current.length) {
        const all = await navigator.mediaDevices.enumerateDevices()
        if (mine !== session.current) return
        const cameras = all
          .filter((d) => d.kind === 'videoinput')
          .map((d) => ({ id: d.deviceId, label: d.label }))
        setDevices(cameras)
        const current = s.getVideoTracks()[0]?.getSettings().deviceId
        setDeviceIndex(Math.max(0, cameras.findIndex((d) => d.id === current)))
      }
      if (mine === session.current) setPhase('live')
    } catch (e: unknown) {
      if (mine !== session.current) return
      console.warn('[CameraCapture] camera start failed:', e)
      setErrorText(describeError(e))
      setPhase('error')
    }
  }

  function switchCamera() {
    if (devices.length < 2) return
    const next = (deviceIndex + 1) % devices.length
    setDeviceIndex(next)
    void start(devices[next].id)
  }

  function dropReview() {
    if (reviewUrlRef.current) URL.revokeObjectURL(reviewUrlRef.current)
    setReviewUrl(null)
    reviewBlob.current = null
  }

  function showReview(blob: Blob) {
    dropReview()
    reviewBlob.current = blob
    setReviewUrl(URL.createObjectURL(blob))
    setPhase('review')
  }

  function captureFailed(e?: unknown) {
    if (e) console.warn('[CameraCapture] capture failed:', e)
    setErrorText('The photo could not be captured.')
    setPhase('error')
  }

  async function snap() {
    const mine = session.current
    setBusy(true)
    try {
      const v = video.current
      if (!v || !v.videoWidth) return
      const canvas = document.createElement('canvas')
      canvas.width = v.videoWidth
      canvas.height = v.videoHeight
      canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92))
      if (mine !== session.current) return
      if (blob) showReview(blob)
      else captureFailed()
    } catch (e: unknown) {
      captureFailed(e)
    } finally {
      setBusy(false)
    }
  }

  function clearCountdown() {
    if (countdownTimer.current) clearInterval(countdownTimer.current)
    countdownTimer.current = null
  }

  function shoot() {
    if (phaseRef.current !== 'live' || busyRef.current) return
    if (!selfTimer) {
      void snap()
      return
    }
    setPhase('countdown')
    let left = 3
    setCountdown(left)
    countdownTimer.current = setInterval(() => {
      left -= 1
      setCountdown(left)
      if (left <= 0) {
        clearCountdown()
        setPhase('live')
        void snap()
      }
    }, 1000)
  }

  function retake() {
    dropReview()
    if (stream.current) setPhase('live')
    else void start(devices[deviceIndex]?.id)
  }

  function insertPhoto() {
    if (!reviewBlob.current) return
    onCaptured?.(new File([reviewBlob.current], photoFilename(), { type: 'image/jpeg' }))
  }

  function onKeydown(e: KeyboardEvent) {
    const onButton = (e.target as HTMLElement).tagName === 'BUTTON'
    if ((e.key === ' ' || e.key === 'Enter') && !onButton) {
      e.preventDefault()
      if (phase === 'live') shoot()
      else if (phase === 'review') insertPhoto()
      return
    }
    modal.onKeydown(e)
  }

  useMounted(() => {
    void start()
    return () => {
      session.current += 1
      clearCountdown()
      stopStream()
      dropReview()
    }
  })

  const currentLabel = devices[deviceIndex]?.label || ''
  const previewing = phase === 'live' || phase === 'countdown' || phase === 'starting'

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-black/60"
      onClick={onSelf(() => onClose?.())}
    >
      <div
        ref={modal.container}
        role="dialog"
        aria-modal="true"
        aria-label="Take a photo"
        tabIndex={-1}
        className="bg-surface border border-border rounded-xl shadow-2xl overflow-hidden w-[min(720px,94vw)] outline-none"
        onKeyDown={onKeydown}
      >
        <div className="flex items-center justify-between px-3 py-2 border-b border-border">
          <div className="flex items-center gap-2 text-[13px] font-medium text-text-primary">
            <Camera size={14} className="text-accent" aria-hidden="true" />
            Take a photo
            {currentLabel && (
              <span className="text-[11px] font-normal text-text-muted truncate max-w-[16rem]">
                {currentLabel}
              </span>
            )}
          </div>
          <button
            className="p-1 rounded text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer"
            aria-label="Close camera"
            onClick={() => onClose?.()}
          >
            <X size={14} />
          </button>
        </div>

        <div className="relative bg-black aspect-video flex items-center justify-center">
          <video
            ref={video}
            style={{ display: previewing ? undefined : 'none' }}
            className="w-full h-full object-contain"
            autoPlay
            muted
            playsInline
            aria-label="Camera preview"
          />
          {phase === 'review' && reviewUrl && (
            <img src={reviewUrl} alt="Captured photo" className="w-full h-full object-contain" />
          )}
          {phase === 'starting' && (
            <div className="absolute inset-0 flex items-center justify-center gap-2 text-white/80 text-[12px]">
              <Loader size={16} className="animate-spin" aria-hidden="true" /> Starting camera…
            </div>
          )}
          {phase === 'countdown' && (
            <div
              className="absolute inset-0 flex items-center justify-center text-white text-7xl font-semibold drop-shadow-lg"
              aria-live="assertive"
            >
              {countdown}
            </div>
          )}
          {phase === 'error' && (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center"
              role="alert"
            >
              <p className="text-[13px] text-white/90">{errorText}</p>
              <div className="flex gap-2">
                <button
                  className="px-3 py-1.5 rounded bg-white/10 text-white text-[12px] hover:bg-white/20 cursor-pointer inline-flex items-center gap-1.5"
                  onClick={() => void start(devices[deviceIndex]?.id)}
                >
                  <RefreshCw size={12} /> Try again
                </button>
                <button
                  className="px-3 py-1.5 rounded bg-accent text-white text-[12px] hover:bg-accent-hover cursor-pointer inline-flex items-center gap-1.5"
                  onClick={() => onFallback?.()}
                >
                  <ImageUp size={12} /> Choose a photo
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 px-3 py-2.5 border-t border-border">
          {phase === 'review' ? (
            <Fragment key="review">
              <button
                className="px-3 py-1.5 rounded text-[12px] text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer inline-flex items-center gap-1.5"
                onClick={retake}
              >
                <RefreshCw size={13} /> Retake
              </button>
              <div className="flex-1" />
              <button
                className="px-4 py-1.5 rounded bg-accent text-white text-[12px] font-medium hover:bg-accent-hover cursor-pointer inline-flex items-center gap-1.5"
                onClick={insertPhoto}
              >
                <Check size={13} /> Insert photo
              </button>
            </Fragment>
          ) : (
            <Fragment key="capture">
              <button
                className={cx(
                  'p-1.5 rounded cursor-pointer transition-colors inline-flex items-center gap-1 text-[11px]',
                  selfTimer
                    ? 'bg-accent/20 text-accent'
                    : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover',
                )}
                aria-pressed={selfTimer}
                title="3-second self-timer"
                onClick={() => setSelfTimer(!selfTimer)}
              >
                <Timer size={14} /> 3s
              </button>
              {devices.length > 1 && (
                <button
                  className="p-1.5 rounded text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer"
                  title="Switch camera"
                  aria-label="Switch camera"
                  disabled={phase !== 'live'}
                  onClick={switchCamera}
                >
                  <SwitchCamera size={14} />
                </button>
              )}
              <div className="flex-1" />
              <button
                className="h-10 w-10 rounded-full bg-accent text-white hover:bg-accent-hover cursor-pointer flex items-center justify-center disabled:opacity-50 disabled:cursor-default"
                disabled={phase !== 'live' || busy}
                aria-label="Take photo"
                title="Take photo (Space)"
                onClick={shoot}
              >
                <Camera size={18} />
              </button>
              <div className="flex-1" />
              <button
                className="px-2 py-1.5 rounded text-[11px] text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer inline-flex items-center gap-1"
                title="Choose an existing photo instead"
                onClick={() => onFallback?.()}
              >
                <ImageUp size={13} /> From file
              </button>
            </Fragment>
          )}
        </div>
      </div>
    </div>
  )
}
