/**
 * Desktop compose streamlining: new entries start blank (no silent template),
 * a "Start from a template" chip is offered instead, the header's calendar
 * button opens a month picker that sets the date, an explicit new entry puts
 * the caret in the body, and there is no Save button (entries autosave).
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test-utils/apiMocks')
  return { entriesApi: makeEntriesApiMock() }
})
vi.mock('../../api/media', async () => {
  const { makeMediaApiMock } = await import('../../test-utils/apiMocks')
  return { mediaApi: makeMediaApiMock() }
})
vi.mock('../../api/ai', async () => {
  const { makeAiMocks } = await import('../../test-utils/apiMocks')
  return makeAiMocks()
})
vi.mock('../../api/encryption', async () => {
  const { makeEncryptionMocks } = await import('../../test-utils/apiMocks')
  return makeEncryptionMocks()
})
vi.mock('../../api/recordings', async () => {
  const { makeRecordingsApiMock } = await import('../../test-utils/apiMocks')
  return { recordingsApi: makeRecordingsApiMock() }
})
const TEMPLATES = vi.hoisted(() => [
  { id: 7, name: 'Daily reflection', body: '## Today\n', is_builtin: true },
  { id: 9, name: 'Gratitude', body: '- \n', is_builtin: true },
])
vi.mock('../../api/templates', async () => {
  const { makeTemplatesApiMock } = await import('../../test-utils/apiMocks')
  return { templatesApi: makeTemplatesApiMock({ list: vi.fn(async () => TEMPLATES) }) }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test-utils/apiMocks')
  return { tagsApi: makeTagsApiMock() }
})

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia
  }
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
})

async function mountNew(date = '2026-12-15') {
  const { default: EntryEditor } = await import('./EntryEditor.vue')
  const { useUiStore } = await import('../../stores/ui')
  const pinia = createPinia()
  setActivePinia(pinia)
  useUiStore().requestNewEntry(date)
  const wrapper = mount(EntryEditor, {
    global: { plugins: [pinia] },
    attachTo: document.body,
  })
  await flushPromises()
  await nextTick()
  return wrapper
}

describe('EntryEditor desktop compose', () => {
  beforeEach(() => localStorage.clear())

  it('starts blank and offers a template chip', async () => {
    const w = await mountNew()
    const ta = w.find('textarea').element as HTMLTextAreaElement
    expect(ta.value).toBe('')
    expect((w.find('input[aria-label="Entry title"]').element as HTMLInputElement).value).toBe('')
    expect(localStorage.getItem('lifelogr-default-template')).not.toBe('7')
    const chip = w.findAll('button').find((b) => b.text().includes('Start from a template'))
    expect(chip).toBeDefined()
    w.unmount()
  })

  it('clears an old auto-picked default once, keeps a deliberate one', async () => {
    localStorage.setItem('lifelogr-default-template', '7') // first built-in
    let w = await mountNew()
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('')
    await nextTick()
    // vueuse removes the key when the value becomes null.
    expect(localStorage.getItem('lifelogr-default-template')).toBeNull()
    w.unmount()

    localStorage.clear()
    localStorage.setItem('lifelogr-default-template', '9') // user's own pick
    w = await mountNew()
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('- \n')
    w.unmount()
  })

  it('the calendar button opens a picker that sets the date', async () => {
    const w = await mountNew('2026-12-15')
    await w.find('button[aria-label="Pick a date"]').trigger('click')
    await w.find('button[aria-label="2026-12-03"]').trigger('click')
    await nextTick()
    const date = w.find('input[inputmode="numeric"]').element as HTMLInputElement
    expect(date.value).toBe('03-12-2026')
    expect(w.text()).toContain('Thursday')
    expect(w.find('[aria-label="Pick a date"][role="dialog"]').exists()).toBe(false)
    w.unmount()
  })

  it('a typed date on an existing entry autosaves it', async () => {
    vi.useFakeTimers()
    try {
      const { default: EntryEditor } = await import('./EntryEditor.vue')
      const { useUiStore } = await import('../../stores/ui')
      const { entriesApi } = await import('../../api/entries')
      vi.mocked(entriesApi.get).mockResolvedValue({
        id: 42, entry_date: '2026-12-15', title: 't', body: 'b', tags: [],
        mood: null, is_encrypted: false, template_id: null,
      } as never)
      const pinia = createPinia()
      setActivePinia(pinia)
      useUiStore().startEditing(42)
      const w = mount(EntryEditor, { global: { plugins: [pinia] } })
      await flushPromises()
      const input = w.find('input[inputmode="numeric"]')
      ;(input.element as HTMLInputElement).value = '01-12-2026'
      await input.trigger('input')
      await vi.advanceTimersByTimeAsync(5000)
      expect(entriesApi.update).toHaveBeenCalledWith(
        42,
        expect.objectContaining({ entry_date: '2026-12-01' }),
      )
      w.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('Escape closes only the date picker, not the editor', async () => {
    const { useUiStore } = await import('../../stores/ui')
    const w = await mountNew('2026-12-15')
    const ui = useUiStore()
    await w.find('button[aria-label="Pick a date"]').trigger('click')
    expect(w.find('[role="dialog"][aria-label="Pick a date"]').exists()).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(w.find('[role="dialog"][aria-label="Pick a date"]').exists()).toBe(false)
    expect(ui.editingEntryId).toBe(-1)
    w.unmount()
  })

  it('keeps the template cleanup pending when templates failed to load', async () => {
    const { templatesApi } = await import('../../api/templates')
    vi.mocked(templatesApi.list).mockRejectedValueOnce(new Error('offline'))
    localStorage.setItem('lifelogr-default-template', '7')
    const w = await mountNew()
    expect(localStorage.getItem('lifelogr-template-autopick-cleared')).not.toBe('true')
    w.unmount()
  })

  it('focuses the body on an explicit new entry and has no Save button', async () => {
    const w = await mountNew()
    expect(document.activeElement).toBe(w.find('textarea').element)
    expect(w.findAll('button').some((b) => b.text() === 'Save')).toBe(false)
    w.unmount()
  })
})
