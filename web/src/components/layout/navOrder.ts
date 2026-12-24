import {
  Calendar,
  Clock,
  ImageIcon,
  NotebookPen,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import type { ViewType } from '../../navigation'

export interface NavItem {
  view: ViewType
  icon: LucideIcon
  label: string
}

export const NAV_ITEMS: NavItem[] = [
  { view: 'calendar', icon: Calendar, label: 'Journal' },
  { view: 'timeline', icon: Clock, label: 'Timeline' },
  { view: 'notes', icon: NotebookPen, label: 'Notes' },
  { view: 'media', icon: ImageIcon, label: 'Media' },
  { view: 'trash', icon: Trash2, label: 'Trash' },
]

/** The nav items in the user's saved order. */
export function orderNav(savedOrder: string[]): NavItem[] {
  if (!savedOrder.length) return NAV_ITEMS
  const byView = new Map<string, NavItem>(NAV_ITEMS.map((i) => [i.view, i]))
  const ordered = savedOrder
    .map((v) => byView.get(v))
    .filter((i): i is NavItem => Boolean(i))
  // Views added since the order was saved slot in at their default position
  // (right after the nearest preceding default item) instead of the bottom.
  NAV_ITEMS.forEach((item, defaultIdx) => {
    if (savedOrder.includes(item.view)) return
    let insertAt = 0
    for (let j = defaultIdx - 1; j >= 0; j--) {
      const prevIdx = ordered.findIndex((o) => o.view === NAV_ITEMS[j].view)
      if (prevIdx !== -1) {
        insertAt = prevIdx + 1
        break
      }
    }
    ordered.splice(insertAt, 0, item)
  })
  return ordered
}
