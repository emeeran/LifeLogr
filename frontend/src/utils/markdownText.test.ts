import { describe, expect, it } from 'vitest'
import { delimitedToMarkdown, stripMarkdown } from './markdownText'

describe('stripMarkdown', () => {
  it('drops media and markup, keeps link text', () => {
    expect(
      stripMarkdown('# Day\n![pic](/m/1) see [docs](http://x) **bold** <audio src="a"></audio>'),
    ).toBe('Day see docs bold')
  })
})

describe('delimitedToMarkdown', () => {
  it('builds a padded, escaped table from CSV or TSV', () => {
    expect(delimitedToMarkdown('a,b\n1,x|y\n2')).toBe(
      '| a | b |\n| --- | --- |\n| 1 | x\\|y |\n| 2 |  |',
    )
    expect(delimitedToMarkdown('h1\th2\nv1\tv2')).toBe('| h1 | h2 |\n| --- | --- |\n| v1 | v2 |')
  })
  it('needs a header and at least one row', () => {
    expect(delimitedToMarkdown('only,header')).toBe('')
  })
})
