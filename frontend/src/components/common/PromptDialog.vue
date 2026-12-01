<script setup lang="ts">
/**
 * PromptDialog — a small in-app replacement for window.prompt (spec §9 ED9:
 * native prompts are banned). The parent calls the exposed `ask()` and awaits
 * the typed value; Cancel, Escape (via `cancel()`) or a backdrop click resolve
 * null. Serves the editor's title and encryption-passphrase prompts.
 */
import { nextTick, ref } from 'vue'

export interface PromptRequest {
  title: string
  message?: string
  placeholder?: string
  password?: boolean
}

const req = ref<PromptRequest | null>(null)
const value = ref('')
const input = ref<HTMLInputElement | null>(null)
let resolver: ((value: string | null) => void) | null = null

function ask(next: PromptRequest): Promise<string | null> {
  value.value = ''
  req.value = next
  void nextTick(() => input.value?.focus())
  return new Promise((resolve) => {
    resolver = resolve
  })
}
function submit() {
  const v = value.value
  req.value = null
  resolver?.(v)
  resolver = null
}
function cancel() {
  req.value = null
  resolver?.(null)
  resolver = null
}
function isOpen(): boolean {
  return req.value !== null
}

defineExpose({ ask, cancel, isOpen })
</script>

<template>
  <div
    v-if="req"
    class="fixed inset-0 z-[220] flex items-center justify-center bg-black/50"
    @click.self="cancel"
  >
    <div class="bg-surface rounded-lg shadow-xl w-80 border border-border p-4">
      <h3 class="text-sm font-semibold text-text-primary mb-2">
        {{ req.title }}
      </h3>
      <p v-if="req.message" class="text-xs text-text-secondary mb-3">
        {{ req.message }}
      </p>
      <input
        ref="input"
        v-model="value"
        :type="req.password ? 'password' : 'text'"
        :placeholder="req.placeholder ?? ''"
        class="w-full bg-surface-hover border border-border rounded px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent mb-3"
        @keydown.enter.prevent="submit"
      />
      <div class="flex justify-end gap-2">
        <button
          class="px-3 py-1.5 rounded text-xs text-text-secondary hover:text-text-primary cursor-pointer"
          @click="cancel"
        >
          Cancel
        </button>
        <button
          class="px-3 py-1.5 rounded bg-accent text-white text-xs cursor-pointer hover:bg-accent-hover transition-colors"
          @click="submit"
        >
          OK
        </button>
      </div>
    </div>
  </div>
</template>
