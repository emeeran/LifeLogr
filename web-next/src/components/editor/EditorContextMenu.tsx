import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import {
  Bold,
  ChevronRight,
  Copy,
  GripHorizontal,
  Italic,
  Loader,
  Lock,
  Minus,
  RefreshCw,
  Scissors,
  Sparkles,
  Table,
  Unlock,
  X,
} from 'lucide-react'
import { AI_TOOLS, AI_TOOL_BY_ID, type AiTruncation } from '../../composables/aiToolRegistry'
import { useStableCallback } from '../../composables/useStableCallback'
import { cx } from '../../utils/cx'

export interface EditorContextMenuProps {
  visible: boolean
  position: { x: number; y: number }
  aiLoading: boolean
  aiResult: string | null
  aiResultMode: string | null
  aiTruncation?: AiTruncation | null
  aiParamValue: string
  selectedText: string
  /** Show the Encrypt/Decrypt menu item (journal yes, notes no; default true). */
  enableEncrypt?: boolean
  /** Show the AI Tools submenu (default true). */
  enableAi?: boolean
  onClose?: () => void
  onCopy?: () => void
  onCut?: () => void
  onBold?: () => void
  onItalic?: () => void
  onTable?: () => void
  onHr?: () => void
  onEncrypt?: () => void
  onRunAiTool?: (mode: string) => void
  /** Never called (the menu has no such item); kept because hosts pass it. */
  onOpenAiDrawer?: () => void
  onAiResultReplace?: () => void
  onAiResultInsert?: () => void
  onAiResultRetry?: () => void
  onAiResultCopy?: () => void
  onApplyToolParam?: (value: string) => void
  onCloseResult?: () => void
}

const isEncrypted = (text: string) => /^<!--ENC\{.+\}-->$/s.test(text.trim())
const encryptLabel = (text: string) =>
  isEncrypted(text) ? 'Decrypt Selection' : 'Encrypt/Decrypt'

const ITEM =
  'w-full text-left px-3 py-1.5 text-xs hover:bg-surface-hover flex items-center gap-2'

interface Point {
  x: number
  y: number
}

/** Keep the result panel on-screen. */
function clampToViewport({ x, y }: Point): Point {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const panelW = 320
  const panelH = 250
  if (x + panelW > vw) x = Math.max(8, vw - panelW - 8)
  if (y + panelH > vh) y = Math.max(8, vh - panelH - 8)
  return { x: Math.max(8, x), y: Math.max(8, y) }
}

const stop = (e: ReactMouseEvent) => e.stopPropagation()

