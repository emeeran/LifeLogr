/**
 * The packaged apps must let the update check through. The browser build has no
 * CSP, so a missing origin only shows in the desktop and Android shells, where
 * it looks exactly like being offline.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { cwd } from 'node:process'
import { RELEASES_API } from './useUpdateChecker'

const root = cwd().replace(/\/frontend$/, '')
const read = (path: string) => readFileSync(`${root}/${path}`, 'utf-8')

describe.each([
  ['desktop', 'shell', 'shell:allow-open'],
  ['mobile', 'opener', 'opener:allow-open-url'],
])('%s shell', (shell, plugin, permission) => {
  it('allows the update check in connect-src', () => {
    const conf = JSON.parse(read(`${shell}/src-tauri/tauri.conf.json`)) as {
      app: { security: { csp: string } }
    }
    const connect = conf.app.security.csp
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .find(([name]) => name === 'connect-src')
    expect(connect).toContain(new URL(RELEASES_API).origin)
  })

  it('can open the download link outside the app', () => {
    const caps = JSON.parse(
      read(`${shell}/src-tauri/capabilities/default.json`),
    ) as { permissions: (string | { identifier: string })[] }
    const ids = caps.permissions.map((p) =>
      typeof p === 'string' ? p : p.identifier,
    )
    expect(ids).toContain(permission)
    expect(read(`${shell}/src-tauri/Cargo.toml`)).toMatch(
      new RegExp(`^tauri-plugin-${plugin}\\s*=`, 'm'),
    )
  })
})
