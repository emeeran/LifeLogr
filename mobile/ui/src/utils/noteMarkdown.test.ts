import { describe, expect, it } from 'vitest'
import {
  codeRanges,
  extractOutline,
  findWikiLinks,
  parseNoteHref,
  toggleTaskAt,
  wikiLinkQueryAt,
  wikiLinksToMarkdown,
} from './noteMarkdown'
import { renderMarkdown } from './markdown'

describe('codeRanges', () => {
  it('covers fenced blocks and inline spans', () => {
    const src = 'a `x` b\n```\ncode\n```\nc'
    const r = codeRanges(src)
    expect(r).toHaveLength(2)
    expect(src.slice(...r[0])).toBe('`x`')
    expect(src.slice(...r[1])).toBe('```\ncode\n```')
  })
  it('treats an unclosed fence as running to the end', () => {
    expect(codeRanges('```\nopen')).toEqual([[0, 8]])
  })
})

describe('wiki links', () => {
  it('finds plain and aliased links, skipping code', () => {
    const links = findWikiLinks('see [[Alpha]] and [[Beta Note|beta]] `[[Nope]]`')
    expect(links.map((l) => [l.target, l.label])).toEqual([
      ['Alpha', 'Alpha'],
      ['Beta Note', 'beta'],
    ])
  })

  it('renders to sanitized anchors whose href round-trips', () => {
    const md = wikiLinksToMarkdown('go to [[Plans (2027)|the plan]] now')
    const html = renderMarkdown(md)
    const href = /href="([^"]+)"/.exec(html)?.[1]
    expect(html).toContain('>the plan</a>')
    expect(parseNoteHref(href)).toBe('Plans (2027)')
  })

  it('leaves text without links untouched', () => {
    expect(wikiLinksToMarkdown('no links')).toBe('no links')
    expect(parseNoteHref('https://example.com')).toBeNull()
  })

  it('reports the in-progress [[query before the caret', () => {
    const src = 'x [[Pro'
    expect(wikiLinkQueryAt(src, src.length)).toEqual({ start: 2, query: 'Pro' })
    expect(wikiLinkQueryAt('x [[Done]] y', 12)).toBeNull()
    expect(wikiLinkQueryAt('`[[co`', 5)).toBeNull()
  })
})

describe('toggleTaskAt', () => {
  const src = '- [ ] one\n```\n- [ ] code\n```\n* [x] two\n1. [ ] three'
  it('flips the nth task in document order, skipping code', () => {
    expect(toggleTaskAt(src, 0)).toContain('- [x] one')
    expect(toggleTaskAt(src, 1)).toContain('* [ ] two')
    expect(toggleTaskAt(src, 2)).toContain('1. [x] three')
    expect(toggleTaskAt(src, 1)).toContain('- [ ] code')
  })
  it('is a no-op for an out-of-range index', () => {
    expect(toggleTaskAt(src, 9)).toBe(src)
  })
  it('matches the number of checkboxes the renderer emits', () => {
    const count = (renderMarkdown(src).match(/type="checkbox"/g) ?? []).length
    expect(count).toBe(3)
  })
})

describe('extractOutline', () => {
  it('lists ATX headings with offsets, skipping code', () => {
    const src = '# Title\ntext\n```\n# not\n```\n## Sub [[Link|alias]] ##'
    const out = extractOutline(src)
    expect(out.map((o) => [o.level, o.text])).toEqual([
      [1, 'Title'],
      [2, 'Sub alias'],
    ])
    expect(src.slice(out[1].offset).startsWith('## Sub')).toBe(true)
  })
})

describe('plainSnippet', () => {
  it('strips markup and a leading heading that repeats the title', async () => {
    const { plainSnippet } = await import('./noteMarkdown')
    expect(plainSnippet('# Plan\n\nSee [[Other|it]] **now**', 'Plan')).toBe('See it now')
    expect(plainSnippet('- [ ] milk\n- [x] eggs')).toBe('milk eggs')
  })
})
