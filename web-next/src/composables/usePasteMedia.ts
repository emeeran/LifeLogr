/**
 * usePasteMedia — clipboard-media paste for editor bodies.
 *
 * Handles the paste event on the editor <textarea>: image/audio/video files
 * in the clipboard are routed to the caller's `upload` (editor-specific);
 * HTML/delimited text is converted to a markdown table when it looks like
 * one; plain text falls through to the default browser paste.
 */
import { useStableCallback } from './useStableCallback'

/** Accepts React's synthetic event and the native one. */
type PasteEvent = Pick<ClipboardEvent, 'clipboardData' | 'preventDefault'>

export interface PasteMediaOptions {
  /** Upload a media File and embed it (editor owns the markdown policy).
   *  Return false to decline (e.g. encrypted body) and keep default paste. */
  uploadMedia: (file: File) => Promise<boolean | void>
  /** Insert markdown at the cursor (table conversion path). */
  applyText: (text: string) => void
}

export function usePasteMedia(opts: PasteMediaOptions) {
  const uploadMedia = useStableCallback(opts.uploadMedia)
  const applyText = useStableCallback(opts.applyText)

  const onPaste = useStableCallback(async (e: PasteEvent) => {
    const cd = e.clipboardData
    if (!cd) return
    const media: File[] = []
    for (const it of cd.items) {
      if (
        it.kind === 'file' &&
        (it.type.startsWith('image/') ||
          it.type.startsWith('audio/') ||
          it.type.startsWith('video/'))
      ) {
        const f = it.getAsFile()
        if (f) media.push(f)
      }
    }
    if (media.length) {
      e.preventDefault()
      for (const f of media) await uploadMedia(f)
      return
    }
    const html = cd.getData('text/html')
    if (html && /<table[\s>]/i.test(html)) {
      const md = htmlTableToMarkdown(html)
      if (md) {
        e.preventDefault()
        applyText('\n' + md + '\n')
        return
      }
    }
    const text = cd.getData('text/plain')
    if (
      text &&
      text.includes('\n') &&
      (text.includes('\t') || /^[^\n]*,[^\n]*\n/m.test(text))
    ) {
      const md = delimitedToMarkdown(text)
      if (md) {
        e.preventDefault()
        applyText('\n' + md + '\n')
      }
    }
  })

  return { onPaste }
}

// ── Paste-to-table helpers ───────────────────────────────────────────────────

function htmlTableToMarkdown(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const table = doc.querySelector('table')
  if (!table) return ''
  const grid = Array.from(table.querySelectorAll('tr')).map((tr) =>
    Array.from(tr.querySelectorAll('td,th')).map((c) =>
      (c.textContent || '').trim().replace(/\|/g, '\\|').replace(/\n/g, ' '),
    ),
  )
  return gridToMarkdown(grid)
}

function delimitedToMarkdown(text: string): string {
  const lines = text
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => l.length > 0)
  if (lines.length < 2) return ''
  const delim = lines[0].includes('\t') ? '\t' : ','
  return gridToMarkdown(lines.map((l) => l.split(delim)))
}

function gridToMarkdown(grid: string[][]): string {
  if (!grid.length || !grid[0]?.length) return ''
  const cols = Math.max(...grid.map((r) => r.length))
  const norm = grid.map((r) => {
    const row = [...r]
    while (row.length < cols) row.push('')
    return row.map((c) => c.trim().replace(/\|/g, '\\|'))
  })
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  return [
    line(norm[0]),
    `| ${norm[0].map(() => '---').join(' | ')} |`,
    ...norm.slice(1).map(line),
  ].join('\n')
}
