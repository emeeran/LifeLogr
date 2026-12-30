/**
 * Every SButton variant needs a rule in main.css. A missing one falls back to
 * the browser's default button colours, which are unreadable in dark mode.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { cwd } from 'node:process'

const read = (path: string) => readFileSync(`${cwd()}/src/${path}`, 'utf-8')

describe('SButton variants', () => {
  const source = read('components/settings/shared/SButton.vue')
  const union = source.match(/variant\?:\s*([^\n]*)/)?.[1] ?? ''
  const variants = [...union.matchAll(/'([^']+)'/g)].map((m) => m[1])
  const css = read('styles/main.css')

  it('are found in the component', () => {
    expect(variants).toContain('outline')
    expect(variants).toContain('primary')
  })

  it.each(variants)('%s sets its own text colour', (variant) => {
    const rule = css.match(new RegExp(`\\.sbtn-${variant} \\{([^}]*)\\}`))?.[1]
    expect(rule).toMatch(/(^|\s)color:/)
  })
})
