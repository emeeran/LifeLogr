import { useState } from 'react'
import { CalendarDays, Camera } from 'lucide-react'
import { cx } from '../../utils/cx'

/**
 * ContextDrawerPanel — the composer's local context sidebar (photos from a
 * folder, events from an .ics file).
 *
 * Both sources are paths on the local disk, which only the desktop app could
 * pick. The browser app keeps the tabs and says so; the folder and calendar
 * lists went with the desktop shell (PORTING.md, "Not ported, on purpose").
 */
export interface ContextDrawerPanelProps {
  entryDate: string
  entryId: number | null
  /** Calendar "add to entry" — the drawer host inserts the text into the editor. */
  onInsertText?: (text: string) => void
  onRefreshAttachments?: () => void
}

const TABS = [
  { id: 'photos', label: 'Photos', icon: Camera },
  { id: 'calendar', label: 'Calendar', icon: CalendarDays },
] as const

export default function ContextDrawerPanel(_props: ContextDrawerPanelProps) {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('photos')

  return (
    <div className="p-3 flex flex-col gap-2 text-xs">
      {/* Tabs */}
      <div className="flex gap-1 mb-1">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className={cx(
              'flex-1 px-2 py-1 rounded cursor-pointer text-[11px] font-medium',
              tab === id ? 'bg-accent/20 text-accent' : 'text-text-secondary hover:bg-surface-hover',
            )}
            onClick={() => setTab(id)}
          >
            <Icon size={11} className="inline mr-1" /> {label}
          </button>
        ))}
      </div>

      <div className="text-[11px] text-text-muted text-center py-3">
        The context sidebar needs the desktop app (local folder access).
      </div>
    </div>
  )
}
