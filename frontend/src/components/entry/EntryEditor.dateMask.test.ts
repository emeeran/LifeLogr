import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mount,
  flushPromises,
  type DOMWrapper,
  type VueWrapper,
} from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { maskDDMMYYYY } from '../../composables/useFormat'

/**
 * Date-mask caret preservation (T34): editing a middle digit of the masked
 * dd-mm-yyyy field must leave the caret at the edited position, not jump to
 * the end. The pure mapping is exported from EntryEditor.vue's plain
 * <script> block; the DOM tests drive the real mounted input.
 */

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test-utils/apiMocks')
  return { entriesApi: makeEntriesApiMock() }
})

vi.mock('../../api/tts', async () => {
  const { makeTtsApiMock } = await import('../../test-utils/apiMocks')
  return { ttsApi: makeTtsApiMock() }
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

// happy-dom lacks a few browser APIs the editor's composables touch.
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

async function mountEditor() {
  const mod = await import('./EntryEditor.vue')
  const wrapper = mount(mod.default, {
    global: {
      plugins: [createPinia()],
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
  return { wrapper, maskedDateCaret: mod.maskedDateCaret }
}

/** The masked dd-mm-yyyy date field in the editor header. */
function dateInput(wrapper: VueWrapper): DOMWrapper<HTMLInputElement> {
  return wrapper.find('input[inputmode="numeric"]') as DOMWrapper<HTMLInputElement>
}

/** Simulate a keystroke: raw value + caret, fire the input event, settle. */
async function typeInto(
  input: DOMWrapper<HTMLInputElement>,
  raw: string,
  caret: number,
) {
  const el = input.element
  el.value = raw
  el.selectionStart = el.selectionEnd = caret
  await input.trigger('input')
  await nextTick()
  await flushPromises()
  return el
}

describe('maskedDateCaret (pure mapping)', () => {
  it('places the caret right after the same digit count', async () => {
    const { maskedDateCaret } = await import('./EntryEditor.vue')
    // 3 digits before the caret → offset 4 in '25-18-2026' (after the typed 1).
    expect(maskedDateCaret('25-18-2026', 3)).toBe(4)
    // 5 digits → offset 7 in '30-11-9202' (after the typed 9).
    expect(maskedDateCaret('30-11-9202', 5)).toBe(7)
  })

  it('clamps at both ends', async () => {
    const { maskedDateCaret } = await import('./EntryEditor.vue')
    expect(maskedDateCaret('25-08-2026', 0)).toBe(0)
    // More digits before the caret than the mask kept (overlong input).
    expect(maskedDateCaret('25-08-2026', 9)).toBe(10)
    expect(maskedDateCaret('', 0)).toBe(0)
    // All digits typed → end of the mask.
    expect(maskedDateCaret('25-08-2026', 8)).toBe(10)
  })
})

describe('EntryEditor date input caret (mounted)', () => {
  it('keeps the caret at the edited month digit', async () => {
    const { wrapper } = await mountEditor()
    try {
      const input = dateInput(wrapper)
      // Was '30-11-2026'; the user replaced the month's first digit with 2.
      const el = await typeInto(input, '30-21-2026', 4)

      expect(el.value).toBe('30-21-2026')
      expect(el.selectionStart).toBe(4)
      expect(el.selectionEnd).toBe(4)
    } finally {
      wrapper.unmount()
    }
  })

  it('does not jump to the end when the mask rewrites the value', async () => {
    const { wrapper } = await mountEditor()
    try {
      const input = dateInput(wrapper)
      // Caret before the year, typed 9: raw '30-11-92026' → mask drops the
      // trailing 6 → '30-11-9202'. The caret must stay after the typed 9 (7),
      // not at the end (10) as the old length-based placement did.
      const el = await typeInto(input, '30-11-92026', 7)

      expect(el.value).toBe('30-11-9202')
      expect(el.selectionStart).toBe(7)
    } finally {
      wrapper.unmount()
    }
  })

  it('still parks at the end when appending the final digit', async () => {
    const { wrapper } = await mountEditor()
    try {
      const input = dateInput(wrapper)
      const el = await typeInto(input, '30-11-2026', 10)

      expect(el.value).toBe('30-11-2026')
      expect(el.selectionStart).toBe(10)
    } finally {
      wrapper.unmount()
    }
  })

  it('masking itself is unchanged (digits + dashes, max 8)', () => {
    expect(maskDDMMYYYY('25082026')).toBe('25-08-2026')
    expect(maskDDMMYYYY('250820269')).toBe('25-08-2026')
    expect(maskDDMMYYYY('2508')).toBe('25-08')
  })
})
