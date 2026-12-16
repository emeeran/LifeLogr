// Regression guard for the 0.26.x phone Calendar that rendered unstyled.
// A route written as `component: () => isMobile ? import(a) : import(b)`
// builds into ONE Vite preload whose dependency list drops the mobile view's
// scoped CSS chunk. The dev server doesn't bundle, so only the APK showed it.
// Routes must pick between named loader functions instead.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { cwd } from 'node:process'

// Vitest runs with the frontend package as cwd.
const source = readFileSync(`${cwd()}/src/router.ts`, 'utf-8')
  // Drop comments: the explanatory note in router.ts quotes the bad pattern.
  .replace(/\/\/.*$/gm, '')

describe('router lazy imports', () => {
  it('never puts two dynamic imports in one conditional expression', () => {
    expect(source).not.toMatch(/\?\s*import\(/)
    expect(source).not.toMatch(/:\s*import\(/)
  })
})
