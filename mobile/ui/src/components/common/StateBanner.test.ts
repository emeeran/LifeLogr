import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import StateBanner from './StateBanner.vue'

/**
 * StateBanner — the shared presentation-state block. Exactly one of
 * loading / error / empty renders (error wins), each with the right aria
 * semantics: failures are announced (role="alert"), loading is polite
 * (role="status" + aria-live), empties are plain text.
 */

function mountBanner(props: Record<string, unknown> = {}) {
  return mount(StateBanner, { props })
}

describe('StateBanner states', () => {
  it('renders nothing when no state is given', () => {
    const wrapper = mountBanner()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  it('renders the loading state with a spinner and polite aria', () => {
    const wrapper = mountBanner({ loading: 'Loading…' })
    expect(wrapper.text()).toContain('Loading…')
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
    expect(wrapper.find('[role="status"]').attributes('aria-live')).toBe(
      'polite',
    )
    // Spinner convention shared with ShutdownOverlay / EncryptionBadge.
    expect(wrapper.find('svg.animate-spin').exists()).toBe(true)
    expect(wrapper.find('[role="status"]').classes()).toContain(
      'text-text-muted',
    )
  })

  it('renders the error state as an alert in danger colour', () => {
    const wrapper = mountBanner({ error: 'Failed to load' })
    expect(wrapper.text()).toContain('Failed to load')
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.find('[role="alert"]').classes()).toContain('text-danger')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it('renders the empty state as plain muted text', () => {
    const wrapper = mountBanner({ empty: 'No entries yet.' })
    expect(wrapper.text()).toContain('No entries yet.')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.find('div.text-center').classes()).toContain(
      'text-text-muted',
    )
  })

  it('gives precedence to error, then loading, then empty', () => {
    const both = mountBanner({
      error: 'boom',
      loading: 'Loading…',
      empty: 'empty',
    })
    expect(both.text()).toContain('boom')
    expect(both.text()).not.toContain('Loading…')

    const mid = mountBanner({ loading: 'Loading…', empty: 'empty' })
    expect(mid.text()).toContain('Loading…')
    expect(mid.text()).not.toContain('empty')
  })

  it('appends per-state slot content beneath the message', () => {
    const wrapper = mount(StateBanner, {
      props: { empty: 'Nothing here' },
      slots: { empty: '<button>Retry</button>' },
    })
    expect(wrapper.find('button').exists()).toBe(true)
    expect(wrapper.find('button').text()).toBe('Retry')
    // Slot content renders under the message, in the same state block.
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})
