/**
 * MemorialTribute — a minimal, full-page dedication.
 *
 * The tribute image is shown in full on a dark matting (nothing cropped, so
 * the dates and message stay visible), with generous padding around it. A
 * single glass dock holds the participatory elements and is **draggable** —
 * place it anywhere over the memorial; the position persists. The dock fades
 * in on hover / keyboard focus and hides otherwise, leaving the artwork
 * undisturbed.
 *
 *  • Interactive candle — click to light or extinguish (a ritual of
 *    remembrance). When lit, a warm glow washes the scene. Persists.
 *  • Rotating tributes — your own short lines fade-rotate in the dock;
 *    editable via Personalize, persisted locally.
 *  • Respects `prefers-reduced-motion`.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { Check, Move, Pencil, Plus, X } from 'lucide-react'
import { useLocalStorage } from '../../composables/useLocalStorage'
import { useMounted, useUnmounted } from '../../composables/useMounted'
import { useStableCallback } from '../../composables/useStableCallback'
import { cx } from '../../utils/cx'
import Transition from '../common/Transition'
import './MemorialTribute.css'

const DEFAULT_TRIBUTES = [
  'Forever in our hearts.',
  'Gone from our sight, never from our love.',
  'Your light still guides us.',
  'In every page written, you are remembered.',
  'Cherished today, tomorrow, always.',
]

export interface MemorialTributeProps {
  image?: string
}

export default function MemorialTribute({ image }: MemorialTributeProps) {
  // ── Persisted content ──
  const [tributeLines, setTributeLines] = useLocalStorage(
    'lifelogr-memorial-tributes',
    DEFAULT_TRIBUTES,
  )
  const [candleLit, setCandleLit] = useLocalStorage('lifelogr-memorial-candle-lit', true)
  const [memorialTitle, setMemorialTitle] = useLocalStorage('lifelogr-memorial-title', true)
  // Dock position stored as the dock *centre* in % of the container.
  const [dockPos, setDockPos] = useLocalStorage('lifelogr-memorial-dock-pos', { x: 50, y: 90 })

  // ── Personalize sheet ──
  const [showPersonalize, setShowPersonalize] = useState(false)
  const [flash, setFlash] = useState(false)
  const [newTribute, setNewTribute] = useState('')

  function addTribute() {
    const t = newTribute.trim()
    if (t) {
      setTributeLines((lines) => [...lines, t])
      setNewTribute('')
    }
  }
  function removeTribute(i: number) {
    setTributeLines((lines) => lines.filter((_, idx) => idx !== i))
  }
  function moveTribute(i: number, dir: -1 | 1) {
    const arr = [...tributeLines]
    const j = i + dir
    if (j < 0 || j >= arr.length) return
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
    setTributeLines(arr)
  }

  // ── Rotating tributes (non-empty lines only) ──
  const tributes = useMemo(
    () => tributeLines.map((t) => t.trim()).filter(Boolean),
    [tributeLines],
  )
  const [rotation, setRotation] = useState(0)
  // Lines may have been removed since the last tick.
  const tributeIndex = rotation < tributes.length ? rotation : 0
  useEffect(() => {
    const count = tributes.length
    setRotation((i) => (i < count ? i : 0))
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduce || count < 2) return
    const timer = setInterval(() => setRotation((i) => (i + 1) % count), 5000)
    return () => clearInterval(timer)
  }, [tributes])
  // Fade the old line out before the next one fades in: `shownTribute` is the
  // line on screen and follows `tributeKey` once the old line has left.
  const tributeKey = tributes.length ? String(tributeIndex) : 'empty'
  const [shownTribute, setShownTribute] = useState(tributeKey)

  // ── Draggable dock ──
  const memorialEl = useRef<HTMLDivElement>(null)
  const dockEl = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const dragOffset = useRef({ x: 0, y: 0 }) // pointer offset from dock centre (px)

  function clampDock() {
    const cont = memorialEl.current
    const dock = dockEl.current
    if (!cont || !dock) return
    const halfW = (dock.offsetWidth / 2 / cont.clientWidth) * 100
    const halfH = (dock.offsetHeight / 2 / cont.clientHeight) * 100
    const x = Math.max(halfW, Math.min(dockPos.x, 100 - halfW))
    const y = Math.max(halfH, Math.min(dockPos.y, 100 - halfH))
    if (x !== dockPos.x || y !== dockPos.y) setDockPos({ x, y })
  }

  const onDragMove = useStableCallback((e: PointerEvent) => {
    const cont = memorialEl.current
    const dock = dockEl.current
    if (!cont || !dock) return
    const cRect = cont.getBoundingClientRect()
    const halfW = dock.offsetWidth / 2
    const halfH = dock.offsetHeight / 2
    let cx = e.clientX - dragOffset.current.x
    let cy = e.clientY - dragOffset.current.y
    cx = Math.max(cRect.left + halfW, Math.min(cx, cRect.right - halfW))
    cy = Math.max(cRect.top + halfH, Math.min(cy, cRect.bottom - halfH))
    setDockPos({
      x: ((cx - cRect.left) / cRect.width) * 100,
      y: ((cy - cRect.top) / cRect.height) * 100,
    })
  })
  const onDragEnd = useStableCallback(() => {
    setDragging(false)
    window.removeEventListener('pointermove', onDragMove)
  })
  function onDragStart(e: ReactPointerEvent) {
    const dock = dockEl.current
    if (!dock) return
    e.preventDefault()
    const dRect = dock.getBoundingClientRect()
    dragOffset.current = {
      x: e.clientX - (dRect.left + dRect.width / 2),
      y: e.clientY - (dRect.top + dRect.height / 2),
    }
    setDragging(true)
    window.addEventListener('pointermove', onDragMove)
    window.addEventListener('pointerup', onDragEnd, { once: true })
  }

  useMounted(() => {
    clampDock()
    // Play the title flash once per load (when the title is enabled).
    if (memorialTitle) setFlash(true)
  })
  useUnmounted(() => {
    window.removeEventListener('pointermove', onDragMove)
    window.removeEventListener('pointerup', onDragEnd)
  })

  const candleAction = candleLit ? 'Extinguish candle' : 'Light a candle'
  const personalizeAction = showPersonalize ? 'Done' : 'Personalize tributes'

  return (
    <div
      ref={memorialEl}
      className={cx(
        'memorial relative h-full w-full overflow-hidden bg-stone-950 flex flex-col p-5 sm:p-8 lg:p-10',
        { lit: candleLit },
      )}
    >
      {/* Dedication title (flashes once on load) */}
      {memorialTitle && (
        <div className="title-area shrink-0 text-center pb-2 sm:pb-3">
          <h2 className={cx('memorial-title', { flash })}>Ever in memory of you</h2>
        </div>
      )}

      {/* Tribute image (contained, full artwork visible — nothing cropped) */}
      <div className="image-area flex-1 min-h-0 flex items-center justify-center">
        {image && (
          <img
            src={image}
            alt="In Loving Remembrance — Tariq Al Fayad (1997–2020)"
            className="art max-w-full max-h-full object-contain rounded-md"
            style={{ filter: 'drop-shadow(0 12px 40px rgba(0, 0, 0, 0.6))' }}
            draggable={false}
          />
        )}
      </div>

      {/* Warm candlelight wash */}
      <div className={cx('warm-glow', { on: candleLit })} aria-hidden="true" />

      {/* Draggable, auto-hiding dock */}
      <div
        ref={dockEl}
        className={cx('dock absolute z-10 w-max max-w-[92%]', {
          'force-show': showPersonalize || dragging,
        })}
        style={{ left: `${dockPos.x}%`, top: `${dockPos.y}%` }}
      >
        <div
          className={cx(
            'glass rounded-2xl flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-2.5',
            dragging && 'cursor-grabbing',
          )}
        >
          {/* Drag handle */}
          <button
            type="button"
            className={cx(
              'dock-handle shrink-0 flex items-center justify-center w-5 h-8 rounded text-white/40 hover:text-white/80 cursor-grab',
              { 'text-white/80': dragging },
            )}
            title="Drag to move"
            aria-label="Drag to move the tribute dock"
            onPointerDown={onDragStart}
          >
            <Move size={13} />
          </button>
          <span className="w-px h-6 bg-white/15 shrink-0" />

          {/* Interactive candle */}
          <button
            type="button"
            className="candle-wrap shrink-0"
            aria-pressed={candleLit}
            title={candleAction}
            aria-label={candleAction}
            onClick={() => setCandleLit((lit) => !lit)}
          >
            <div className="candle">
              {candleLit && (
                <>
                  <div className="flame">
                    <div className="flame-inner" />
                  </div>
                  <div className="glow" />
                </>
              )}
              <div className="wick" />
              <div className="wax" />
            </div>
            <span className="candle-hint">{candleLit ? 'Extinguish' : 'Light'}</span>
          </button>

          {/* Rotating tribute */}
          <div className="flex-1 min-w-0 text-center px-1">
            <Transition
              name="memorial-tribute-fade"
              show={shownTribute === tributeKey}
              onAfterLeave={() => setShownTribute(tributeKey)}
            >
              {tributes.length ? (
                <p className="tribute italic font-medium text-white/95 leading-snug">
                  &ldquo;{tributes[tributeIndex]}&rdquo;
                </p>
              ) : (
                <p className="tribute italic text-white/60">Add a personal tribute…</p>
              )}
            </Transition>
          </div>

          {/* Personalize */}
          <button
            type="button"
            className={cx(
              'dock-btn shrink-0',
              showPersonalize
                ? 'bg-white text-stone-900'
                : 'bg-white/15 text-white/85 hover:bg-white/25',
            )}
            title={personalizeAction}
            aria-label={personalizeAction}
            onClick={() => setShowPersonalize((v) => !v)}
          >
            {showPersonalize ? <Check size={12} /> : <Pencil size={12} />}
          </button>
        </div>
      </div>

      {/* ── Personalize sheet (tribute lines) ── */}
      <Transition name="memorial-sheet" show={showPersonalize}>
        <div className="sheet personalize-sheet absolute z-20">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5">
              <Pencil size={12} className="text-amber-200" />
              <h4 className="text-[12px] font-semibold text-white">Tribute lines</h4>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setTributeLines(DEFAULT_TRIBUTES)}
                className="text-[10px] text-white/50 hover:text-rose-300 cursor-pointer"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setShowPersonalize(false)}
                className="p-0.5 rounded text-white/60 hover:text-white hover:bg-white/10 cursor-pointer"
                aria-label="Close personalization"
              >
                <X size={14} />
              </button>
            </div>
          </div>
          <p className="text-[11px] text-white/70 mb-2">
            These rotate in the dock. They stay private on your device.
          </p>
          <label className="flex items-center justify-between gap-2 mb-2 cursor-pointer">
            <span className="text-[11px] text-white/80">
              Show “Ever in memory of you” title
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={memorialTitle}
              className={cx(
                'px-2 py-0.5 rounded-md text-[10px] font-medium transition-colors',
                memorialTitle ? 'bg-amber-400 text-stone-900' : 'bg-white/15 text-white/70',
              )}
              onClick={() => setMemorialTitle((v) => !v)}
            >
              {memorialTitle ? 'On' : 'Off'}
            </button>
          </label>
          <div className="space-y-1.5 max-h-[40vh] overflow-y-auto pr-1">
            {tributeLines.map((line, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <input
                  value={line}
                  onChange={(e) =>
                    setTributeLines((lines) =>
                      lines.map((l, idx) => (idx === i ? e.target.value : l)),
                    )
                  }
                  className="edit-input flex-1"
                />
                <button
                  type="button"
                  onClick={() => moveTribute(i, -1)}
                  disabled={i === 0}
                  className="p-1 rounded text-white/60 hover:text-white hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                  title="Move up"
                  aria-label="Move tribute up"
                >
                  ▲
                </button>
                <button
                  type="button"
                  onClick={() => moveTribute(i, 1)}
                  disabled={i === tributeLines.length - 1}
                  className="p-1 rounded text-white/60 hover:text-white hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                  title="Move down"
                  aria-label="Move tribute down"
                >
                  ▼
                </button>
                <button
                  type="button"
                  onClick={() => removeTribute(i)}
                  className="p-1 rounded text-white/60 hover:text-rose-300 hover:bg-rose-400/15 cursor-pointer"
                  title="Remove"
                  aria-label="Remove tribute"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <input
              value={newTribute}
              onChange={(e) => setNewTribute(e.target.value)}
              className="edit-input flex-1"
              placeholder="Add a tribute line…"
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                addTribute()
              }}
            />
            <button
              type="button"
              onClick={addTribute}
              disabled={!newTribute.trim()}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium bg-amber-400 text-stone-900 hover:bg-amber-300 disabled:opacity-40 cursor-pointer transition-colors"
            >
              <Plus size={11} /> Add
            </button>
          </div>
        </div>
      </Transition>
    </div>
  )
}
