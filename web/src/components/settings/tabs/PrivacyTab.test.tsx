import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * PrivacyTab — the weather auto-fill opt-in round-trips through
 * updateSettings({ weather: { enabled } }), and the report's generic weather
 * surface renders with the proper label.
 */

vi.mock('../../../api/system', () => ({
  getEgressReport: vi.fn(async () => ({
    cloud_ai: { leaves_device: false, note: 'local' },
    cloud_backup: { configured: [], scheduled: false, note: 'none' },
    web_clip: { leaves_device: false, note: 'url only' },
    ocr: { leaves_device: false, engine: 'tesseract', note: 'local' },
    embeddings: { leaves_device: false, note: 'local' },
    weather: {
      leaves_device: false,
      provider: 'Open-Meteo',
      note: 'rounded coordinates only',
    },
  })),
}))

const updateSettings = vi.hoisted(() => vi.fn(async () => ({ status: 'ok' })))
vi.mock('../../../api/settings', () => ({
  getSettings: vi.fn(async () => ({
    ai: {},
    weather: { enabled: false },
    map: { online_tiles: false },
    storage: {},
    version: 'test',
    app_name: 'LifeSuvadi',
  })),
  updateSettings,
}))

import { mountSettled } from '../testHelpers'
import PrivacyTab from './PrivacyTab'

beforeEach(() => {
  updateSettings.mockClear()
})

describe('PrivacyTab weather auto-fill', () => {
  it('renders the opt-in toggle and the generic weather egress card', async () => {
    const w = await mountSettled(<PrivacyTab />)
    expect(w.text()).toContain('Weather for geotagged entries')
    // The extra-surface card gets a proper label, not the raw key.
    expect(w.text()).toContain('Weather auto-fill (geotagged entries)')
    expect(w.text()).toContain('rounded coordinates only')
    expect(w.text()).toContain('on-device') // leaves_device false → green badge
  })

  it('round-trips the toggle through updateSettings', async () => {
    const w = await mountSettled(<PrivacyTab />)
    await w.click(w.get('button[role="switch"]'))
    expect(updateSettings).toHaveBeenCalledWith({ weather: { enabled: true } })
    expect(w.get('button[role="switch"]').getAttribute('aria-checked')).toBe('true')
  })

  it('reverts the toggle and surfaces the error when the update fails', async () => {
    updateSettings.mockRejectedValueOnce(new Error('offline'))
    const w = await mountSettled(<PrivacyTab />)
    await w.click(w.get('button[role="switch"]'))
    expect(w.text()).toContain('offline')
    // Switch state reverted (aria-checked back to false).
    expect(w.get('button[role="switch"]').getAttribute('aria-checked')).toBe('false')
  })
})
