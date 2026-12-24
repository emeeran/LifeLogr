import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'

/**
 * Mount smoke test for SettingsView — setup-order / mount-crash guard, tab-id
 * migration, deep links and the settings-search jump. The tab bodies are
 * mocked: AboutTab imports `CHANGELOG.md?raw`, which lives outside the vitest
 * project root, so the module runner refuses to transform it.
 */

vi.mock('./tabs/AppearanceTab', () => ({ default: () => <div data-tab="appearance" /> }))
vi.mock('./tabs/AITab', () => ({ default: () => <div data-tab="ai" /> }))
vi.mock('./tabs/DataTab', () => ({
  default: ({ requestedPill }: { requestedPill: string | null }) => (
    <div data-tab="data" data-pill={requestedPill} data-setting-key="Storage" />
  ),
}))
vi.mock('./tabs/TagsTab', () => ({ default: () => <div data-tab="tags" /> }))
vi.mock('./tabs/SyncTab', () => ({ default: () => <div data-tab="sync" /> }))
vi.mock('./tabs/PrivacyTab', () => ({ default: () => <div data-tab="privacy" /> }))
vi.mock('./tabs/DedicationTab', () => ({ default: () => <div data-tab="dedication" /> }))
vi.mock('./tabs/AboutTab', () => ({ default: () => <div data-tab="about" /> }))

import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import SettingsView from './SettingsView'
import { mountSettled } from './testHelpers'

const scrollIntoView = vi.fn()

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore)
  scrollIntoView.mockClear()
  window.HTMLElement.prototype.scrollIntoView = scrollIntoView
})

describe('SettingsView mount', () => {
  it('mounts on the default tab and renders the tab bar', async () => {
    const w = await mountSettled(<SettingsView />)
    expect(w.text()).toContain('Appearance')
    expect(w.text()).toContain('Data')
    expect(w.get('[data-tab]').dataset.tab).toBe('appearance')
  })

  it('migrates a legacy persisted tab id instead of showing a blank screen', async () => {
    localStorage.setItem('lifelogr-settings-tab', 'diagnostics')
    const w = await mountSettled(<SettingsView />)
    await waitFor(() => expect(w.get('[data-tab]').dataset.tab).toBe('data'))
  })

  it('consumes a deep link to a tab and one of its pills', async () => {
    const w = await mountSettled(<SettingsView />)
    act(() =>
      useUiStore.setState({ requestedSettingsTab: 'data', requestedDataPill: 'devices' }),
    )
    await waitFor(() => expect(w.get('[data-tab]').dataset.tab).toBe('data'))
    expect(w.get('[data-tab]').dataset.pill).toBe('devices')
    expect(localStorage.getItem('lifelogr-settings-tab')).toBe('data')
    expect(useUiStore.getState().requestedSettingsTab).toBeNull()
    expect(useUiStore.getState().requestedDataPill).toBeNull()
  })

  it('Enter in the search jumps to the match once its lazy tab is there', async () => {
    const w = await mountSettled(<SettingsView />)
    const search = w.get<HTMLInputElement>('input[placeholder="Search..."]')
    fireEvent.change(search, { target: { value: 'storage' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1))
    expect(scrollIntoView.mock.contexts[0]).toBe(w.get('[data-setting-key="Storage"]'))
    expect(search.value).toBe('')
  })
})
