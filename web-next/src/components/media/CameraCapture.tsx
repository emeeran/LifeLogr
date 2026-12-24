import Placeholder from '../Placeholder'

export interface CameraCaptureProps {
  onCaptured?: (file: File) => void
  onClose?: () => void
  /** The webcam couldn't be used; caller opens a regular image picker. */
  onFallback?: () => void
}

/** PLACEHOLDER — replaced by the port of media/CameraCapture.vue. Props are the contract
 *  other areas compile against. */
export default function CameraCapture(_props: CameraCaptureProps) {
  return <Placeholder name="CameraCapture" />
}
