/**
 * SplashScreen — a brief dedication shown while the app loads.
 *
 * Displays the memorial portrait with the "Ever in memory of you" title that
 * flashes once, holds for a moment, then dismisses (auto after a few seconds,
 * or on click / Escape). Shown on startup when the memorial-title feature is on.
 */
import { useState, type Ref } from 'react'
import { X } from 'lucide-react'
import memorialImg from '../../assets/tariq-memorial-tribute.jpg'
import { useMounted } from '../../composables/useMounted'
import { cx } from '../../utils/cx'
import './SplashScreen.css'

export interface SplashScreenProps {
  /** Root element, for the fade-out `Transition`. */
  ref?: Ref<HTMLDivElement>
  onDone?: () => void
}

export default function SplashScreen({ ref, onDone }: SplashScreenProps) {
  const [flash, setFlash] = useState(false)
  const done = () => onDone?.()

  useMounted(() => {
    // Trigger the one-shot title flash on the next frame (after initial paint).
    const frame = requestAnimationFrame(() => setFlash(true))
    // Hold the splash for a beat, then fade out. Short hold — this runs on
    // every startup, so a long wait gates the whole app behind a click.
    const timer = setTimeout(done, 3500)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') done()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
    }
  })

  return (
    <div
      ref={ref}
      className="splash fixed inset-0 z-[200] flex flex-col items-center justify-center bg-stone-950 px-6 cursor-pointer"
      title="Click to continue"
      onClick={done}
    >
      <h1 className={cx('splash-title', { flash })}>Ever in memory of you</h1>
      <img
        src={memorialImg}
        alt="In Loving Remembrance — Tariq Al Fayad (1997–2020)"
        className="splash-img mt-4 max-w-full object-contain rounded-md"
        style={{ filter: 'drop-shadow(0 16px 50px rgba(0, 0, 0, 0.7))' }}
        draggable={false}
      />

      <button
        type="button"
        className="close-btn absolute bottom-6 inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[12px] font-medium text-white/85 hover:text-white"
        title="Close (Esc)"
        onClick={(e) => {
          e.stopPropagation()
          done()
        }}
      >
        <X size={13} /> Close
      </button>
      <p className="absolute bottom-2 left-0 right-0 text-center text-[10px] text-white/35">
        Click anywhere or press Esc to continue
      </p>
    </div>
  )
}
