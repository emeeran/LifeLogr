/**
 * The journal editor's phone layout: the sheet bar owns close/date/⋯/Done,
 * so the desktop header, the "Formatting" row and the toolbar's Save are
 * gone; the title is a full-width field; ⋯ holds the less-used actions and
 * the sheet's date chip writes through `pickDate`.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../../utils/runtime', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../utils/runtime')>()
  return { ...real, runtime: 'mobile', isMobile: true, isDesktop: false }
})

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
vi.mock('../../api/templates', async () => {
  const { makeTemplatesApiMock } = await import('../../test-utils/apiMocks')
  return { templatesApi: makeTemplatesApiMock() }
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

async function mountNew() {
  const { default: EntryEditor } = await import('./EntryEditor.vue')
  const { useUiStore } = await import('../../stores/ui')
  const pinia = createPinia()
  setActivePinia(pinia)
  useUiStore().requestNewEntry('2026-12-15')
  const wrapper = mount(EntryEditor, {
    attachTo: document.body,
    global: {
      plugins: [pinia],
      stubs: {
        EncryptionBadge: true,
        EditorToolbar: true,
        EditorStatusBar: true,
        EditorContextMenu: true,
        TagAutocomplete: true,
        MediaViewer: true,
        MediaGrid: true,
        TemplatePicker: true,
        EmojiPicker: true,
        FloatingRecorder: true,
        EntryRecordings: true,
        FloatingPlayback: true,
        Teleport: true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

type Exposed = {
  entryDate: string
  pickDate: (iso: string) => void
  openActions: () => void
}

describe('EntryEditor on the phone', () => {
  it('drops the desktop chrome and shows a full-width title', async () => {
    const wrapper = await mountNew()
    expect(wrapper.find('input.m-title').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Entry date (dd-mm-yyyy)"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Close editor"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Formatting')
    expect(wrapper.findAll('button').some((b) => b.text() === 'Save')).toBe(false)
    // The short action row stays: attach, camera, voice.
    for (const label of ['Attach files', 'Take photo', 'Record voice memo'])
      expect(wrapper.find(`[aria-label="${label}"]`).exists()).toBe(true)
    wrapper.unmount()
  })

  it('shows the formatting strip while the body has focus', async () => {
    const wrapper = await mountNew()
    expect(wrapper.find('[aria-label="Formatting"]').exists()).toBe(false)
    await wrapper.find('textarea').trigger('focus')
    expect(wrapper.find('[aria-label="Formatting"]').exists()).toBe(true)
    await wrapper.find('textarea').trigger('blur')
    expect(wrapper.find('[aria-label="Formatting"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('takes a date from the sheet bar and opens the ⋯ menu', async () => {
    const wrapper = await mountNew()
    const vm = wrapper.vm as unknown as Exposed
    expect(vm.entryDate).toBe('2026-12-15')
    vm.pickDate('2026-12-01')
    expect(vm.entryDate).toBe('2026-12-01')
    vm.pickDate('not-a-date')
    expect(vm.entryDate).toBe('2026-12-01')

    vm.openActions()
    await flushPromises()
    expect(document.body.textContent).toContain('Use a template')
    // A new entry has nothing to delete yet.
    expect(document.body.textContent).not.toContain('Delete entry')
    wrapper.unmount()
  })
})
