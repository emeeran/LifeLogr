/**
 * MediaViewer — full-screen lightbox for images / video / audio / docs.
 *
 *  • Zoom toolbar with percentage indicator; drag-to-pan when zoomed in and
 *    double-click to toggle zoom, for images AND videos.
 *  • Caption + filename + size footer, download action, keyboard hints.
 *  • `single` prop: open one inline-embedded media (editors' preview
 *    double-click) instead of navigating an attachment list.
 *  • Images render from the cached ≤640 px /thumb endpoint while the displayed
 *    size stays within ~2× the viewport (an upscaled WebP looks fine there);
 *    the full original is only fetched once the user zooms past that or hits
 *    download — decoding a 6000-px original for a fit-to-screen view was a
 *    multi-gigabyte renderer allocation.
 */
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { mediaApi } from '../../api/media'
import { formatFileSize, isImageType } from '../../composables/useFormat'
import { useModalFocus } from '../../composables/useModalFocus'
import { useStableCallback } from '../../composables/useStableCallback'
import { useStateRef } from '../../composables/useStateRef'
import { useWatch } from '../../composables/useWatch'
import type { MediaResponse } from '../../types'
import { cx } from '../../utils/cx'
import { onSelf } from '../../utils/events'
import { isAudio, isVideo } from './mediaTypes'
import './MediaViewer.css'

export interface MediaViewerProps {
  items: MediaResponse[]
  startIndex?: number
  /** Open a single inline media (src + type) — no list navigation. */
  single?: { src: string; mediaType: string; filename?: string } | null
  /** `v-model:index` (default 0). */
  index?: number
  onUpdateIndex?: (index: number) => void
  onClose?: () => void
}

/** Zoom past which the full original is fetched (zoom 1 = fit to viewport). */
const FULL_RES_ZOOM = 2
const NO_PAN = { x: 0, y: 0 }

function typeLabelOf(t: string) {
  if (!t) return ''
  if (isImageType(t)) return 'Image'
  if (isVideo(t)) return 'Video'
  if (isAudio(t)) return 'Audio'
  return 'Document'
}

