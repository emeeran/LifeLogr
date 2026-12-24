import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * SyncTab — desktop "Sync with mobile" screen: status readout, toggle,
 * pairing code, and device revocation.
 */

const sync = vi.hoisted(() => ({
  setDeviceSync: vi.fn(async (enabled: boolean) => ({
    enabled,
    running: enabled,
    host: '192.168.1.50',
    port: 18766,
    persisted: true,
  })),
  initPairing: vi.fn(async () => ({ pairing_id: 'abc123', salt: 'deadbeef', code: '123456' })),
  listSyncDevices: vi.fn(async () => [
    {
      id: 1,
      name: 'phone',
      paired_at: '2026-01-01T10:00:00',
      revoked: false,
      last_seen_at: null,
    },
  ]),
  revokeSyncDevice: vi.fn(async () => ({ status: 'revoked' })),
}))
vi.mock('../../../api/sync', () => sync)
vi.mock('../../../api/settings', () => ({
  getSettings: vi.fn(async () => ({
    ai: {},
    weather: { enabled: false },
    map: { online_tiles: false },
    security: { media_encryption_enabled: false, recovery_kit_exported_at: '' },
    device_sync: { enabled: true, running: true, host: '192.168.1.50', port: 18766 },
    storage: {},
    version: 'test',
    app_name: 'LifeSuvadi',
  })),
}))

import { mountSettled } from '../testHelpers'
import SyncTab from './SyncTab'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('SyncTab', () => {
  it('shows the LAN address and paired devices', async () => {
    const w = await mountSettled(<SyncTab />)
    expect(w.text()).toContain('Sync with mobile')
    expect(w.text()).toContain('http://192.168.1.50:18766')
    expect(w.text()).toContain('phone')
  })

  it('toggles the listener off through setDeviceSync', async () => {
    const w = await mountSettled(<SyncTab />)
    await w.click(w.get('[role="switch"]'))
    expect(sync.setDeviceSync).toHaveBeenCalledWith(false)
  })

  it('starts pairing and displays the six-digit code', async () => {
    const w = await mountSettled(<SyncTab />)
    await w.click('Start pairing')
    expect(sync.initPairing).toHaveBeenCalled()
    expect(w.text()).toContain('123 456')
    expect(w.text()).toContain('Address')
  })

  it('requires a second click before revoking a device', async () => {
    const w = await mountSettled(<SyncTab />)
    await w.click('Revoke')
    expect(sync.revokeSyncDevice).not.toHaveBeenCalled()
    await w.click('Confirm')
    expect(sync.revokeSyncDevice).toHaveBeenCalledWith(1)
  })
})
