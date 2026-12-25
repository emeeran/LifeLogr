import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'

/** DevicesPanel mount smoke test — the sync-listener toggle renders, the
 *  paired-device list renders from the API, and starting a pairing window
 *  shows the 6-digit code (never stored, only displayed once). */

const mocks = vi.hoisted(() => ({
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
  pairInit: vi.fn(async () => ({ pairing_id: 'abc123', salt: 'aabb', code: '654321' })),
  revoke: vi.fn(async () => undefined),
}))
vi.mock('../../../api/sync', () => ({ deviceSyncApi: mocks }))

const confirmMock = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../../../composables/useConfirm', () => ({
  useConfirm: () => ({ confirm: confirmMock }),
}))

import { mountSettled } from '../testHelpers'
import DevicesPanel from './DevicesPanel'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('DevicesPanel mount', () => {
  it('renders the listener toggle and the paired-device list', async () => {
    const w = await mountSettled(<DevicesPanel />)
    expect(mocks.getState).toHaveBeenCalled()
    expect(mocks.listDevices).toHaveBeenCalled()
    expect(w.text()).toContain('Allow device sync')
    expect(w.text()).toContain('Pixel 8')
    expect(w.text()).toContain('Revoked')
    expect(w.text()).not.toContain('No phones paired yet')
    expect(w.all('[role="switch"]')).toHaveLength(1)
  })

  it('toggling the switch calls setState and toasts', async () => {
    mocks.setState.mockResolvedValueOnce({ enabled: true, persisted: false, detail: '' })
    const onToast = vi.fn()
    const w = await mountSettled(<DevicesPanel onToast={onToast} />)
    await w.click(w.get('[role="switch"]'))
    expect(mocks.setState).toHaveBeenCalledWith(true)
    expect(onToast).toHaveBeenCalledWith('success', expect.stringContaining('started'))
  })

  it('starting a pairing window shows the code, not the phone list state', async () => {
    const w = await mountSettled(<DevicesPanel />)
    fireEvent.change(w.get('input[type="text"]'), { target: { value: 'My phone' } })
    await w.click('Pair a device')
    expect(mocks.pairInit).toHaveBeenCalledWith('My phone')
    expect(w.text()).toContain('654321')
    expect(w.text()).toContain('Waiting for the phone')
  })

  it('revoke asks for confirmation before cutting the device off', async () => {
    const w = await mountSettled(<DevicesPanel />)
    await w.click('Revoke')
    expect(confirmMock).toHaveBeenCalled()
    expect(mocks.revoke).toHaveBeenCalledWith(1)
  })
})
