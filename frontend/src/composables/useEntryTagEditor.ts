/**
 * State for the journal editor's explicit-tag chip row (EntryTagChips.vue).
 *
 * Journal entries carry explicit tags, sent as `tag_ids` on save — a #token in
 * the body is plain text. Lives in the editor (not the chip component) because
 * AI tag suggestions attach through the same `addTag`.
 */
import { computed, ref, type Ref } from 'vue'
import { useTagsStore } from '../stores/tags'
import { useToastStore } from '../stores/toast'

export function useEntryTagEditor(tagIds: Ref<number[]>, onChange: () => void) {
  const tagsStore = useTagsStore()
  const toast = useToastStore()
  if (!tagsStore.tags.length) void tagsStore.fetchTree()

  const chips = computed(() =>
    tagIds.value.flatMap((id) => {
      const t = tagsStore.tags.find((x) => x.id === id)
      return t ? [t] : []
    }),
  )
  const query = ref('')
  const menuActive = ref(false)
  const menuIndex = ref(0)
  // Existing tags matching the query, minus already-chosen ones.
  const menuRows = computed(() => {
    const q = query.value.trim().toLowerCase()
    return tagsStore.tags
      .filter((t) => !tagIds.value.includes(t.id))
      .filter((t) => !q || t.name.toLowerCase().includes(q))
      .slice(0, 6)
  })

  async function addTag(name: string) {
    const clean = name.trim().replace(/^#/, '')
    if (!clean) return
    const existing = tagsStore.tags.find((t) => t.name.toLowerCase() === clean.toLowerCase())
    let id = existing?.id
    if (id == null) {
      try {
        const created = await tagsStore.createTag({ name: clean })
        if (created) id = created.id
      } catch {
        toast.error(`Couldn't create tag "${clean}"`)
        return
      }
    }
    if (id == null || tagIds.value.includes(id)) return
    tagIds.value = [...tagIds.value, id]
    onChange()
    query.value = ''
    menuActive.value = false
    menuIndex.value = 0
  }

  function removeTag(id: number) {
    tagIds.value = tagIds.value.filter((t) => t !== id)
    onChange()
  }

  function onQueryKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && menuRows.value.length) {
      e.preventDefault()
      void addTag(menuRows.value[menuIndex.value]?.name ?? query.value)
    } else if (e.key === 'Escape') {
      menuActive.value = false
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      menuIndex.value = Math.min(menuIndex.value + 1, menuRows.value.length - 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      menuIndex.value = Math.max(menuIndex.value - 1, 0)
    }
  }

  return { chips, query, menuActive, menuIndex, menuRows, addTag, removeTag, onQueryKeydown }
}

export type EntryTagEditor = ReturnType<typeof useEntryTagEditor>
