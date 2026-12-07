<script setup lang="ts">
/** PromptDialog — a single-field text prompt (rename / new name). The modal
 *  counterpart of ConfirmDialog; never use window.prompt (spec §9 ED9). */
import { onMounted, ref } from 'vue'
import { useHotkey } from '../../composables/useHotkey'

const props = withDefaults(
  defineProps<{
    title: string
    initial?: string
    placeholder?: string
    confirmLabel?: string
  }>(),
  { initial: '', placeholder: '', confirmLabel: 'Save' },
)
const emit = defineEmits<{ confirm: [value: string]; cancel: [] }>()

const value = ref(props.initial)
const input = ref<HTMLInputElement | null>(null)

useHotkey('escape', () => emit('cancel'), { scope: 'modal', allowInInput: true })

onMounted(() => {
  input.value?.focus()
  input.value?.select()
})

function submit() {
  const v = value.value.trim()
  if (v) emit('confirm', v)
}
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-[230] flex items-center justify-center bg-black/50 px-4"
      @click.self="emit('cancel')"
    >
      <form
        class="w-full max-w-xs rounded-lg border border-border bg-surface p-4 shadow-xl"
        @submit.prevent="submit"
      >
        <h3 class="mb-3 text-sm font-semibold text-text-primary">{{ title }}</h3>
        <input
          ref="input"
          v-model="value"
          :placeholder="placeholder"
          :aria-label="title"
          maxlength="100"
          class="w-full rounded border border-border bg-surface-hover px-2.5 py-2 text-sm text-text-primary outline-none focus:border-accent"
        />
        <div class="mt-4 flex justify-end gap-2">
          <button
            type="button"
            class="rounded px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
            @click="emit('cancel')"
          >
            Cancel
          </button>
          <button
            type="submit"
            class="rounded bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            :disabled="!value.trim()"
          >
            {{ confirmLabel }}
          </button>
        </div>
      </form>
    </div>
  </Teleport>
</template>
