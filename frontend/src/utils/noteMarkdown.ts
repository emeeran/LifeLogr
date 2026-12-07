// Note-body Markdown helpers: [[wiki links]], GFM task toggling and the
// heading outline. All of them skip fenced code blocks and inline code spans,
// so `[[x]]` / `- [ ]` / `# x` inside code are left alone — the same text the
// renderer shows literally.

/** [start, end) character ranges of fenced code blocks and inline code. */
export function codeRanges(src: string): [number, number][] {
  const ranges: [number, number][] = []
  let offset = 0
  let fence: { char: string; len: number; start: number } | null = null
  for (const line of src.split('\n')) {
    const lineEnd = offset + line.length
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (m && m[1][0] === fence.char && m[1].length >= fence.len) {
        ranges.push([fence.start, lineEnd])
        fence = null
      }
    } else if (m) {
      fence = { char: m[1][0], len: m[1].length, start: offset }
    } else {
      const inline = /(`+)[^`]*?\1/g
      let im: RegExpExecArray | null
      while ((im = inline.exec(line))) {
        ranges.push([offset + im.index, offset + im.index + im[0].length])
      }
    }
    offset = lineEnd + 1
  }
  if (fence) ranges.push([fence.start, src.length])
  return ranges
}

function inRanges(ranges: [number, number][], idx: number): boolean {
  return ranges.some(([s, e]) => idx >= s && idx < e)
}

// ── [[wiki links]] ──────────────────────────────────────────────────────────

/** `[[Target]]` or `[[Target|label]]` — no brackets, pipes or newlines inside. */
const WIKILINK_RE = /\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g
const NOTE_HREF_PREFIX = '#note:'

export interface WikiLink {
  target: string
  label: string
  start: number
  end: number
}

export function findWikiLinks(src: string): WikiLink[] {
  const code = codeRanges(src)
  const out: WikiLink[] = []
  for (const m of src.matchAll(WIKILINK_RE)) {
    const start = m.index ?? 0
    if (inRanges(code, start)) continue
    const target = m[1].trim()
    if (!target) continue
    out.push({
      target,
      label: (m[2] ?? m[1]).trim(),
      start,
      end: start + m[0].length,
    })
  }
  return out
}

function noteHref(target: string): string {
  return (
    NOTE_HREF_PREFIX +
    encodeURIComponent(target).replace(/\(/g, '%28').replace(/\)/g, '%29')
  )
}

/** The link target of a preview anchor's href, or null if it isn't a note link. */
export function parseNoteHref(href: string | null | undefined): string | null {
  if (!href) return null
  const i = href.indexOf(NOTE_HREF_PREFIX)
  if (i < 0) return null
  try {
    return decodeURIComponent(href.slice(i + NOTE_HREF_PREFIX.length))
  } catch {
    return null
  }
}

/** Rewrite wiki links as ordinary Markdown links (`#note:<target>` hrefs) so
 *  the shared sanitized renderer turns them into anchors the preview's click
 *  handler can intercept. */
export function wikiLinksToMarkdown(src: string): string {
  const links = findWikiLinks(src)
  if (!links.length) return src
  let out = ''
  let last = 0
  for (const l of links) {
    const label = l.label.replace(/\\/g, '\\\\')
    out += src.slice(last, l.start) + `[${label}](<${noteHref(l.target)}>)`
    last = l.end
  }
  return out + src.slice(last)
}

