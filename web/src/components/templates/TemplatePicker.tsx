import { useState } from 'react'
import { Lock, Pencil, Plus, Trash2, X } from 'lucide-react'
import { confirm } from '../../composables/useConfirm'
import { useMounted } from '../../composables/useMounted'
import { useStableCallback } from '../../composables/useStableCallback'
import { useTemplatesStore } from '../../stores/templates'
import type { TemplateResponse } from '../../types'
import { onSelf } from '../../utils/events'
import TemplateModal from './TemplateModal'

export interface TemplatePickerProps {
  onSelect?: (template: TemplateResponse) => void
  onClose?: () => void
}

export default function TemplatePicker({ onSelect, onClose }: TemplatePickerProps) {
  const templates = useTemplatesStore((s) => s.templates)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<TemplateResponse | null>(null)

  const onKeydown = useStableCallback((e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    if (editingTemplate) setEditingTemplate(null)
    else if (showCreateModal) setShowCreateModal(false)
    else onClose?.()
  })
  useMounted(() => {
    const store = useTemplatesStore.getState()
    if (!store.templates.length) void store.fetchAll()
    document.addEventListener('keydown', onKeydown)
    return () => document.removeEventListener('keydown', onKeydown)
  })

  function handleSelect(t: TemplateResponse) {
    onSelect?.(t)
    onClose?.()
  }

  async function handleDelete(t: TemplateResponse) {
    if (
      !(await confirm({
        title: 'Delete template',
        message: `Delete "${t.name}"? This cannot be undone.`,
        confirmLabel: 'Delete',
      }))
    )
      return
    await useTemplatesStore.getState().remove(t.id)
  }

  function onModalSaved() {
    setShowCreateModal(false)
    setEditingTemplate(null)
  }

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40"
      onClick={onSelf(() => onClose?.())}
    >
      <div className="bg-surface border border-border rounded-lg w-[420px] max-h-[70vh] flex flex-col shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <span className="text-sm font-semibold text-text-primary">Templates</span>
          <div className="flex items-center gap-1">
            <button
              className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-accent text-white hover:bg-accent/90 cursor-pointer"
              onClick={() => setShowCreateModal(true)}
            >
              <Plus size={12} /> New
            </button>
            <button
              className="p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer"
              onClick={() => onClose?.()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {templates.map((t) => (
            <div
              key={t.id}
              className="flex items-center gap-2 px-3 py-2 rounded hover:bg-surface-hover cursor-pointer group transition-colors"
              onClick={() => handleSelect(t)}
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  {t.is_builtin && <Lock size={11} className="text-text-muted shrink-0" />}
                  <span className="text-sm text-text-primary truncate">{t.name}</span>
                </div>
                <div className="text-[10px] text-text-muted truncate">
                  {t.body.slice(0, 80).replace(/\n/g, ' ')}
                </div>
              </div>
              {!t.is_builtin && (
                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    className="p-1 rounded hover:bg-accent/15 text-text-secondary hover:text-accent cursor-pointer"
                    title="Edit"
                    onClick={(e) => {
                      e.stopPropagation()
                      setEditingTemplate(t)
                    }}
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    className="p-1 rounded hover:bg-danger/15 text-text-secondary hover:text-danger cursor-pointer"
                    title="Delete"
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleDelete(t)
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              )}
            </div>
          ))}

          {!templates.length && (
            <div className="text-center py-8 text-xs text-text-muted">
              No templates yet. Click "New" to create one.
            </div>
          )}
        </div>
      </div>

      {/* Create / Edit modal */}
      {showCreateModal && (
        <TemplateModal onSaved={onModalSaved} onClose={() => setShowCreateModal(false)} />
      )}
      {editingTemplate && (
        <TemplateModal
          template={editingTemplate}
          onSaved={onModalSaved}
          onClose={() => setEditingTemplate(null)}
        />
      )}
    </div>
  )
}
