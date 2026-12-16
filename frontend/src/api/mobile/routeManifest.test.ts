// The frontend half of the route-manifest contract (`mobile/route-manifest.json`;
// the Rust half is `core/tests/contract.rs`). Every command the phone router
// invokes must be one the phone implements. Without this check, the rebuilt
// phone app shipped with no `media_list_by_entry`, and every entry's
// attachments failed with "Command ... not found".

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { cwd } from 'node:process'

// Vitest runs with the frontend package as cwd.
const router = readFileSync(`${cwd()}/src/api/mobile/router.ts`, 'utf-8')
const manifest = JSON.parse(readFileSync(`${cwd()}/../mobile/route-manifest.json`, 'utf-8')) as {
  command: string
}[]

describe('mobile route manifest', () => {
  it('lists every command the phone router invokes', () => {
    const invoked = new Set([...router.matchAll(/invoke\('([a-z_]+)'/g)].map((m) => m[1]))
    expect(invoked.size).toBeGreaterThan(30)
    const known = new Set(manifest.map((row) => row.command))
    expect([...invoked].filter((c) => !known.has(c))).toEqual([])
  })
})
