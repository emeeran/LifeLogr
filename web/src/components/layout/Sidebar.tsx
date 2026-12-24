import { useState, type DragEvent, type MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  ChevronsLeft,
  ChevronsRight,
  GripVertical,
  Search,
  Settings,
  StickyNote,
} from 'lucide-react'
import { useLocalStorage } from '../../composables/useLocalStorage'
import { useUiStore, type ViewType } from '../../stores/ui'
import { cx } from '../../utils/cx'
import { orderNav } from './navOrder'
import './Sidebar.css'

const NO_ORDER: string[] = []

export default function Sidebar({ hidden = false }: { hidden?: boolean }) {
  const collapsed = useUiStore((s) => s.sidebarCollapsed)
  const activeView = useUiStore((s) => s.activeView)
  const scribbleOpen = useUiStore((s) => s.scribbleOpen)
  const { toggleSidebar, openSearchPalette, toggleScribble, setView } = useUiStore.getState()

  // User-customisable nav order (persisted). Drag a nav item to reorder.
  const [savedOrder, setSavedOrder] = useLocalStorage<string[]>('lifelogr-nav-order', NO_ORDER)
  const orderedNav = orderNav(savedOrder)

  // HTML5 drag-and-drop state.
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  // "Edit layout" mode pins the drag handles visible + shows a reorder hint.
  const [editMode, setEditMode] = useState(false)

  function onDragOver(e: DragEvent, i: number) {
    // Allow drop; track the item we're hovering for the insertion indicator.
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    if (dragIndex !== null && i !== dragIndex) setDropIndex(i)
  }
  function onDrop(e: DragEvent, i: number) {
    e.preventDefault()
    if (dragIndex !== null && dragIndex !== i) {
      const views: string[] = orderedNav.map((n) => n.view)
      const [moved] = views.splice(dragIndex, 1)
      views.splice(i, 0, moved)
      setSavedOrder(views)
    }
    onDragEnd()
  }
  function onDragEnd() {
    setDragIndex(null)
    setDropIndex(null)
  }

  /** Go through the store (it runs the unsaved-edit guard); leave
   *  open-in-new-tab clicks to the browser. */
  function navigate(e: MouseEvent, view: ViewType) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    void setView(view)
  }

  const logo = (size: string) => (
    <img
      src="/logo.png"
      alt="LifeSuvadi"
      role="button"
      tabIndex={0}
      className={cx('shrink-0 cursor-pointer logo-icon', size)}
      onClick={toggleSidebar}
      onKeyDown={(e) => {
        if (e.key === 'Enter') toggleSidebar()
      }}
    />
  )
  const rowPadding = collapsed ? 'justify-center px-1 py-2' : 'px-3 py-1.5'

  return (
    <nav
      className="h-full bg-sidebar flex flex-col border-r border-sidebar-hover transition-all duration-200 overflow-hidden"
      style={{ width: collapsed ? '48px' : '200px', display: hidden ? 'none' : undefined }}
    >
      {/* Brand */}
      <div
        className={cx(
          'border-b border-sidebar-hover shrink-0',
          collapsed ? 'flex justify-center px-1 py-2.5' : 'flex items-center gap-1.5 px-3 py-2.5',
        )}
      >
        {collapsed ? (
          <div className="flex flex-col items-center gap-0.5">{logo('w-7 h-7')}</div>
        ) : (
          <>
            {logo('w-5 h-5')}
            <div className="flex flex-col min-w-0">
              <span className="text-sm font-bold text-sidebar-text tracking-tight leading-tight">
                LifeSuvadi
              </span>
              <span className="text-[8px] text-sidebar-text-secondary leading-tight">
                Your days, kept
              </span>
            </div>
          </>
        )}
      </div>

      {/* Global search (opens the palette; also Ctrl+K) */}
      <div className="shrink-0 px-2 pb-1 pt-2">
        <button
          className={cx(
            'flex w-full items-center gap-2 rounded-md text-xs text-sidebar-text-secondary hover:bg-sidebar-hover hover:text-sidebar-text cursor-pointer transition-colors duration-150',
            collapsed ? 'justify-center px-0 py-2' : 'px-2 py-1.5',
          )}
          title={collapsed ? 'Search (Ctrl+K)' : undefined}
          aria-label="Search"
          onClick={openSearchPalette}
        >
          <Search size={14} />
          {!collapsed && <span>Search</span>}
        </button>
      </div>

      {/* Scrollable nav (drag to reorder) — scrolls in both expanded and collapsed states */}
      <div className="custom-scrollbar flex-1 overflow-y-auto py-1">
        {editMode && !collapsed && (
          <div className="mx-2 mb-1 px-2 py-1 rounded bg-sidebar-hover text-[10px] text-sidebar-text-secondary text-center">
            Drag items to reorder
          </div>
        )}
        {orderedNav.map((item, index) => {
          const active = activeView === item.view
          return (
            <Link
              key={item.view}
              to={`/${item.view}`}
              draggable
              className={cx(
                'group relative flex items-center gap-2 text-xs cursor-grab transition-colors duration-150 active:cursor-grabbing',
                rowPadding,
                active
                  ? 'bg-sidebar-hover text-sidebar-text border-r-2 border-white/60'
                  : 'text-sidebar-text-secondary hover:bg-sidebar-hover hover:text-sidebar-text',
                dragIndex === index && 'opacity-40',
                dropIndex === index && 'shadow-[inset_0_2px_0_0_var(--color-accent)]',
              )}
              title={collapsed ? item.label : undefined}
              aria-label={item.label}
              aria-current={active ? 'page' : undefined}
              onClick={(e) => navigate(e, item.view)}
              onDragStart={() => setDragIndex(index)}
              onDragOver={(e) => onDragOver(e, index)}
              onDrop={(e) => onDrop(e, index)}
              onDragEnd={onDragEnd}
            >
              {!collapsed && (
                <GripVertical
                  size={12}
                  className={cx(
                    'drag-grip shrink-0 transition-opacity duration-150',
                    editMode ? 'opacity-80' : 'opacity-0 group-hover:opacity-50',
                  )}
                />
              )}
              <item.icon size={14} />
              {!collapsed && <span>{item.label}</span>}
            </Link>
          )
        })}
      </div>

      {/* Scribble pad toggle */}
      <div className="border-t border-sidebar-hover py-1">
        <button
          className={cx(
            'flex items-center gap-2 w-full text-xs text-sidebar-text-secondary hover:bg-sidebar-hover hover:text-sidebar-text cursor-pointer transition-colors duration-150',
            rowPadding,
            scribbleOpen && 'bg-sidebar-hover text-sidebar-text',
          )}
          title={collapsed ? 'Scribble Pad' : undefined}
          aria-label="Toggle Scribble Pad"
          onClick={toggleScribble}
        >
          <StickyNote size={14} />
          {!collapsed && <span>Scribble</span>}
        </button>
      </div>

      {/* Bottom: settings + collapse (theme toggle lives in Settings → Appearance) */}
      <div className="border-t border-sidebar-hover py-1">
        {!collapsed && (
          <button
            className={cx(
              'flex items-center gap-2 w-full text-xs cursor-pointer transition-colors duration-150',
              editMode
                ? 'bg-sidebar-hover text-sidebar-text'
                : 'text-sidebar-text-secondary hover:bg-sidebar-hover hover:text-sidebar-text',
            )}
            aria-label="Edit navigation layout"
            onClick={() => setEditMode((v) => !v)}
          >
            <GripVertical size={14} className="drag-grip" />
            <span>{editMode ? 'Done' : 'Edit layout'}</span>
          </button>
        )}
        <Link
          to="/settings"
          className={cx(
            'flex items-center gap-2 text-xs text-sidebar-text-secondary hover:bg-sidebar-hover hover:text-sidebar-text cursor-pointer transition-colors duration-150',
            rowPadding,
          )}
          title={collapsed ? 'Settings' : undefined}
          aria-label="Settings"
          aria-current={activeView === 'settings' ? 'page' : undefined}
          onClick={(e) => navigate(e, 'settings')}
        >
          <Settings size={14} />
          {!collapsed && <span>Settings</span>}
        </Link>
        <button
          className={cx(
            'flex items-center gap-2 w-full text-xs text-sidebar-text-muted hover:bg-sidebar-hover hover:text-sidebar-text cursor-pointer transition-colors duration-150',
            rowPadding,
          )}
          title={collapsed ? 'Expand' : 'Collapse'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={toggleSidebar}
        >
          {collapsed ? <ChevronsRight size={14} /> : <ChevronsLeft size={14} />}
          {!collapsed && <span>Collapse</span>}
        </button>
      </div>
    </nav>
  )
}
