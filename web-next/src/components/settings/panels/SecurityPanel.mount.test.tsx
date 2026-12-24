import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * SecurityPanel mount smoke test — the no-kit warning shows exactly when
 * media encryption is on and no kit has been exported, and the export
 * flow downloads the kit file.
 */

const api = vi.hoisted(() => ({
  getSettings: vi.fn(),
  exportRecoveryKit: vi.fn(),
  importRecoveryKit: vi.fn(),
}))
vi.mock('../../../api/settings', () => api)

import { mountSettled } from '../testHelpers'
import SecurityPanel from './SecurityPanel'

function setSecurity(media_encryption_enabled: boolean, recovery_kit_exported_at: string) {
  api.getSettings.mockResolvedValue({
    security: { media_encryption_enabled, recovery_kit_exported_at },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  setSecurity(false, '')
})

describe('SecurityPanel mount', () => {
  it('renders the export and restore rows', async () => {
    const w = await mountSettled(<SecurityPanel />)
    expect(w.text()).toContain('Export recovery kit')
    expect(w.text()).toContain('Restore from recovery kit')
    expect(w.text()).not.toContain('no recovery kit')
  })

  it('warns when encryption is on and no kit exists', async () => {
    setSecurity(true, '')
    const w = await mountSettled(<SecurityPanel />)
    expect(w.text()).toContain('no recovery kit')
  })

  it('no warning once a kit has been exported', async () => {
    setSecurity(true, '2026-11-07T00:00:00Z')
    const w = await mountSettled(<SecurityPanel />)
    expect(w.text()).not.toContain('no recovery kit')
    expect(w.text()).toContain('Last exported')
  })

  it('export downloads the kit and shows the generated code', async () => {
    const createObjectURL = vi.fn(() => 'blob:x')
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = vi.fn()
    api.exportRecoveryKit.mockResolvedValue({
      kit: { format: 1 },
      code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF',
    })
    const onToast = vi.fn()
    const w = await mountSettled(<SecurityPanel onToast={onToast} />)
    await w.click(w.buttons((t) => t === 'Export')[0])
    expect(api.exportRecoveryKit).toHaveBeenCalledWith(undefined)
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('AAAA-BBBB-CCCC-DDDD-EEEE-FFFF')
    expect(onToast).toHaveBeenCalledWith('info', expect.any(String))
  })
})
