<script setup lang="ts">
/**
 * EventEditor — create/edit a calendar event (EPIM New Appointment clone,
 * minus reminders/participants: plan docs/Calendar_Tasks_add_plan.md D7).
 *
 * EPIM spec (docs/epim/calendar-ui.md): fields column + description column,
 * footer [Delete | OK | Cancel]. Recurrence = every-N + unit + optional
 * weekday set (weekly) + optional end date, with a live human summary banner.
 */
import { computed, onMounted, ref } from 'vue'
import { useHotkey } from '../../composables/useHotkey'
import { useEventsStore } from '../../stores/events'
import { useToastStore } from '../../stores/toast'
import { errorMessage } from '../../utils/errorMessage'
import type { EventResponse, RecurrenceUnit } from '../../types'
import { X, Trash2, CalendarDays, Check, Pipette } from 'lucide-vue-next'
import ConfirmDialog from '../common/ConfirmDialog.vue'

const props = defineProps<{
  /** ISO date (YYYY-MM-DD) prefilled for a new event. */
  date?: string | null
  /** Existing event id when editing. */
  eventId?: number | null
}>()

const emit = defineEmits<{ close: [] }>()

const events = useEventsStore()
const toast = useToastStore()

const title = ref('')
const description = ref('')
const startDate = ref('')
const startTime = ref('09:00')
const duration = ref(60) // minutes; 0 = open-ended (no end_at)
const allDay = ref(false)
const color = ref<string | null>(null)
const recurrence = ref<RecurrenceUnit | null>(null)
const interval = ref(1)
const weekdays = ref<number[]>([])
const until = ref('')
const notify = ref(false)
const notifyTime = ref('09:00')
const saving = ref(false)
const confirmDelete = ref(false)
const isNew = ref(true)

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const UNITS: { value: RecurrenceUnit; label: string }[] = [
  { value: 'daily', label: 'day(s)' },
  { value: 'weekly', label: 'week(s)' },
  { value: 'monthly', label: 'month(s)' },
  { value: 'yearly', label: 'year(s)' },
]

const COLORS = ['#3b82f6', '#22c55e', '#14b8a6', '#a855f7', '#f97316', '#eab308', '#ef4444']

// Common durations; odd lengths (e.g. a loaded 50-min event) show as an
// extra exact option rather than snapping.
const DURATIONS: { minutes: number; label: string }[] = [
  { minutes: 15, label: '15 min' },
  { minutes: 30, label: '30 min' },
  { minutes: 45, label: '45 min' },
  { minutes: 60, label: '1 hour' },
  { minutes: 90, label: '1.5 hours' },
  { minutes: 120, label: '2 hours' },
  { minutes: 180, label: '3 hours' },
  { minutes: 1440, label: '1 day' },
  { minutes: 2880, label: '2 days' },
  { minutes: 10080, label: '1 week' },
  { minutes: 0, label: 'Open-ended' },
]

const isKnownDuration = computed(() => DURATIONS.some((p) => p.minutes === duration.value))

const customDurationLabel = computed(() => {
  const m = duration.value
  if (m === 0) return 'Open-ended'
  const h = Math.floor(m / 60)
  const min = m % 60
  return h ? `${h} h ${min ? min + ' min' : ''}`.trim() + ' (custom)' : `${min} min (custom)`
})

const endPreview = computed(() => {
  const start = new Date(`${startDate.value}T${startTime.value}`)
  const end = new Date(start.getTime() + duration.value * 60_000)
  const sameDay = end.toDateString() === start.toDateString()
  const hm = end.toTimeString().slice(0, 5)
  return sameDay
    ? hm
    : `${end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${hm}`
})

