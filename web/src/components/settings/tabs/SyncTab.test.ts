import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'

/**
 * SyncTab — desktop "Sync with mobile" screen: status readout, toggle,
 * pairing code, and device revocation.
 */

const setDeviceSync = vi.fn(async (enabled: boolean) => ({
  enabled,
  running: enabled,
  host: '192.168.1.50',
  port: 18766,
  persisted: true,
}))
const initPairing = vi.fn(async () => ({
  pairing_id: 'abc123',
  salt: 'deadbeef',
  code: '123456',
}))
const listSyncDevices = vi.fn(async () => [
  {
    id: 1,
    name: 'phone',
    paired_at: '2026-01-01T10:00:00',
    revoked: false,
    last_seen_at: null,
  },
])
const revokeSyncDevice = vi.fn(async (_id: number) => ({ status: 'revoked' }))

vi.mock('../../../api/settings', () => ({
  getSettings: vi.fn(async () => ({
    ai: {},
    weather: { enabled: false },
    map: { online_tiles: false },
    security: { media_encryption_enabled: false, recovery_kit_exported_at: '' },
    device_sync: {
      enabled: true,
      running: true,
      host: '192.168.1.50',
      port: 18766,
    },
    storage: {},
    version: 'test',
    app_name: 'LifeSuvadi',
  })),
}))

vi.mock('../../../api/sync', () => ({
  setDeviceSync: (enabled: boolean) => setDeviceSync(enabled),
  initPairing: () => initPairing(),
  listSyncDevices: () => listSyncDevices(),
  revokeSyncDevice: (id: number) => revokeSyncDevice(id),
}))

async function mountTab() {
  const { default: SyncTab } = await import('./SyncTab.vue')
  const wrapper = mount(SyncTab, {
    global: { plugins: [createPinia()] },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  setDeviceSync.mockClear()
  initPairing.mockClear()
  listSyncDevices.mockClear()
  revokeSyncDevice.mockClear()
})

describe('SyncTab', () => {
  it('shows the LAN address and paired devices', async () => {
    const wrapper = await mountTab()
    expect(wrapper.text()).toContain('Sync with mobile')
    expect(wrapper.text()).toContain('http://192.168.1.50:18766')
    expect(wrapper.text()).toContain('phone')
    wrapper.unmount()
  })

  it('toggles the listener off through setDeviceSync', async () => {
    const wrapper = await mountTab()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()
    expect(setDeviceSync).toHaveBeenCalledWith(false)
    wrapper.unmount()
  })

  it('starts pairing and displays the six-digit code', async () => {
    const wrapper = await mountTab()
    const start = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Start pairing'))
    expect(start).toBeTruthy()
    await start!.trigger('click')
    await flushPromises()
    expect(initPairing).toHaveBeenCalled()
    expect(wrapper.text()).toContain('123 456')
    expect(wrapper.text()).toContain('Address')
    wrapper.unmount()
  })

  it('requires a second click before revoking a device', async () => {
    const wrapper = await mountTab()
    const btn = () =>
      wrapper.findAll('button').find((b) => /Revoke|Confirm/.test(b.text()))
    await btn()!.trigger('click')
    expect(revokeSyncDevice).not.toHaveBeenCalled()
    await btn()!.trigger('click')
    await flushPromises()
    expect(revokeSyncDevice).toHaveBeenCalledWith(1)
    wrapper.unmount()
  })
})