/** The `[[query` being typed right before the caret, if any. */
export function wikiLinkQueryAt(
  src: string,
  caret: number,
): { start: number; query: string } | null {
  const before = src.slice(0, caret)
  const m = /\[\[([^[\]|\n]*)$/.exec(before)
  if (!m) return null
  if (inRanges(codeRanges(src), m.index)) return null
  return { start: m.index, query: m[1] }
}

// ── GFM task lists ───────────────────────────────────────────────────────────

const TASK_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](?=\s|$)/

/** Flip the `index`-th task checkbox (document order, code excluded) —
 *  the same order the preview renders its checkboxes in. */
export function toggleTaskAt(src: string, index: number): string {
  const code = codeRanges(src)
  let offset = 0
  let seen = 0
  const lines = src.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = TASK_RE.exec(lines[i])
    if (m && !inRanges(code, offset)) {
      if (seen === index) {
        const mark = m[2] === ' ' ? 'x' : ' '
        lines[i] = `${m[1]}[${mark}]${lines[i].slice(m[0].length)}`
        return lines.join('\n')
      }
      seen++
    }
    offset += lines[i].length + 1
  }
  return src
}

// ── Outline ──────────────────────────────────────────────────────────────────

export interface OutlineItem {
  level: number
  text: string
  /** Character offset of the heading line in the source. */
  offset: number
}

export function extractOutline(src: string): OutlineItem[] {
  const code = codeRanges(src)
  const out: OutlineItem[] = []
  let offset = 0
  for (const line of src.split('\n')) {
    const m = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (m && !inRanges(code, offset)) {
      const text = m[2].replace(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g, (_, t, l) => l ?? t)
      out.push({ level: m[1].length, text: text.trim(), offset })
    }
    offset += line.length + 1
  }
  return out
}

// ── List-row helpers ─────────────────────────────────────────────────────────

/** A one-line, markup-free preview of a body snippet for list rows. */
export function plainSnippet(src: string, title?: string | null): string {
  const text = plainSnippetRaw(src)
  // A body that opens with `# <its own title>` would repeat the row's title.
  const t = (title ?? '').trim()
  if (t && text.toLowerCase().startsWith(t.toLowerCase()))
    return text.slice(t.length).replace(/^[\s:—-]+/, '')
  return text
}

function plainSnippetRaw(src: string): string {
  return src
    .replace(/<!--ENC\{[^}]*\}-->/g, '🔒')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g, (_, t, l) => l ?? t)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Split `text` around case-insensitive matches of `query` (for <mark>). */
export function highlightParts(text: string, query: string): { text: string; hit: boolean }[] {
  const q = query.trim()
  if (!q) return [{ text, hit: false }]
  const parts: { text: string; hit: boolean }[] = []
  const lower = text.toLowerCase()
  const needle = q.toLowerCase()
  let i = 0
  for (;;) {
    const j = lower.indexOf(needle, i)
    if (j < 0) break
    if (j > i) parts.push({ text: text.slice(i, j), hit: false })
    parts.push({ text: text.slice(j, j + q.length), hit: true })
    i = j + q.length
  }
  if (i < text.length) parts.push({ text: text.slice(i), hit: false })
  return parts
}

/** "14:05" today, "Mon" this week, "3 Dec" this year, else "3 Dec 2025". */
export function shortDate(iso: string, now = new Date()): string {
  const d = new Date(iso.endsWith('Z') || /[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z')
  if (Number.isNaN(d.getTime())) return ''
  const sameDay = d.toDateString() === now.toDateString()
  if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const days = (now.getTime() - d.getTime()) / 86_400_000
  if (days >= 0 && days < 6) return d.toLocaleDateString([], { weekday: 'short' })
  if (d.getFullYear() === now.getFullYear())
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' })
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })
}

export type NoteSort = 'updated' | 'created' | 'title'

/** Pinned first, then the chosen order. */
export function sortNotes<
  T extends { is_pinned: boolean; updated_at: string; created_at: string; title: string | null },
>(notes: readonly T[], sort: NoteSort): T[] {
  return [...notes].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1
    if (sort === 'title')
      return (a.title ?? '').trim().localeCompare((b.title ?? '').trim(), undefined, {
        sensitivity: 'base',
      })
    const key = sort === 'created' ? 'created_at' : 'updated_at'
    return (b[key] ?? '').localeCompare(a[key] ?? '')
  })
}