export default function EditorContextMenu({
  visible,
  position,
  aiLoading,
  aiResult,
  aiResultMode,
  aiTruncation,
  aiParamValue,
  selectedText,
  enableEncrypt = true,
  enableAi = true,
  onClose,
  onCopy,
  onCut,
  onBold,
  onItalic,
  onTable,
  onHr,
  onEncrypt,
  onRunAiTool,
  onAiResultReplace,
  onAiResultInsert,
  onAiResultRetry,
  onAiResultCopy,
  onApplyToolParam,
  onCloseResult,
}: EditorContextMenuProps) {
  const activeTool = aiResultMode ? AI_TOOL_BY_ID[aiResultMode] : undefined
  const paramOptions = activeTool?.param?.options ?? []

  const [showAiSubmenu, setShowAiSubmenu] = useState(false)
  const [submenuPos, setSubmenuPos] = useState<Point>({ x: 0, y: 0 })
  const aiTrigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [menuTop, setMenuTop] = useState(position.y)

  // ── Draggable result panel state ──
  const [panelPos, setPanelPos] = useState<Point>({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState(false)
  const dragOffset = useRef<Point>({ x: 0, y: 0 })

  // Place the menu when it opens, and the panel when it starts loading or gets
  // a new result. Adjusted during render, so no frame shows the old place.
  const [prev, setPrev] = useState({ visible, aiResult, aiLoading })
  if (
    prev.visible !== visible ||
    prev.aiResult !== aiResult ||
    prev.aiLoading !== aiLoading
  ) {
    setPrev({ visible, aiResult, aiLoading })
    if (visible && !prev.visible) {
      setShowAiSubmenu(false)
      setMenuTop(position.y)
    }
    const newResult = aiResult && aiResult !== prev.aiResult
    const startedLoading = aiLoading && !prev.aiLoading && !aiResult
    if ((newResult || startedLoading) && !isDragging) setPanelPos(clampToViewport(position))
  }

  // ── Context menu viewport clamping ──
  const clampMenu = useStableCallback(() => {
    const el = menu.current
    if (!el) return
    const overflow = el.getBoundingClientRect().bottom - window.innerHeight + 8
    if (overflow > 0) setMenuTop(Math.max(8, position.y - overflow))
  })
  useLayoutEffect(() => {
    if (visible) clampMenu()
  }, [visible, clampMenu])

  // ── AI submenu (fixed-positioned to avoid clipping) ──
  function openAiSubmenu() {
    setShowAiSubmenu(true)
    const trigger = aiTrigger.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const submenuW = 210
    const submenuH = 240
    // Default: right side of trigger
    let x = rect.right + 2
    let y = rect.top
    // If overflows right edge, open to the left
    if (x + submenuW > window.innerWidth - 8) x = rect.left - submenuW - 2
    // If overflows bottom, shift up
    if (y + submenuH > window.innerHeight - 8)
      y = Math.max(8, window.innerHeight - submenuH - 8)
    setSubmenuPos({ x, y })
  }

  // Listeners live in an effect so a panel torn down mid-drag (Esc closes the
  // editor) does not leak them.
  useEffect(() => {
    if (!isDragging) return
    const onMove = (ev: MouseEvent) => {
      setPanelPos({
        x: Math.max(0, Math.min(window.innerWidth - 100, ev.clientX - dragOffset.current.x)),
        y: Math.max(0, Math.min(window.innerHeight - 40, ev.clientY - dragOffset.current.y)),
      })
    }
    const onUp = () => setIsDragging(false)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [isDragging])
  function startDrag(e: ReactMouseEvent) {
    setIsDragging(true)
    dragOffset.current = { x: e.clientX - panelPos.x, y: e.clientY - panelPos.y }
    e.preventDefault()
  }

  /** Every menu item closes the menu after its action. */
  const andClose = (fn?: () => void) => () => {
    fn?.()
    onClose?.()
  }

  const showMenu = visible && !aiResult && !aiLoading

  return (
    <>
      {/* Standard context menu (only when no AI loading/result) */}
      {showMenu && (
        <div
          ref={menu}
          className="fixed z-[200] bg-surface border border-border rounded shadow-2xl py-1 max-h-[80vh] overflow-y-auto w-52"
          style={{ left: position.x, top: menuTop }}
          onClick={stop}
        >
          <button onClick={andClose(onCopy)} className={ITEM}>
            <Copy size={12} /> Copy
          </button>
          <button onClick={andClose(onCut)} className={ITEM}>
            <Scissors size={12} /> Cut
          </button>
          <div className="h-px bg-border my-1" />
          <button onClick={andClose(onBold)} className={ITEM}>
            <Bold size={12} /> Bold
          </button>
          <button onClick={andClose(onItalic)} className={ITEM}>
            <Italic size={12} /> Italic
          </button>
          {/* Table + horizontal rule: context-menu only (spec §9 ED3 — no toolbar buttons) */}
          <button onClick={andClose(onTable)} className={ITEM}>
            <Table size={12} /> Insert table
          </button>
          <button onClick={andClose(onHr)} className={ITEM}>
            <Minus size={12} /> Insert horizontal rule
          </button>
          {enableEncrypt && (
            <button onClick={andClose(onEncrypt)} className={ITEM}>
              {isEncrypted(selectedText) ? <Unlock size={12} /> : <Lock size={12} />}{' '}
              {encryptLabel(selectedText)}
            </button>
          )}
          {enableAi && (
            <>
              <div className="h-px bg-border my-1" />
              {/* AI Tools — hover to open fixed submenu */}
              <button ref={aiTrigger} onMouseEnter={openAiSubmenu} className={ITEM}>
                <Sparkles size={12} /> AI Tools
                <ChevronRight size={10} className="ml-auto" />
              </button>
            </>
          )}
        </div>
      )}

      {/* AI Tools submenu — fixed positioned to avoid clipping */}
      {enableAi && showAiSubmenu && showMenu && (
        <div
          className="fixed z-[210] bg-surface border border-border rounded shadow-2xl py-1 w-52"
          style={{ left: submenuPos.x, top: submenuPos.y }}
          onClick={stop}
          onMouseEnter={() => setShowAiSubmenu(true)}
          onMouseLeave={() => setShowAiSubmenu(false)}
        >
          {AI_TOOLS.map((tool) => (
            <button
              key={tool.id}
              onClick={() => {
                onRunAiTool?.(tool.id)
                onClose?.()
                setShowAiSubmenu(false)
              }}
              className={ITEM}
            >
              <tool.icon size={12} /> {tool.label}
            </button>
          ))}
        </div>
      )}

      {/* Floating Draggable AI Result Panel */}
      {(aiResult || aiLoading) && (
        <div
          className={cx(
            'fixed z-[200] bg-surface border border-border rounded-lg shadow-2xl min-w-64 max-w-[28rem] max-h-[70vh] flex flex-col select-none',
            isDragging && 'cursor-grabbing shadow-accent/10',
          )}
          style={{ left: panelPos.x, top: panelPos.y }}
          onClick={stop}
        >
          {/* Drag handle header */}
          <div
            className="flex items-center gap-1.5 px-3 py-1.5 border-b border-border cursor-grab active:cursor-grabbing shrink-0"
            onMouseDown={startDrag}
          >
            <GripHorizontal size={12} className="text-text-muted" />
            <span className="text-[10px] font-semibold text-accent uppercase tracking-wider flex items-center gap-1">
              <Sparkles size={10} />{' '}
              {`${activeTool?.label ?? aiResultMode ?? ''} ${aiLoading ? 'Running...' : 'Result'}`}
            </span>
            <span className="flex-1" />
            {/* Non-silent truncation notice (spec AI3) */}
            {aiTruncation && (
              <span className="text-[10px] font-normal text-amber-300 normal-case tracking-normal">
                {`${aiTruncation.total.toLocaleString()} chars selected — first ${aiTruncation.sent.toLocaleString()} sent`}
              </span>
            )}
            <button
              className="p-0.5 rounded hover:bg-surface-hover text-text-muted hover:text-text-primary cursor-pointer transition-colors"
              onClick={() => onCloseResult?.()}
            >
              <X size={12} />
            </button>
          </div>

          {/* Loading state */}
          {aiLoading && !aiResult && (
            <div className="py-8 flex flex-col items-center justify-center gap-2">
              <Loader size={24} className="animate-spin text-accent" />
              <span className="text-[10px] text-text-muted">Generating response...</span>
            </div>
          )}

          {/* Loading overlay on retry (old result still visible) */}
          {aiLoading && aiResult && (
            <div className="absolute inset-0 bg-surface/50 rounded-lg flex flex-col items-center justify-center gap-2 z-10">
              <Loader size={24} className="animate-spin text-accent" />
              <span className="text-[10px] text-text-muted">Regenerating...</span>
            </div>
          )}

          {/* Result content */}
          {aiResult && (
            <div
              className={cx(
                'flex flex-col overflow-hidden',
                aiLoading && 'opacity-40 pointer-events-none',
              )}
            >
              <div className="p-3 overflow-y-auto flex-1">
                <div className="p-2 bg-editor rounded text-xs text-text-primary whitespace-pre-wrap border border-border leading-relaxed">
                  {aiResult}
                </div>
              </div>

              {/* Parameter selector for the active tool (tone / voice / language) */}
              {activeTool?.param && (
                <div className="px-3 pb-1 flex flex-wrap gap-1">
                  {paramOptions.map((opt) => (
                    <button
                      key={opt}
                      onClick={() => onApplyToolParam?.(opt)}
                      className={cx(
                        'px-1.5 py-0.5 rounded text-[9px] font-medium cursor-pointer transition-colors capitalize',
                        aiParamValue === opt
                          ? 'bg-accent/20 text-accent border border-accent/30'
                          : 'bg-surface-hover text-text-secondary hover:text-text-primary border border-transparent',
                      )}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              )}

              {/* Action buttons */}
              <div className="flex items-center gap-1 px-3 py-2 border-t border-border shrink-0">
                <button
                  onClick={() => onAiResultReplace?.()}
                  className="flex-1 px-2 py-1 rounded text-[10px] font-medium bg-accent text-white hover:bg-accent-hover transition-colors cursor-pointer"
                >
                  Replace
                </button>
                <button
                  onClick={() => onAiResultInsert?.()}
                  className="flex-1 px-2 py-1 rounded text-[10px] font-medium bg-surface-hover text-text-primary hover:bg-border transition-colors cursor-pointer"
                >
                  Insert
                </button>
                <button
                  onClick={() => onAiResultRetry?.()}
                  className="flex-1 px-2 py-1 rounded text-[10px] font-medium bg-surface-hover text-text-primary hover:bg-border transition-colors cursor-pointer flex items-center justify-center gap-0.5"
                >
                  <RefreshCw size={9} /> Retry
                </button>
                <button
                  onClick={() => onAiResultCopy?.()}
                  className="flex-1 px-2 py-1 rounded text-[10px] font-medium bg-surface-hover text-text-primary hover:bg-border transition-colors cursor-pointer flex items-center justify-center gap-0.5"
                >
                  <Copy size={9} /> Copy
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  )
}
