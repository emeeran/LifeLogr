<script setup lang="ts">
/**
 * DatePopover — a small month grid for picking one date (Monday-first, like
 * the journal calendar). Used by the desktop entry editor's date chip; an
 * in-app grid instead of `<input type="date">` because the Linux desktop
 * webview's native picker support is unreliable.
 */
import { computed, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { toDateKey, todayIsoKey } from '../../composables/useFormat'
import { useHotkey } from '../../composables/useHotkey'

const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [iso: string]; close: [] }>()

useHotkey('escape', () => emit('close'), { scope: 'modal', allowInInput: true })

const initial = /^\d{4}-\d{2}-\d{2}$/.test(props.modelValue)
  ? props.modelValue
  : todayIsoKey()
const year = ref(Number(initial.slice(0, 4)))
const month = ref(Number(initial.slice(5, 7))) // 1-based
// "Today" is read at render/click time (not captured at setup), so a picker
// left open past midnight still highlights and picks the real today.

// The date can also change from the typed field beside the picker: keep the
// visible month on the selection (manual paging stays free until then).
watch(
  () => props.modelValue,
  (iso) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return
    year.value = Number(iso.slice(0, 4))
    month.value = Number(iso.slice(5, 7))
  },
)

const label = computed(() =>
  new Date(year.value, month.value - 1, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  }),
)

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

/** Leading blanks (Monday-first) then the month's days. */
const cells = computed(() => {
  const first = new Date(year.value, month.value - 1, 1).getDay() // 0=Sun
  const lead = first === 0 ? 6 : first - 1
  const days = new Date(year.value, month.value, 0).getDate()
  const out: (string | null)[] = Array(lead).fill(null)
  for (let d = 1; d <= days; d++) out.push(toDateKey(year.value, month.value, d))
  return out
})

function shift(delta: number) {
  const m = month.value - 1 + delta
  year.value += Math.floor(m / 12)
  month.value = ((m % 12) + 12) % 12 + 1
}

function pick(iso: string) {
  emit('update:modelValue', iso)
  emit('close')
}
</script>

<template>
  <div
    class="date-pop glass-panel rounded-lg p-2 w-56 shadow-xl"
    role="dialog"
    aria-label="Pick a date"
    @click.stop
  >
    <div class="flex items-center justify-between mb-1">
      <button
        class="p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer"
        aria-label="Previous month"
        @click="shift(-1)"
      >
        <ChevronLeft :size="14" />
      </button>
      <span class="text-xs font-semibold text-text-primary">{{ label }}</span>
      <button
        class="p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer"
        aria-label="Next month"
        @click="shift(1)"
      >
        <ChevronRight :size="14" />
      </button>
    </div>
    <div class="grid grid-cols-7 gap-0.5 text-center">
      <span
        v-for="w in WEEKDAYS"
        :key="w"
        class="text-[10px] text-text-muted py-0.5"
        >{{ w }}</span
      >
      <template v-for="(iso, i) in cells" :key="i">
        <span v-if="!iso" />
        <button
          v-else
          class="text-[11px] rounded py-1 cursor-pointer tabular-nums transition-colors"
          :class="
            iso === modelValue
              ? 'bg-accent text-white'
              : iso === todayIsoKey()
                ? 'text-accent font-semibold hover:bg-surface-hover'
                : 'text-text-primary hover:bg-surface-hover'
          "
          :aria-label="iso"
          :aria-pressed="iso === modelValue"
          @click="pick(iso)"
        >
          {{ Number(iso.slice(8)) }}
        </button>
      </template>
    </div>
    <button
      class="mt-1 w-full text-[11px] py-1 rounded text-accent hover:bg-accent/10 cursor-pointer"
      @click="pick(todayIsoKey())"
    >
      Today
    </button>
  </div>
</template>
