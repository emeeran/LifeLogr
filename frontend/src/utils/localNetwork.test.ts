import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { mediaPull, mediaSyncFiles, pair, runNow } from '../api/mobile/sync'
import {
  LOCAL_NETWORK_DENIED,
  _resetLocalNetworkForTests,
  ensureLocalNetwork,
} from './localNetwork'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({})) }))

let allowed = false
const request = vi.fn()
const answer = (allow: boolean) => {
  allowed = allow
  window.dispatchEvent(new Event('lifelogr-local-network'))
}

beforeEach(() => {
  allowed = false
  request.mockReset()
  vi.mocked(invoke).mockClear()
  _resetLocalNetworkForTests()
  window.LifeSuvadiLocalNetwork = { granted: () => allowed, request }
})
afterEach(() => {
  delete window.LifeSuvadiLocalNetwork
})

describe('ensureLocalNetwork', () => {
  it('does nothing without the Android bridge', async () => {
    delete window.LifeSuvadiLocalNetwork
    await expect(ensureLocalNetwork()).resolves.toBeUndefined()
  })

  it('does not prompt when access is already allowed', async () => {
    allowed = true
    await ensureLocalNetwork()
    expect(request).not.toHaveBeenCalled()
  })

  it('shares one prompt between callers and resolves once allowed', async () => {
    const both = Promise.all([ensureLocalNetwork(), ensureLocalNetwork({ auto: true })])
    expect(request).toHaveBeenCalledTimes(1)
    answer(true)
    await both
  })

  it('explains a refusal, and only a manual retry prompts again', async () => {
    request.mockImplementation(() => answer(false))
    await expect(ensureLocalNetwork({ auto: true })).rejects.toThrow(LOCAL_NETWORK_DENIED)
    await expect(ensureLocalNetwork({ auto: true })).rejects.toThrow(LOCAL_NETWORK_DENIED)
    expect(request).toHaveBeenCalledTimes(1)
    await expect(ensureLocalNetwork()).rejects.toThrow(LOCAL_NETWORK_DENIED)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('stops every call that contacts the desktop when refused', async () => {
    request.mockImplementation(() => answer(false))
    const calls = [
      () => pair({ host: '192.168.1.50', port: 18766, code: '123456', deviceName: 'pixel' }),
      () => runNow(),
      () => mediaPull('abc'),
      () => mediaSyncFiles(),
    ]
    for (const call of calls) await expect(call()).rejects.toThrow(LOCAL_NETWORK_DENIED)
    expect(invoke).not.toHaveBeenCalled()
  })
})