export default function MediaViewer({
  items,
  single,
  index: indexProp = 0,
  onUpdateIndex,
  onClose,
}: MediaViewerProps) {
  // Modal a11y: Tab trap + focus restore. Esc/arrows stay on the document
  // listener below (they must work while focus sits on the media itself).
  const modal = useModalFocus(true)

  // Works without `onUpdateIndex` too, like Vue's defineModel.
  const [localIndex, setLocalIndex] = useState(indexProp)
  useWatch(indexProp, setLocalIndex)
  const index = onUpdateIndex ? indexProp : localIndex

  // Refs: wheel events can outrun a render.
  const [zoom, setZoom, zoomRef] = useStateRef(1)
  const [pan, setPan] = useState(NO_PAN)
  const [dragging, setDragging] = useState(false)
  const dragStart = useRef({ x: 0, y: 0, px: 0, py: 0 })

  const current: MediaResponse | undefined = items[index]
  const fileUrl = single ? single.src : current ? mediaApi.fileUrl(current.id) : ''
  const activeType = single ? single.mediaType : (current?.media_type ?? '')
  const activeName = single ? (single.filename ?? 'media') : (current?.filename ?? '')
  const typeLabel = typeLabelOf(activeType)
  /** Zoomable in the viewer: images and videos (audio/docs have no frame). */
  const zoomable = isImageType(activeType) || isVideo(activeType)

  // What the <img>/<video>/<audio> actually decode. Images stay on the cached
  // thumbnail until zoom exceeds FULL_RES_ZOOM (≈2× viewport); everything else
  // has no thumbnail endpoint and always streams the full file.
  const displayUrl =
    !single && current && isImageType(activeType) && zoom <= FULL_RES_ZOOM
      ? mediaApi.thumbUrl(current.id)
      : fileUrl

  function goTo(next: number) {
    if (next < 0 || next >= items.length) return
    setLocalIndex(next)
    onUpdateIndex?.(next)
    resetZoom()
  }
  const prev = () => goTo(index - 1)
  const next = () => goTo(index + 1)

  function resetZoom() {
    setZoom(1)
    setPan(NO_PAN)
  }
  function zoomIn() {
    setZoom(Math.min(8, +(zoomRef.current + 0.25).toFixed(2)))
  }
  function zoomOut() {
    setZoom(Math.max(0.25, +(zoomRef.current - 0.25).toFixed(2)))
    if (zoomRef.current === 1) resetZoom()
  }

  const onKey = useStableCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') onClose?.()
    else if (e.key === 'ArrowLeft' && !single) prev()
    else if (e.key === 'ArrowRight' && !single) next()
    else if (e.key === '+' || e.key === '=') zoomIn()
    else if (e.key === '-' || e.key === '_') zoomOut()
    else if (e.key === '0') resetZoom()
  })
  const onWheel = useStableCallback((e: WheelEvent) => {
    if (!zoomable) return
    e.preventDefault()
    if (e.deltaY < 0) zoomIn()
    else zoomOut()
  })
  useEffect(() => {
    document.addEventListener('keydown', onKey)
    document.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('wheel', onWheel)
    }
  }, [onKey, onWheel])

  // Drag-to-pan for zoomed media (image or video).
  const stopDragging = () => setDragging(false)
  const zoomHandlers = {
    onPointerDown(e: PointerEvent) {
      if (zoom <= 1) return
      setDragging(true)
      dragStart.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
      ;(e.target as Element).setPointerCapture?.(e.pointerId)
    },
    onPointerMove(e: PointerEvent) {
      if (!dragging) return
      const from = dragStart.current
      setPan({ x: from.px + (e.clientX - from.x), y: from.py + (e.clientY - from.y) })
    },
    onPointerUp: stopDragging,
    onPointerCancel: stopDragging,
    onDoubleClick: () => (zoom === 1 ? zoomIn() : resetZoom()),
  }
  const zoomClass = { 'cursor-grab': zoom > 1, 'cursor-grabbing': dragging }
  const zoomStyle = { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }

  function renderMedia() {
    if (isImageType(activeType)) {
      return (
        <img
          src={displayUrl}
          alt={activeName}
          className={cx(
            'max-w-full max-h-[calc(100vh-7rem)] object-contain transition-transform duration-100',
            zoomClass,
          )}
          style={zoomStyle}
          draggable={false}
          {...zoomHandlers}
        />
      )
    }
    if (isVideo(activeType)) {
      // Native controls + zoom/pan via transform.
      return (
        <video
          src={displayUrl}
          controls
          autoPlay
          preload="metadata"
          className={cx(
            'max-w-full max-h-[calc(100vh-7rem)] rounded-lg shadow-2xl transition-transform duration-100',
            zoomClass,
          )}
          style={zoomStyle}
          {...zoomHandlers}
        >
          Your browser does not support video playback.
        </video>
      )
    }
    if (isAudio(activeType)) {
      return (
        <div className="flex flex-col items-center gap-5 px-6">
          <div className="w-28 h-28 rounded-full bg-gradient-to-br from-accent/30 to-accent/10 flex items-center justify-center shadow-lg">
            <svg viewBox="0 0 24 24" className="w-12 h-12 text-accent" fill="currentColor">
              <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
            </svg>
          </div>
          <p className="text-sm text-white/90 font-medium text-center max-w-md truncate">
            {activeName}
          </p>
          <audio
            src={displayUrl}
            controls
            autoPlay
            preload="metadata"
            className="w-80 max-w-full"
          />
        </div>
      )
    }
    return (
      <div className="flex flex-col items-center gap-4 text-white px-6">
        <div className="w-24 h-24 rounded-2xl bg-white/10 flex items-center justify-center">
          <Maximize2 size={36} className="text-white/60" />
        </div>
        <p className="text-sm text-white/80 text-center max-w-md">{activeName}</p>
        <a
          href={fileUrl}
          download={activeName}
          className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors"
        >
          <Download size={16} /> Download
        </a>
      </div>
    )
  }

  return (
    <div
      ref={modal.container}
      className="media-viewer fixed inset-0 z-50 bg-black/92 backdrop-blur-sm flex items-center justify-center select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Media viewer"
      tabIndex={-1}
      onClick={onSelf(() => onClose?.())}
      onKeyDown={modal.onKeydown}
    >
      {/* Top toolbar */}
      <div className="absolute top-0 inset-x-0 z-20 flex items-center justify-between px-4 py-3 bg-gradient-to-b from-black/70 to-transparent">
        <span className="text-[12px] text-white/80 font-medium truncate max-w-[40%]">
          {activeName}
        </span>

        <div className="flex items-center gap-1.5">
          {/* Zoom controls (images + video) */}
          {zoomable && (
            <>
              <button
                className="toolbar-btn"
                title="Zoom out (−)"
                aria-label="Zoom out"
                onClick={zoomOut}
              >
                <ZoomOut size={16} />
              </button>
              <button
                className="toolbar-btn !px-2 min-w-[3rem]"
                title="Reset zoom (0)"
                aria-label="Reset zoom"
                onClick={resetZoom}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                className="toolbar-btn"
                title="Zoom in (+)"
                aria-label="Zoom in"
                onClick={zoomIn}
              >
                <ZoomIn size={16} />
              </button>
            </>
          )}

          {(current || single) && (
            <a
              href={fileUrl}
              download={activeName}
              title="Download"
              aria-label="Download"
              className="toolbar-btn"
            >
              <Download size={16} />
            </a>
          )}
          <button
            className="toolbar-btn"
            title="Close (Esc)"
            aria-label="Close viewer"
            onClick={() => onClose?.()}
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Nav arrows */}
      {!single && index > 0 && (
        <button className="nav-btn left-4" aria-label="Previous item" onClick={prev}>
          <ChevronLeft size={26} />
        </button>
      )}
      {!single && index < items.length - 1 && (
        <button className="nav-btn right-4" aria-label="Next item" onClick={next}>
          <ChevronRight size={26} />
        </button>
      )}

      {/* Content */}
      {(current || single) && (
        <>
          {renderMedia()}

          {/* Footer: caption + position + meta */}
          <div className="absolute bottom-0 inset-x-0 z-20 px-4 py-3 bg-gradient-to-t from-black/80 to-transparent">
            {current?.caption && (
              <p className="text-center text-[13px] text-white/90 italic max-w-2xl mx-auto mb-1.5">
                “{current.caption}”
              </p>
            )}
            <div className="flex items-center justify-center gap-2 text-[11px] text-white/60">
              {single ? (
                <>
                  <span>{typeLabel}</span>
                  <span>·</span>
                  <span>double-click / +− to zoom · Esc to close</span>
                </>
              ) : (
                <>
                  <span className="font-medium text-white/80">
                    {index + 1} / {items.length}
                  </span>
                  <span>·</span>
                  <span>{typeLabel}</span>
                  <span>·</span>
                  <span>{formatFileSize(current.file_size)}</span>
                  {items.length > 1 && (
                    <>
                      <span className="hidden sm:inline">·</span>
                      <span className="hidden sm:inline">← → to navigate · Esc to close</span>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
