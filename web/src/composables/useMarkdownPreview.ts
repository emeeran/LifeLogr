import { useMemo, useState } from 'react'
import { renderMarkdown } from '../utils/markdown'
import { useStableCallback } from './useStableCallback'
import { useWatch } from './useWatch'

/**
 * Hook for rendering a markdown preview of the entry body.
 *
 * While `active` is false (e.g. the preview pane is closed) rendering is
 * **skipped entirely**. This avoids running ``marked`` + ``DOMPurify`` on every
 * debounced keystroke when the user isn't even looking at the preview, which is
 * wasteful for long entries.
 *
 * `previewHtml` is the memoised value for `dangerouslySetInnerHTML`: React
 * rewrites the node whenever that object changes identity, which would throw
 * away the resize wraps `useResizableMedia` added.
 *
 * The marked/DOMPurify setup itself lives in utils/markdown (shared with the
 * entry detail, scribble pad and changelog renders).
 */
export function useMarkdownPreview(body: string, active = true, debounceMs = 300) {
  // First render is synchronous: a note opened straight into preview must not
  // flash an empty pane for the debounce window.
  const [renderedPreview, setRenderedPreview] = useState(() =>
    active ? renderMarkdown(body) : '',
  )

  // Re-render immediately when the preview pane opens so the user doesn't see
  // stale content from the last time it was visible.
  const [wasActive, setWasActive] = useState(active)
  if (active !== wasActive) {
    setWasActive(active)
    if (active) setRenderedPreview(renderMarkdown(body))
  }

  const render = useStableCallback(() => {
    if (active) setRenderedPreview(renderMarkdown(body)) // skip when not visible
  })
  useWatch(body, () => {
    const timer = setTimeout(render, debounceMs)
    return () => clearTimeout(timer)
  })

  const previewHtml = useMemo(() => ({ __html: renderedPreview }), [renderedPreview])
  return { renderedPreview, previewHtml }
}
