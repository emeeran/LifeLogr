/**
 * What the packaged apps may contact. The browser build has no CSP, so a wrong
 * origin list only shows in the desktop and Android shells, where a blocked
 * update check looks exactly like being offline.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { cwd } from 'node:process'
import { RELEASES_API } from './useUpdateChecker'

const root = cwd().replace(/\/frontend$/, '')
const read = (path: string) => readFileSync(`${root}/${path}`, 'utf-8')

function connectSrc(shell: string): string[] {
  const conf = JSON.parse(read(`${shell}/src-tauri/tauri.conf.json`)) as {
    app: { security: { csp: string } }
  }
  const directives = conf.app.security.csp
    .split(';')
    .map((d) => d.trim().split(/\s+/))
  return directives.find(([name]) => name === 'connect-src') ?? []
}

describe('update check', () => {
  it('is allowed in the desktop shell', () => {
    expect(connectSrc('desktop')).toContain(new URL(RELEASES_API).origin)
  })

  it('leaves the phone without any web origin (FR-29)', () => {
    const src = connectSrc('mobile')
    expect(src).toContain('ipc:')
    expect(src.filter((s) => s.startsWith('https:') || s === '*')).toEqual([])
  })

  it('is hidden on the phone (FR-29)', () => {
    // AboutTab cannot be mounted here: it embeds CHANGELOG.md from outside the
    // vitest root. Pin the switch and the place it is used instead.
    expect(read('frontend/src/utils/runtime.ts')).toMatch(
      /const MOBILE_CAPS[^}]*updateCheck: false/,
    )
    expect(
      read('frontend/src/components/settings/tabs/AboutTab.vue'),
    ).toMatch(/<SettingsSection\s+v-if="caps\.updateCheck"\s+title="Updates"/)
  })
})

describe.each([
  ['desktop', 'shell', 'shell:allow-open'],
  ['mobile', 'opener', 'opener:allow-open-url'],
])('%s shell', (shell, plugin, permission) => {
  it('can open web links outside the app', () => {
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
