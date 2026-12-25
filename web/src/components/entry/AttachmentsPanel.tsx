import { FileText, Film, Image, Music, Sparkles, Trash2 } from 'lucide-react'
import { mediaApi } from '../../api/media'
import { formatFileSize, isImageType } from '../../composables/useFormat'
import type { MediaResponse } from '../../types'

export interface AttachmentsPanelProps {
  attachments: MediaResponse[]
  onAdd?: () => void
  onRemove?: (id: number) => void
  onView?: (index: number) => void
  onExtractText?: (id: number) => void
}

function mediaIcon(type: string) {
  if (isImageType(type)) return Image
  if (type === 'video' || type.startsWith('video/')) return Film
  if (type === 'audio' || type.startsWith('audio/')) return Music
  return FileText
}

export default function AttachmentsPanel({
  attachments,
  onAdd,
  onRemove,
  onView,
  onExtractText,
}: AttachmentsPanelProps) {
  return (
    <div className="p-3">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium text-text-secondary">
          Attachments ({attachments.length})
        </span>
        <button
          className="text-xs text-accent hover:text-accent-hover cursor-pointer"
          onClick={() => onAdd?.()}
        >
          + Add files
        </button>
      </div>
      {!attachments.length ? (
        <div className="text-xs text-text-muted text-center py-3">
          No attachments yet. Click "Add files" to upload.
        </div>
      ) : (
        <div className="space-y-1.5">
          {attachments.map((m, idx) => {
            const isImage = isImageType(m.media_type)
            const Icon = mediaIcon(m.media_type)
            return (
              <div
                key={m.id}
                className="flex items-center gap-2 px-2 py-1.5 rounded bg-surface-hover cursor-pointer hover:bg-surface-hover/80"
                onClick={() => onView?.(idx)}
              >
                {isImage ? (
                  <img
                    src={mediaApi.fileUrl(m.id)}
                    className="w-8 h-8 rounded object-cover shrink-0"
                  />
                ) : (
                  <Icon size={16} className="text-accent shrink-0" />
                )}
                <span className="text-xs text-text-primary truncate flex-1">{m.filename}</span>
                <span className="text-[10px] text-text-muted shrink-0">
                  {formatFileSize(m.file_size)}
                </span>
                {isImage && (
                  <button
                    className="p-0.5 text-text-muted hover:text-accent cursor-pointer"
                    title="Extract text (OCR)"
                    onClick={(e) => {
                      e.stopPropagation()
                      onExtractText?.(m.id)
                    }}
                  >
                    <Sparkles size={12} />
                  </button>
                )}
                <button
                  className="p-0.5 text-text-muted hover:text-red-400 cursor-pointer"
                  title="Remove"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRemove?.(m.id)
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
