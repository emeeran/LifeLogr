import { SHORTCUT_GROUPS } from '../../composables/shortcutRegistry'
import { useModalFocus } from '../../composables/useModalFocus'
import { onSelf } from '../../utils/events'

export default function KeyboardShortcutsDialog({ onClose }: { onClose?: () => void }) {
  // Modal a11y: role="dialog", focus trap, Esc + focus restore.
  const modal = useModalFocus(true, onClose)

  return (
    <div
      className="fixed inset-0 z-[300] flex items-start justify-center pt-[12vh] bg-black/40"
      onClick={onSelf(() => onClose?.())}
    >
      <div
        ref={modal.container}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
        className="bg-surface border border-border rounded-xl w-[520px] max-h-[70vh] flex flex-col shadow-2xl overflow-hidden"
        onKeyDown={modal.onKeydown}
      >
        {/* Header */}
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
          <h2 className="text-sm font-semibold text-text-primary flex-1">Keyboard shortcuts</h2>
          <kbd className="text-[10px] text-text-muted bg-surface-hover border border-border rounded px-1.5 py-0.5">
            Esc
          </kbd>
        </div>

        {/* Groups */}
        <div className="overflow-y-auto custom-scrollbar p-4 space-y-4">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title}>
              <h3 className="text-[9px] font-bold text-text-muted uppercase tracking-wider mb-1.5">
                {group.title}
              </h3>
              <ul className="space-y-0.5">
                {group.items.map((item, i) => (
                  // Two entries may share a label (alternative keys).
                  <li
                    key={i}
                    className="flex items-center justify-between gap-3 px-2 py-1 rounded hover:bg-surface-hover text-[11px]"
                  >
                    <span className="text-text-secondary">{item.label}</span>
                    <span className="flex items-center gap-1 shrink-0">
                      {item.keys.map((key, k) => (
                        <kbd
                          key={k}
                          className="text-[10px] text-text-secondary bg-surface-hover border border-border rounded px-1.5 py-0.5"
                        >
                          {key}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
