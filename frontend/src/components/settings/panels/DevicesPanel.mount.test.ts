import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

/** DevicesPanel mount smoke test — the sync-listener toggle renders, the
 *  paired-device list renders from the API, and starting a pairing window
 *  shows the 6-digit code (never stored, only displayed once). */

const mocks = {
  getState: vi.fn(async () => ({
    enabled: false,
    persisted: false,
    detail: 'Session-scoped.',
  })),
  setState: vi.fn(),
  listDevices: vi.fn(async () => [
    {
      id: 1,
      name: 'Pixel 8',
      paired_at: '2026-12-01T09:30:00Z',
      revoked: false,
      last_seen_at: '2026-12-02T08:00:00Z',
    },
    {
      id: 2,
      name: 'Old phone',
      paired_at: '2026-10-01T09:30:00Z',
      revoked: true,
      last_seen_at: null,
    },
  ]),
  pairInit: vi.fn(async () => ({
    pairing_id: 'abc123',
    salt: 'aabb',
    code: '654321',
  })),
  revoke: vi.fn(async () => undefined),
}

vi.mock('../../../api/sync', () => ({
  deviceSyncApi: mocks,
}))

const confirmMock = vi.fn(async () => true)
vi.mock('../../../composables/useConfirm', () => ({
  useConfirm: () => ({ confirm: confirmMock }),
}))

async function mountPanel() {
  const { default: DevicesPanel } = await import('./DevicesPanel.vue')
  const wrapper = mount(DevicesPanel)
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('DevicesPanel mount', () => {
  it('renders the listener toggle and the paired-device list', async () => {
    const wrapper = await mountPanel()
    expect(mocks.getState).toHaveBeenCalled()
    expect(mocks.listDevices).toHaveBeenCalled()
    const text = wrapper.text()
    expect(text).toContain('Allow device sync')
    expect(text).toContain('Pixel 8')
    expect(text).toContain('Revoked')
    expect(text).not.toContain('No phones paired yet')
    expect(wrapper.find('[role="switch"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('toggling the switch calls setState and toasts', async () => {
    mocks.getState.mockResolvedValueOnce({ enabled: false, persisted: false, detail: '' })
    mocks.setState.mockResolvedValueOnce({ enabled: true, persisted: false, detail: '' })
    const wrapper = await mountPanel()
    await wrapper.find('[role="switch"]').trigger('click')
    await flushPromises()
    expect(mocks.setState).toHaveBeenCalledWith(true)
    const toasts = wrapper.emitted('toast') ?? []
    expect(toasts.some(([, message]) => String(message).includes('started'))).toBe(true)
    wrapper.unmount()
  })

  it('starting a pairing window shows the code, not the phone list state', async () => {
    const wrapper = await mountPanel()
    await wrapper.find('input[type="text"]').setValue('My phone')
    const pairButton = wrapper.findAll('button').find((b) => b.text().includes('Pair a device'))
    expect(pairButton).toBeDefined()
    await pairButton!.trigger('click')
    await flushPromises()
    expect(mocks.pairInit).toHaveBeenCalledWith('My phone')
    const text = wrapper.text()
    expect(text).toContain('654321')
    expect(text).toContain('Waiting for the phone')
    wrapper.unmount()
  })

  it('revoke asks for confirmation before cutting the device off', async () => {
    const wrapper = await mountPanel()
    const revokeButton = wrapper.findAll('button').find((b) => b.text().includes('Revoke'))
    expect(revokeButton).toBeDefined()
    await revokeButton!.trigger('click')
    await flushPromises()
    expect(confirmMock).toHaveBeenCalled()
    expect(mocks.revoke).toHaveBeenCalledWith(1)
    wrapper.unmount()
  })
})
