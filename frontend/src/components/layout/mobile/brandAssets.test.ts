// Brand-asset regression tests: the teal mark is the mobile brand now —
// the lock gate shows it, the About screen points mobile at it, and the
// launcher icon source must stay in sync with public/logo-teal.png. A
// renamed or deleted asset would otherwise ship silently (a broken img
// or the stale blue mark) — these fail the build instead.

import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { existsSync, readFileSync } from 'node:fs'
import { cwd } from 'node:process'
import LockGate from './LockGate.vue'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

// Vitest runs with the frontend package as cwd.
const frontendRoot = `${cwd()}/`

describe('brand assets', () => {
  it('launcher icon sources are RGBA (Tauri refuses to build otherwise)', () => {
    for (const name of ['32x32', '64x64', '128x128', '128x128@2x', 'icon']) {
      const png = readFileSync(`${frontendRoot}../mobile/src-tauri/icons/${name}.png`, 'latin1')
      expect(png.charCodeAt(25), `${name}.png colour type`).toBe(6)
    }
  })

  it('the teal mark and the classic logo exist in public/', () => {
    expect(existsSync(`${frontendRoot}public/logo-teal.png`), 'public/logo-teal.png is missing').toBe(true)
    expect(existsSync(`${frontendRoot}public/logo.png`), 'public/logo.png is missing').toBe(true)
  })

  it('the launcher icon source exists next to the app manifest', () => {
    expect(
      existsSync(`${frontendRoot}../mobile/src-tauri/icons/icon.png`),
      'mobile/src-tauri/icons/icon.png is missing — regenerate with `npx @tauri-apps/cli icon`',
    ).toBe(true)
  })

  it('the lock gate carries the teal brand mark', async () => {
    const { invoke } = await import('@tauri-apps/api/core')
    vi.mocked(invoke).mockResolvedValue({ is_set: true })
    const wrapper = mount(LockGate)
    await wrapper.vm.$nextTick()
    const logo = wrapper.get('img.lock-logo')
    expect(logo.attributes('src')).toBe('/logo-teal.png')
  })

  it('the About screen points mobile at the teal mark', () => {
    // Mounting AboutTab needs the whole settings stack (stores, update
    // checker, API); the src binding is one line, so pin it here instead.
    const source = readFileSync(
      `${frontendRoot}src/components/settings/tabs/AboutTab.vue`,
      'utf-8',
    )
    expect(source).toContain("isMobile ? '/logo-teal.png' : '/logo.png'")
  })
})
