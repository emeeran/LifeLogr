import { useEffect, useRef, useState } from 'react'
import { Film } from 'lucide-react'

export interface VideoThumbProps {
  src: string
  posterSrc: string
}

/**
 * VideoThumb — thumbnail for a video attachment tile.
 *
 * The tile is a poster <img> (the backend's cached WebP frame): no media
 * element, so no decoder is pulled into the page process. Only when there is
 * no poster (ffmpeg missing on the backend, an older backend) does a muted
 * `<video preload="metadata">` decode a frame inside the renderer instead —
 * the behaviour that once pushed the renderer into the gigabytes when a
 * timeline of these decoded at once. That element is mounted only while the
 * tile is near the viewport and unmounted again once the tile leaves. Until a
 * frame is painted the poster / video layer is transparent, and a static icon
 * placeholder matching the tile's icon styling shows through it.
 */
export default function VideoThumb({ src, posterSrc }: VideoThumbProps) {
  // Observed on the wrapper, which never unmounts: the poster and the <video>
  // swap inside it, and the observation has to survive those switches.
  const root = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [posterFailed, setPosterFailed] = useState(false)

  // Two-way on purpose: as a one-way upgrade, every tile that ever came near
  // the viewport kept its <video> (and decoder) alive for the page's lifetime.
  useEffect(() => {
    if (!root.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => setVisible(!!entries.at(-1)?.isIntersecting),
      { rootMargin: '300px' },
    )
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={root}
      className="relative w-full h-full flex items-center justify-center bg-surface-hover text-text-muted"
    >
      <Film size={20} className="text-accent/60" />
      {/* Decorative tile inside a clickable parent: alt="" and no controls. */}
      {!posterFailed ? (
        <img
          src={posterSrc}
          alt=""
          loading="lazy"
          decoding="async"
          className="absolute inset-0 w-full h-full object-cover"
          onError={() => setPosterFailed(true)}
        />
      ) : (
        visible && (
          <video
            src={src}
            muted
            preload="metadata"
            className="absolute inset-0 w-full h-full object-cover"
            onLoadedData={(e) => {
              const v = e.currentTarget
              v.currentTime = Math.min(0.1, v.duration || 0)
            }}
          />
        )
      )}
    </div>
  )
}
