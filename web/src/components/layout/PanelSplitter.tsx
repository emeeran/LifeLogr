import { useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { useUnmounted } from '../../composables/useMounted'
import { useStableCallback } from '../../composables/useStableCallback'
import { cx } from '../../utils/cx'

export interface PanelSplitterProps {
  /** Current column width in pixels. */
  modelValue: number
  /** Minimum column width. */
  min?: number
  /** Maximum column width. */
  max?: number
  /** Which edge the handle sits on.
   *  'left'  — column is on the left of the row, drag right to widen it.
   *  'right' — column is on the right of the row, drag left to widen it. */
  side?: 'left' | 'right'
  title?: string
  onUpdateModelValue?: (width: number) => void
  /** Double-click. */
  onReset?: () => void
}

export default function PanelSplitter({
  modelValue,
  min = 200,
  max = 720,
  side = 'left',
  title,
  onUpdateModelValue,
  onReset,
}: PanelSplitterProps) {
  const [dragging, setDragging] = useState(false)
  const start = useRef({ x: 0, width: 0 })

  // Stable, so the document listeners can always be removed — also when the
  // splitter unmounts mid-drag (view switch).
  const onMousemove = useStableCallback((ev: MouseEvent) => {
    const delta = ev.clientX - start.current.x
    const next = side === 'left' ? start.current.width + delta : start.current.width - delta
    onUpdateModelValue?.(Math.min(max, Math.max(min, next)))
  })
  const stop = useStableCallback(() => {
    setDragging(false)
    document.removeEventListener('mousemove', onMousemove)
    document.removeEventListener('mouseup', stop)
  })

  function onMousedown(e: ReactMouseEvent) {
    e.preventDefault()
    setDragging(true)
    start.current = { x: e.clientX, width: modelValue }
    document.addEventListener('mousemove', onMousemove)
    document.addEventListener('mouseup', stop)
  }

  useUnmounted(stop)

  return (
    <div
      className={cx(
        'w-1.5 shrink-0 cursor-col-resize transition-colors relative group',
        dragging ? 'bg-accent' : 'bg-border hover:bg-accent/60',
      )}
      title={title}
      onMouseDown={onMousedown}
      onDoubleClick={() => onReset?.()}
    >
      {/* Wider invisible hit area for easier grabbing */}
      <div className="absolute inset-y-0 -left-1 -right-1" />
    </div>
  )
}
