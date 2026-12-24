import { useState } from 'react'
import { X } from 'lucide-react'
import { useTemplatesStore } from '../../stores/templates'
import type { TemplateResponse } from '../../types'
import { onSelf } from '../../utils/events'

export interface TemplateModalProps {
  /** Edit this one; absent = create. */
  template?: TemplateResponse | null
  onSaved?: () => void
  onClose?: () => void
}

const FIELD =
  'w-full bg-surface border border-border rounded px-3 py-1.5 text-sm text-text-primary outline-none focus:border-accent'

export default function TemplateModal({ template, onSaved, onClose }: TemplateModalProps) {
  const [name, setName] = useState(template?.name ?? '')
  const [body, setBody] = useState(template?.body ?? '')
  const complete = name.trim() !== '' && body.trim() !== ''

  async function handleSave() {
    if (!complete) return
    const { create, update } = useTemplatesStore.getState()
    if (template) await update(template.id, { name, body })
    else await create({ name, body })
    onSaved?.()
    onClose?.()
  }

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40"
      onClick={onSelf(() => onClose?.())}
    >
      <div className="bg-surface border border-border rounded-lg w-[480px] max-h-[80vh] flex flex-col shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <span className="text-sm font-semibold text-text-primary">
            {template ? 'Edit Template' : 'New Template'}
          </span>
          <button
            className="p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer"
            onClick={() => onClose?.()}
          >
            <X size={14} />
          </button>
        </div>

        {/* Form */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1">Name</label>
            <input
              value={name}
              className={FIELD}
              placeholder="e.g. Morning Pages"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1">
              Template content (Markdown)
            </label>
            <textarea
              value={body}
              className={`${FIELD} min-h-[200px] resize-y`}
              placeholder={'## Heading\n\nYour template content here...'}
              onChange={(e) => setBody(e.target.value)}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-border">
          <button
            className="px-3 py-1.5 rounded text-xs text-text-secondary hover:bg-surface-hover cursor-pointer"
            onClick={() => onClose?.()}
          >
            Cancel
          </button>
          <button
            className="px-3 py-1.5 rounded text-xs bg-accent text-white hover:bg-accent/90 cursor-pointer disabled:opacity-50"
            disabled={!complete}
            onClick={() => void handleSave()}
          >
            {template ? 'Update' : 'Create'}
          </button>
        </div>
      </div>
    </div>
  )
}
