import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { JournalStats } from '../../types'

/**
 * StatsView KPI grid + empty chart:
 *  • the five metric cards reflow into one symmetric row at wide widths
 *    (lg:grid-cols-5) instead of the old 3+2 rows with an orphan gap —
 *    the stats API returns exactly these five metrics, so a sixth card
 *    would have to be fake;
 *  • a zero-entry journal shows a dedicated empty-state message inside the
 *    "Entries per week" card (bare axes/gridlines read as a broken chart).
 */

vi.mock('../../api/entries', () => ({
  entriesApi: {
    stats: vi.fn(),
  },
}))

function makeStats(overrides: Partial<JournalStats> = {}): JournalStats {
  return {
    total_entries: 42,
    total_words: 12500,
    current_streak: 3,
    longest_streak: 9,
    weekly: Array.from({ length: 12 }, () => ({
      week_start: '2026-01-05',
      count: 2,
    })),
    moods: [{ mood: 'good', count: 10 }],
    media: [{ media_type: 'image', count: 7 }],
    ...overrides,
  }
}

beforeEach(async () => {
  setActivePinia(createPinia())
  const { entriesApi } = await import('../../api/entries')
  vi.mocked(entriesApi.stats).mockReset().mockResolvedValue(makeStats())
})

async function mountView() {
  const { default: StatsView } = await import('./StatsView.vue')
  const wrapper = mount(StatsView, { global: { plugins: [createPinia()] } })
  await flushPromises()
  return wrapper
}

describe('StatsView KPI grid', () => {
  it('renders five metric cards in a symmetric wide-screen row', async () => {
    const wrapper = await mountView()

    const grid = wrapper.find('[class*="lg:grid-cols-5"]')
    expect(grid.exists()).toBe(true)
    // Streak / longest / entries / words / media — five cards, no 3+2 orphan.
    expect(grid.element.children).toHaveLength(5)
    const text = grid.text()
    expect(text).toContain('Current streak')
    expect(text).toContain('Longest streak')
    expect(text).toContain('Entries')
    expect(text).toContain('Words written')
    expect(text).toContain('Media attached')
    wrapper.unmount()
  })
})

describe('StatsView empty chart', () => {
  it('replaces the entries-per-week chart with an empty-state message', async () => {
    const { entriesApi } = await import('../../api/entries')
    vi.mocked(entriesApi.stats).mockResolvedValue(
      makeStats({
        total_entries: 0,
        total_words: 0,
        current_streak: 0,
        longest_streak: 0,
        weekly: Array.from({ length: 12 }, () => ({
          week_start: '2026-01-05',
          count: 0,
        })),
        moods: [],
        media: [],
      }),
    )

    const wrapper = await mountView()
    const text = wrapper.text()

    // The chart card explains itself instead of drawing bare gridlines.
    expect(text).toContain('Entries per week')
    expect(text).toContain(
      'No entries yet — the weekly chart fills in as you write.',
    )
    expect(wrapper.find('svg[role="img"]').exists()).toBe(false)

    // The KPI grid still renders all five zeroed cards, symmetrically.
    const grid = wrapper.find('[class*="lg:grid-cols-5"]')
    expect(grid.exists()).toBe(true)
    expect(grid.element.children).toHaveLength(5)
    wrapper.unmount()
  })

  it('renders the weekly chart once there are entries', async () => {
    const wrapper = await mountView()
    expect(wrapper.find('svg[role="img"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain(
      'No entries yet — the weekly chart fills in as you write.',
    )
    wrapper.unmount()
  })
})
