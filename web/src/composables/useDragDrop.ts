import { useState, type DragEvent as ReactDragEvent } from 'react'

type AnyDragEvent = DragEvent | ReactDragEvent

const ACCEPTED_TYPES = [
  'image/',
  'video/',
  'audio/',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]

function isAcceptedType(file: File): boolean {
  // Check MIME type
  for (const t of ACCEPTED_TYPES) {
    if (file.type.startsWith(t)) return true
  }
  // Check extension fallback
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  return ['pdf', 'doc', 'docx', 'txt', 'md', 'csv', 'xlsx', 'json'].includes(
    ext,
  )
}

function createHandlers(setDragging: (dragging: boolean) => void) {
  let dragCounter = 0 // Track child elements to prevent flicker

  function onDragenter(e: AnyDragEvent) {
    e.preventDefault()
    dragCounter++
    if (e.dataTransfer?.types.includes('Files')) {
      setDragging(true)
    }
  }

  function onDragover(e: AnyDragEvent) {
    e.preventDefault()
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy'
    }
  }

  function onDragleave(e: AnyDragEvent) {
    e.preventDefault()
    dragCounter--
    if (dragCounter <= 0) {
      dragCounter = 0
      setDragging(false)
    }
  }

  function onDrop(e: AnyDragEvent) {
    e.preventDefault()
    dragCounter = 0
    setDragging(false)

    const files = e.dataTransfer?.files
    if (!files?.length) return

    // Filter to accepted types only
    const accepted = Array.from(files).filter(isAcceptedType)
    return accepted
  }

  return { onDragenter, onDragover, onDragleave, onDrop }
}

export function useDragDrop() {
  const [isDragging, setDragging] = useState(false)
  const [handlers] = useState(() => createHandlers(setDragging))
  return { isDragging, handlers }
}
