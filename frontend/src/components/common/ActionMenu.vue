<script setup lang="ts">
/**
 * ActionMenu — one menu, two presentations.
 *
 * Desktop: a compact floating menu at the pointer (right-click / "⋯").
 * Mobile:  a bottom action sheet with 48px rows (long-press / "⋯").
 *
 * Items are data, so a caller builds the list once and both platforms get
 * the same actions. An item with `swatches` renders a colour row instead of a
 * button (the notes colour labels).
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import type { Component } from 'vue'
import { Check } from 'lucide-vue-next'
import { useHotkey } from '../../composables/useHotkey'
import { isMobile } from '../../utils/runtime'

export interface ActionMenuItem {
  id: string
  label: string
  icon?: Component
  danger?: boolean
  disabled?: boolean
  /** Shows a check mark (toggle state / current choice). */
  checked?: boolean
  /** Indent level (e.g. a notebook tree in a "Move to" menu). */
  depth?: number
  /** Render a colour-swatch row; picking emits `select` with `<id>:<value>`. */
  swatches?: { value: string; label: string }[]
  /** The current swatch value (checked), '' for none. */
  swatchValue?: string | null
  /** Non-interactive section label. */
  heading?: boolean
}

const props = withDefaults(
  defineProps<{
    items: ActionMenuItem[]
    /** Anchor point (desktop); ignored by the mobile sheet. */
    x?: number
    y?: number
    title?: string
    /** Force a presentation (tests); defaults to the runtime's. */
    sheet?: boolean
  }>(),
  { x: 0, y: 0, title: '', sheet: undefined },
)
const emit = defineEmits<{ select: [id: string]; close: [] }>()

const asSheet = computed(() => props.sheet ?? isMobile)
const menuEl = ref<HTMLElement | null>(null)
const pos = ref({ left: props.x, top: props.y })

useHotkey('escape', () => emit('close'), { scope: 'modal', allowInInput: true })

onMounted(async () => {
  await nextTick()
  const el = menuEl.value
  if (!el) return
  if (!asSheet.value) {
    // Keep the floating menu on-screen.
    const r = el.getBoundingClientRect()
    pos.value = {
      left: Math.max(8, Math.min(props.x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(props.y, window.innerHeight - r.height - 8)),
    }
  }
  el.querySelector<HTMLElement>('button:not([disabled])')?.focus()
})

function pick(item: ActionMenuItem) {
  if (item.disabled || item.heading) return
  emit('select', item.id)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const buttons = Array.from(
    menuEl.value?.querySelectorAll<HTMLElement>('button.am-item:not([disabled])') ?? [],
  )
  if (!buttons.length) return
  e.preventDefault()
  const i = buttons.indexOf(document.activeElement as HTMLElement)
  const next = e.key === 'ArrowDown' ? i + 1 : i - 1
  buttons[(next + buttons.length) % buttons.length].focus()
}
</script>

<template>
  <Teleport to="body">
    <div
      class="am-backdrop"
      :class="{ dim: asSheet }"
      @pointerdown.self="emit('close')"
      @contextmenu.prevent="emit('close')"
    >
      <div
        ref="menuEl"
        role="menu"
        :aria-label="title || 'Actions'"
        :class="asSheet ? 'am-sheet' : 'am-float'"
        :style="asSheet ? undefined : { left: pos.left + 'px', top: pos.top + 'px' }"
        @keydown="onKeydown"
      >
        <div v-if="asSheet" class="am-grip" aria-hidden="true" />
        <div v-if="title" class="am-title">{{ title }}</div>
        <template v-for="item in items" :key="item.id">
          <div v-if="item.heading" class="am-heading">{{ item.label }}</div>
          <div v-else-if="item.swatches" class="am-swatches" role="group" :aria-label="item.label">
            <button
              v-for="s in item.swatches"
              :key="s.value"
              type="button"
              role="menuitemradio"
              class="am-swatch"
              :aria-checked="(item.swatchValue ?? '').toLowerCase() === s.value.toLowerCase()"
              :aria-label="s.label"
              :title="s.label"
              :style="s.value ? { background: s.value } : undefined"
              :class="{ none: !s.value }"
              @click="emit('select', `${item.id}:${s.value}`)"
            >
              <Check
                v-if="(item.swatchValue ?? '').toLowerCase() === s.value.toLowerCase()"
                :size="12"
                :class="s.value ? 'text-white' : 'text-text-primary'"
              />
              <span v-else-if="!s.value" class="text-[10px]">∅</span>
            </button>
          </div>
          <button
            v-else
            type="button"
            role="menuitem"
            class="am-item"
            :class="{ danger: item.danger }"
            :disabled="item.disabled"
            :style="item.depth ? { paddingLeft: `${12 + item.depth * 14}px` } : undefined"
            @click="pick(item)"
          >
            <component :is="item.icon" v-if="item.icon" :size="asSheet ? 18 : 13" class="shrink-0" />
            <span class="flex-1 truncate text-left">{{ item.label }}</span>
            <Check v-if="item.checked" :size="asSheet ? 16 : 12" class="shrink-0 text-accent" />
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.am-backdrop {
  position: fixed;
  inset: 0;
  z-index: 220;
}
.am-backdrop.dim {
  background: rgb(0 0 0 / 0.4);
  display: flex;
  align-items: flex-end;
}
.am-float {
  position: fixed;
  /* Wide enough for the 9-swatch colour row on one line. */
  min-width: 236px;
  max-width: 280px;
  max-height: 70vh;
  overflow-y: auto;
  padding: 4px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 10px 30px rgb(0 0 0 / 0.3);
}
.am-sheet {
  width: 100%;
  max-height: 80vh;
  overflow-y: auto;
  padding: 6px 8px calc(10px + env(safe-area-inset-bottom));
  background: var(--color-surface);
  border-radius: 16px 16px 0 0;
  animation: am-up 0.18s ease-out;
}
@keyframes am-up {
  from {
    transform: translateY(30%);
    opacity: 0.4;
  }
}
.am-grip {
  width: 36px;
  height: 4px;
  margin: 4px auto 8px;
  border-radius: 2px;
  background: var(--color-border);
}
.am-title {
  padding: 4px 12px 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.am-float .am-title {
  font-size: 11px;
  padding: 4px 8px 6px;
}
.am-heading {
  padding: 8px 12px 4px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-text-muted);
}
.am-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  border-radius: 6px;
  color: var(--color-text-primary);
  cursor: pointer;
}
.am-float .am-item {
  padding: 6px 8px;
  font-size: 12px;
}
.am-sheet .am-item {
  min-height: 48px;
  padding: 0 12px;
  font-size: 15px;
}
.am-item:hover,
.am-item:focus-visible {
  background: var(--color-surface-hover);
  outline: none;
}
.am-item:disabled {
  opacity: 0.45;
  cursor: default;
}
.am-item.danger {
  color: var(--color-danger, #ef4444);
}
.am-swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 6px 8px;
}
.am-swatch {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 9999px;
  border: 1px solid rgb(0 0 0 / 0.15);
  cursor: pointer;
}
.am-sheet .am-swatch {
  width: 34px;
  height: 34px;
}
.am-swatch.none {
  background: var(--color-surface-hover);
  color: var(--color-text-muted);
}
</style>
