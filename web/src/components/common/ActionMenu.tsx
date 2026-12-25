/**
 * ActionMenu — a compact floating menu at the pointer (right-click / "⋯").
 * `sheet` renders the same items as a bottom action sheet instead.
 *
 * Items are data. An item with `swatches` renders a colour row instead of a
 * button (the notes colour labels).
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, type LucideIcon } from 'lucide-react'
import { useHotkey } from '../../composables/useHotkey'
import { cx } from '../../utils/cx'
import { onSelf } from '../../utils/events'
import './ActionMenu.css'

export interface ActionMenuItem {
  id: string
  label: string
  icon?: LucideIcon
  danger?: boolean
  disabled?: boolean
  /** Shows a check mark (toggle state / current choice). */
  checked?: boolean
  /** Indent level (e.g. a notebook tree in a "Move to" menu). */
  depth?: number
  /** Render a colour-swatch row; picking calls `onSelect` with `<id>:<value>`. */
  swatches?: { value: string; label: string }[]
  /** The current swatch value (checked), '' for none. */
  swatchValue?: string | null
  /** Non-interactive section label. */
  heading?: boolean
}

export interface ActionMenuProps {
  items: ActionMenuItem[]
  /** Anchor point; ignored by the sheet. */
  x?: number
  y?: number
  title?: string
  sheet?: boolean
  onSelect?: (id: string) => void
  onClose?: () => void
}

export default function ActionMenu({
  items,
  x = 0,
  y = 0,
  title = '',
  sheet = false,
  onSelect,
  onClose,
}: ActionMenuProps) {
  const menuEl = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })

  useHotkey('escape', () => onClose?.(), { scope: 'modal', allowInInput: true })

  useLayoutEffect(() => {
    const el = menuEl.current
    if (!el || sheet) return
    // Keep the floating menu on-screen.
    const r = el.getBoundingClientRect()
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    })
  }, [x, y, sheet])
  useEffect(() => {
    menuEl.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus()
  }, [])

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const buttons = Array.from(
      menuEl.current?.querySelectorAll<HTMLElement>('button.am-item:not([disabled])') ?? [],
    )
    if (!buttons.length) return
    e.preventDefault()
    const i = buttons.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'ArrowDown' ? i + 1 : i - 1
    buttons[(next + buttons.length) % buttons.length].focus()
  }

  function renderItem(item: ActionMenuItem) {
    if (item.heading) return <div className="am-heading">{item.label}</div>
    if (item.swatches) {
      const current = (item.swatchValue ?? '').toLowerCase()
      return (
        <div className="am-swatches" role="group" aria-label={item.label}>
          {item.swatches.map((s) => {
            const checked = current === s.value.toLowerCase()
            return (
              <button
                key={s.value}
                type="button"
                role="menuitemradio"
                className={cx('am-swatch', { none: !s.value })}
                aria-checked={checked}
                aria-label={s.label}
                title={s.label}
                style={s.value ? { background: s.value } : undefined}
                onClick={() => onSelect?.(`${item.id}:${s.value}`)}
              >
                {checked ? (
                  <Check size={12} className={s.value ? 'text-white' : 'text-text-primary'} />
                ) : (
                  !s.value && <span className="text-[10px]">∅</span>
                )}
              </button>
            )
          })}
        </div>
      )
    }
    const Icon = item.icon
    return (
      <button
        type="button"
        role="menuitem"
        className={cx('am-item', { danger: item.danger })}
        disabled={item.disabled}
        style={item.depth ? { paddingLeft: `${12 + item.depth * 14}px` } : undefined}
        onClick={() => onSelect?.(item.id)}
      >
        {Icon && <Icon size={sheet ? 18 : 13} className="shrink-0" />}
        <span className="flex-1 truncate text-left">{item.label}</span>
        {item.checked && <Check size={sheet ? 16 : 12} className="shrink-0 text-accent" />}
      </button>
    )
  }

  return createPortal(
    <div
      className={cx('am-backdrop', { dim: sheet })}
      // Portal events bubble through the React tree; the row that opened the
      // menu must not see them (Vue's Teleport never delivered them there).
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        e.stopPropagation()
        onSelf(() => onClose?.())(e)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onClose?.()
      }}
    >
      <div
        ref={menuEl}
        role="menu"
        aria-label={title || 'Actions'}
        className={sheet ? 'am-sheet' : 'am-float'}
        style={sheet ? undefined : pos}
        onKeyDown={onKeydown}
      >
        {sheet && <div className="am-grip" aria-hidden="true" />}
        {title && <div className="am-title">{title}</div>}
        {items.map((item) => (
          <Fragment key={item.id}>{renderItem(item)}</Fragment>
        ))}
      </div>
    </div>,
    document.body,
  )
}