function isoToday(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ── Prefill ──
if (props.eventId) {
  isNew.value = false
  void load(props.eventId)
} else {
  startDate.value = props.date || isoToday()
  until.value = ''
}

async function load(id: number) {
  try {
    const ev: EventResponse = await events.get(id)
    title.value = ev.title
    description.value = ev.description ?? ''
    startDate.value = ev.start_at.slice(0, 10)
    startTime.value = ev.start_at.slice(11, 16) || '09:00'
    duration.value = ev.end_at
      ? Math.max(
          0,
          Math.round(
            (new Date(ev.end_at).getTime() - new Date(ev.start_at).getTime()) / 60_000,
          ),
        )
      : 0
    allDay.value = ev.all_day
    color.value = ev.color
    recurrence.value = ev.recurrence
    interval.value = ev.interval
    weekdays.value = (ev.weekdays ?? '').split(',').filter(Boolean).map(Number)
    until.value = ev.until ?? ''
    notify.value = ev.notify_at != null
    notifyTime.value = ev.notify_at ? ev.notify_at.slice(11, 16) : '09:00'
  } catch (e) {
    toast.error('Could not load event: ' + errorMessage(e))
    emit('close')
  }
}

// ── Live recurrence summary (EPIM's blue info banner) ──
const recurrenceSummary = computed(() => {
  if (!recurrence.value) return null
  const n = interval.value || 1
  const unit = recurrence.value
  let s = `Repeats every ${n === 1 ? '' : n} ${unit.replace('ly', n === 1 ? '' : 's')}`
  if (unit === 'weekly' && weekdays.value.length) {
    s += ` on ${weekdays.value.map((d) => WEEKDAY_LABELS[d]).join(', ')}`
  }
  s += until.value ? ` until ${until.value}.` : '. No end date.'
  return s
})

function localDateTime(date: string, time: string): string {
  return `${date || isoToday()}T${time}:00`
}

/** Naive-local ISO string from a Date (never toISOString — that shifts UTC). */
function localFromDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`
}

// ── Save ──
async function save() {
  if (!title.value.trim()) {
    toast.error('Give the event a title')
    return
  }
  const start = new Date(localDateTime(startDate.value, allDay.value ? '00:00' : startTime.value))
  const end =
    !allDay.value && duration.value > 0
      ? new Date(start.getTime() + duration.value * 60_000)
      : null
  const payload = {
    title: title.value.trim(),
    description: description.value.trim() || null,
    start_at: localDateTime(startDate.value, allDay.value ? '00:00' : startTime.value),
    end_at: end ? localFromDate(end) : null,
    all_day: allDay.value,
    color: color.value,
    recurrence: recurrence.value,
    interval: recurrence.value ? interval.value : 1,
    weekdays:
      recurrence.value === 'weekly' && weekdays.value.length
        ? [...weekdays.value].sort().join(',')
        : null,
    until: recurrence.value && until.value ? until.value : null,
    notify_at:
      notify.value && !recurrence.value
        ? localDateTime(startDate.value, notifyTime.value)
        : null,
  }
  saving.value = true
  try {
    if (isNew.value) {
      await events.create(payload)
      toast.success('Event created')
    } else {
      await events.update(props.eventId!, payload)
      toast.success('Event updated')
    }
    emit('close')
  } catch (e) {
    toast.error('Could not save event: ' + errorMessage(e))
  } finally {
    saving.value = false
  }
}

async function remove() {
  try {
    await events.remove(props.eventId!)
    toast.success('Event moved to trash')
    emit('close')
  } catch (e) {
    toast.error('Could not delete event: ' + errorMessage(e))
  }
}

// With a duration model there is no second datetime to strand behind the
// start — end_at is always derived (start + duration), so the 17:15-vs-17:00
// bug class is structurally gone.

// Validation + UX niceties: save on Enter from the title, close on Escape.
const titleInput = ref<HTMLInputElement | null>(null)
onMounted(() => titleInput.value?.focus())
useHotkey(
  'escape',
  () => {
    if (!confirmDelete.value) emit('close') // Esc on the confirm closes only it
  },
  { scope: 'modal', allowInInput: true },
)
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      @click.self="emit('close')"
    >
      <div
        class="w-full max-w-2xl max-h-[92vh] overflow-y-auto bg-surface border border-border rounded-xl shadow-2xl"
      >
        <!-- Header -->
        <div class="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 class="flex items-center gap-2 text-sm font-semibold text-text-primary">
            <CalendarDays :size="15" class="text-accent" />
            {{ isNew ? 'New Event' : 'Edit Event' }}
          </h2>
          <button
            class="text-text-muted hover:text-text-primary cursor-pointer"
            @click="emit('close')"
          >
            <X :size="16" />
          </button>
        </div>

        <!-- Recurrence banner (EPIM blue info line) -->
        <p
          v-if="recurrenceSummary"
          class="px-4 py-2 text-[11px] text-accent bg-accent/10 border-b border-border"
        >
          {{ recurrenceSummary }}
        </p>

        <div class="grid md:grid-cols-2 gap-4 p-4">
          <!-- Left: fields -->
          <div class="space-y-3">
            <div>
              <label class="text-[11px] font-medium text-text-secondary">Title</label>
              <input
                ref="titleInput"
                v-model="title"
                class="w-full mt-1 px-2.5 py-1.5 text-sm bg-sidebar border border-border rounded-md text-white focus:outline-none focus:ring-1 focus:ring-accent"
                placeholder="Event title"
                @keydown.enter="save"
              />
            </div>

            <!-- When: one date + time + duration. No second datetime pair to
                 get backwards (the 17:15-vs-17:00 bug class is gone). -->
            <div>
              <label class="text-[11px] font-medium text-text-secondary">When</label>
              <div class="flex gap-1 mt-1 items-center">
                <input
                  v-model="startDate"
                  type="date"
                  class="flex-1 px-2 py-1.5 text-xs bg-sidebar border border-border rounded-md text-text-primary"
                />
                <input
                  v-if="!allDay"
                  v-model="startTime"
                  type="time"
                  class="w-20 px-1 py-1.5 text-xs bg-sidebar border border-border rounded-md text-text-primary"
                />
                <label class="flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer ml-1 shrink-0">
                  <input v-model="allDay" type="checkbox" class="accent-accent" />
                  All day
                </label>
              </div>
              <div v-if="!allDay" class="flex gap-1 mt-1.5 items-center">
                <label class="text-[11px] font-medium text-text-secondary shrink-0">Duration</label>
                <select
                  v-model.number="duration"
                  class="px-2 py-1 text-xs bg-sidebar border border-border rounded-md text-text-primary"
                >
                  <option v-for="p in DURATIONS" :key="p.minutes" :value="p.minutes">
                    {{ p.label }}
                  </option>
                  <option v-if="!isKnownDuration" :value="duration">{{ customDurationLabel }}</option>
                </select>
                <span v-if="duration > 0" class="text-[10px] text-text-muted">
                  ends {{ endPreview }}
                </span>
              </div>
            </div>

            <!-- Colour -->
            <div>
              <label class="text-[11px] font-medium text-text-secondary">Colour</label>
              <div class="flex gap-1.5 mt-1.5 items-center">
                <button
                  v-for="c in COLORS"
                  :key="c"
                  class="relative w-5 h-5 rounded-full border-2 cursor-pointer transition-transform shrink-0"
                  :class="color === c ? 'scale-110 border-white ring-1 ring-accent' : 'border-transparent'"
                  :style="{ backgroundColor: c }"
                  :title="c"
                  @click="color = color === c ? null : c"
                >
                  <Check
                    v-if="color === c"
                    :size="11"
                    class="absolute inset-0 m-auto text-white drop-shadow"
                  />
                </button>
                <!-- Custom colour: native picker, keeps its own swatch in sync -->
                <label
                  class="relative w-5 h-5 rounded-full border-2 cursor-pointer shrink-0 overflow-hidden flex items-center justify-center"
                  :class="color && !COLORS.includes(color) ? 'border-white ring-1 ring-accent' : 'border-border'"
                  :style="{ backgroundColor: color && !COLORS.includes(color) ? color : 'transparent' }"
                  title="Custom colour"
                >
                  <input
                    type="color"
                    class="absolute inset-0 opacity-0 cursor-pointer"
                    :value="color && !COLORS.includes(color) ? color : '#888888'"
                    @input="color = ($event.target as HTMLInputElement).value"
                  />
                  <Pipette v-if="!(color && !COLORS.includes(color))" :size="11" class="text-text-muted pointer-events-none" />
                  <Check
                    v-else
                    :size="11"
                    class="text-white drop-shadow pointer-events-none"
                  />
                </label>
              </div>
            </div>

            <!-- Recurrence -->
            <div class="pt-1 border-t border-border/50">
              <label class="flex items-center gap-2 text-xs text-text-secondary mt-2 cursor-pointer">
                <input
                  type="checkbox"
                  class="accent-accent"
                  :checked="recurrence !== null"
                  @change="recurrence = ($event.target as HTMLInputElement).checked ? 'daily' : null"
                />
                Repeat
              </label>
              <div v-if="recurrence" class="mt-2 space-y-2">
                <div class="flex gap-2 items-center">
                  <span class="text-[11px] text-text-secondary">Every</span>
                  <input
                    v-model.number="interval"
                    type="number"
                    min="1"
                    max="1000"
                    class="w-14 px-2 py-1 text-xs bg-sidebar border border-border rounded-md text-text-primary"
                  />
                  <select
                    v-model="recurrence"
                    class="px-2 py-1 text-xs bg-sidebar border border-border rounded-md text-text-primary"
                  >
                    <option v-for="u in UNITS" :key="u.value" :value="u.value">{{ u.label }}</option>
                  </select>
                </div>
                <div v-if="recurrence === 'weekly'" class="flex gap-1">
                  <button
                    v-for="(label, i) in WEEKDAY_LABELS"
                    :key="i"
                    class="px-1.5 py-0.5 text-[10px] rounded border cursor-pointer transition-colors"
                    :class="
                      weekdays.includes(i)
                        ? 'bg-accent text-white border-accent'
                        : 'text-text-secondary border-border hover:text-text-primary'
                    "
                    @click="
                      weekdays.includes(i)
                        ? (weekdays = weekdays.filter((d) => d !== i))
                        : weekdays.push(i)
                    "
                  >
                    {{ label }}
                  </button>
                </div>
                <div class="flex gap-2 items-center">
                  <span class="text-[11px] text-text-secondary">Ends</span>
                  <input
                    v-model="until"
                    type="date"
                    class="px-2 py-1 text-xs bg-sidebar border border-border rounded-md text-text-primary"
                  />
                  <button
                    v-if="until"
                    class="text-[10px] text-text-muted hover:text-text-primary cursor-pointer"
                    @click="until = ''"
                  >
                    never
                  </button>
                </div>
              </div>
            </div>

            <!-- Notification (one-shot events only, plan D7) -->
            <label
              v-if="!recurrence"
              class="flex items-center gap-2 text-xs text-text-secondary cursor-pointer"
            >
              <input v-model="notify" type="checkbox" class="accent-accent" />
              Notify me
              <input
                v-if="notify"
                v-model="notifyTime"
                type="time"
                class="w-20 px-1 py-0.5 text-xs bg-sidebar border border-border rounded-md text-text-primary"
              />
            </label>
          </div>

          <!-- Right: description -->
          <div class="flex flex-col">
            <label class="text-[11px] font-medium text-text-secondary">Description</label>
            <textarea
              v-model="description"
              class="flex-1 min-h-[180px] mt-1 px-2.5 py-2 text-sm bg-sidebar border border-border rounded-md text-white placeholder:text-text-muted resize-none focus:outline-none focus:ring-1 focus:ring-accent"
              placeholder="Notes for this event…"
            />
          </div>
        </div>

        <!-- Footer: EPIM [Delete | Save&New | OK | Cancel] minus Save&New -->
        <div class="flex items-center justify-between px-4 py-3 border-t border-border">
          <button
            v-if="!isNew"
            class="flex items-center gap-1.5 px-3 py-1.5 text-xs text-red-500 hover:bg-red-500/10 rounded-md cursor-pointer transition-colors"
            @click="confirmDelete = true"
          >
            <Trash2 :size="13" />
            Delete
          </button>
          <span v-else />
          <div class="flex gap-2">
            <button
              class="px-4 py-1.5 text-xs text-text-secondary hover:text-text-primary rounded-md cursor-pointer"
              @click="emit('close')"
            >
              Cancel
            </button>
            <button
              class="px-5 py-1.5 text-xs text-white bg-accent hover:bg-accent/90 rounded-md cursor-pointer transition-colors disabled:opacity-50"
              :disabled="saving"
              @click="save"
            >
              {{ isNew ? 'Create' : 'OK' }}
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        v-if="confirmDelete"
        title="Delete event?"
        message="The event moves to the trash and is purged after the retention window."
        confirm-label="Delete"
        @confirm="confirmDelete = false; remove()"
        @cancel="confirmDelete = false"
      />
    </div>
  </Teleport>
</template>
