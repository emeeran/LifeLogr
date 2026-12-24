import { useMemo, useState } from 'react'
import { Edit3, Eye, StickyNote, Trash2, X } from 'lucide-react'
import { confirm } from '../../composables/useConfirm'
import { useLocalStorage } from '../../composables/useLocalStorage'
import { cx } from '../../utils/cx'
import { renderMarkdown } from '../../utils/markdown'

export interface ScribblePadProps {
  onClose?: () => void
}

export default function ScribblePad({ onClose }: ScribblePadProps) {
  // Saved on every keystroke by useLocalStorage.
  const [content, setContent] = useLocalStorage('lifelogr-scribble', '')
  const [showPreview, setShowPreview] = useState(false)

  async function clear() {
    if (!content.trim()) return
    if (
      !(await confirm({
        title: 'Clear scribble pad',
        message: 'Clear everything on the scribble pad?',
        confirmLabel: 'Clear',
      }))
    )
      return
    setContent('')
  }

  // Sanitised by the markdown pipeline (utils/markdown.ts: marked + DOMPurify).
  const preview = useMemo(
    () => ({ __html: showPreview && content.trim() ? renderMarkdown(content) : '' }),
    [showPreview, content],
  )

  return (
    <div className="h-full flex flex-col bg-surface border-r border-border">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border">
        <div className="flex items-center gap-1.5 text-xs font-medium text-text-primary">
          <StickyNote size={14} className="text-accent" />
          Scribble Pad
        </div>
        <div className="flex items-center gap-1">
          <button
            className={cx(
              'p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer transition-colors',
              !showPreview && 'bg-accent/20 text-accent',
            )}
            title="Edit"
            onClick={() => setShowPreview(false)}
          >
            <Edit3 size={12} />
          </button>
          <button
            className={cx(
              'p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer transition-colors',
              showPreview && 'bg-accent/20 text-accent',
            )}
            title="Preview"
            onClick={() => setShowPreview(true)}
          >
            <Eye size={12} />
          </button>
          <button
            className="p-1 rounded hover:bg-surface-hover text-text-muted hover:text-danger cursor-pointer transition-colors"
            title="Clear"
            onClick={() => void clear()}
          >
            <Trash2 size={12} />
          </button>
          <button
            className="p-1 rounded hover:bg-surface-hover text-text-muted cursor-pointer transition-colors"
            onClick={() => onClose?.()}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto min-h-0">
        {showPreview ? (
          <div
            className="p-3 text-sm text-text-primary leading-relaxed md-body"
            dangerouslySetInnerHTML={preview}
          />
        ) : (
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="w-full h-full resize-none bg-transparent p-3 text-sm text-text-primary outline-none leading-relaxed placeholder:text-text-muted/50"
            placeholder="Quick notes, ideas, reminders..."
          />
        )}
      </div>

      {/* Footer */}
      <div className="px-3 py-1 border-t border-border text-[10px] text-text-muted">
        {content.length} chars
      </div>
    </div>
  )
}
