/** Plain-text helpers for markdown bodies (no DOM, no Vue). */

/** Markdown → speakable plain text: media, image and link syntax removed,
 *  markup characters blanked, whitespace collapsed. Used for read-aloud. */
export function stripMarkdown(s: string): string {
  return s
    .replace(/<audio[\s\S]*?<\/audio>/gi, ' ')
    .replace(/<video[\s\S]*?<\/video>/gi, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~`>-]/g, ' ')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Tab- or comma-delimited text (a dropped CSV) → a markdown table. Returns ''
 *  when there is no header + row to build a table from. */
export function delimitedToMarkdown(text: string): string {
  const lines = text
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => l.length > 0)
  if (lines.length < 2) return ''
  const delim = lines[0].includes('\t') ? '\t' : ','
  const grid = lines.map((l) => l.split(delim))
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
