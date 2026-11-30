<script setup lang="ts">
/**
 * TaskEditor — create/edit modal (EPIM task dialog shape, trimmed to
 * LifeLogr's model: no assignees/participants — single-user, plan D6).
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import { useTasksStore } from '../../stores/tasks'
import { useToastStore } from '../../stores/toast'
import { useModalFocus } from '../../composables/useModalFocus'
import { errorMessage } from '../../utils/errorMessage'
import type { TaskPriority, TaskResponse, TaskStatus } from '../../types'
import { X, Trash2 } from 'lucide-vue-next'

const props = defineProps<{
  /** Existing task when editing; null/undefined = create new. */
  task?: TaskResponse | null
  /** Pre-selected stage when creating from a Kanban column. */
  stage?: TaskStatus
}>()

const emit = defineEmits<{ close: [] }>()

const tasks = useTasksStore()
const toast = useToastStore()

const isNew = computed(() => !props.task?.id)

const title = ref(props.task?.title ?? '')
const notes = ref(props.task?.notes ?? '')
const status = ref<TaskStatus>(props.task?.status ?? props.stage ?? 'todo')
const priority = ref<TaskPriority>(props.task?.priority ?? 'normal')
const startDate = ref(props.task?.start_date?.slice(0, 10) ?? '')
const dueDate = ref(props.task?.due_date?.slice(0, 10) ?? '')
const progress = ref<number>(props.task?.progress ?? 0)
const trackProgress = ref(props.task?.progress != null)
const saving = ref(false)

const STATUSES: { v: TaskStatus; label: string }[] = [
  { v: 'todo', label: 'To Do' },
  { v: 'in_progress', label: 'In Progress' },
  { v: 'done', label: 'Completed' },
]
const PRIORITIES: { v: TaskPriority; label: string }[] = [
  { v: 'low', label: 'Low' },
  { v: 'normal', label: 'Normal' },
  { v: 'high', label: 'High' },
  { v: 'highest', label: 'Highest' },
]

async function save() {
  if (!title.value.trim()) {
    toast.error('Give the task a title')
    return
  }
  const payload = {
    title: title.value.trim(),
    notes: notes.value.trim() || null,
    status: status.value,
    priority: priority.value,
    start_date: startDate.value ? `${startDate.value}T00:00:00` : null,
    due_date: dueDate.value ? `${dueDate.value}T00:00:00` : null,
    progress: trackProgress.value ? progress.value : null,
  }
  saving.value = true
  try {
    if (isNew.value) {
      await tasks.create(payload)
      toast.success('Task created')
    } else {
      await tasks.update(props.task!.id, payload)
      toast.success('Task updated')
    }
    emit('close')
  } catch (e) {
    toast.error('Could not save task: ' + errorMessage(e))
  } finally {
    saving.value = false
  }
}

async function remove() {
  try {
    await tasks.remove(props.task!.id)
    toast.success('Task moved to trash')
    emit('close')
  } catch (e) {
    toast.error('Could not delete task: ' + errorMessage(e))
  }
}

// Modal a11y: role="dialog", focus trap, Esc-to-close + focus restore
// (SearchPalette pattern) — this dialog used to be a bare Teleport overlay.
const modal = useModalFocus(
  () => true,
  () => emit('close'),
)
const titleInput = ref<HTMLInputElement | null>(null)
// The trap's focusFirst() lands on the header's close button (first in DOM
// order); typing starts in the title, so focus it once the trap has settled.
onMounted(() => nextTick(() => titleInput.value?.focus()))
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      @click.self="emit('close')"
    >
      <div
        ref="modal.container"
        role="dialog"
        aria-modal="true"
        :aria-label="isNew ? 'New Task' : 'Edit Task'"
        tabindex="-1"
        class="w-full max-w-md bg-surface border border-border rounded-xl shadow-2xl"
        @keydown="modal.onKeydown"
      >
        <div class="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 class="text-sm font-semibold text-text-primary">
            {{ isNew ? 'New Task' : 'Edit Task' }}
          </h2>
          <button
            class="text-text-muted hover:text-text-primary cursor-pointer"
            @click="emit('close')"
          >
            <X :size="16" />
          </button>
        </div>

        <div class="p-4 space-y-3">
          <div>
            <label class="text-[11px] font-medium text-text-secondary">Title</label>
            <input
              ref="titleInput"
              v-model="title"
              class="w-full mt-1 px-2.5 py-1.5 text-sm bg-surface border border-border rounded-md text-text-primary focus:outline-none focus:ring-1 focus:ring-accent"
              placeholder="Task title"
            />
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="text-[11px] font-medium text-text-secondary">Status</label>
              <select
                v-model="status"
                class="w-full mt-1 px-2 py-1.5 text-xs bg-surface border border-border rounded-md text-text-primary"
              >
                <option v-for="s in STATUSES" :key="s.v" :value="s.v">{{ s.label }}</option>
              </select>
            </div>
            <div>
              <label class="text-[11px] font-medium text-text-secondary">Priority</label>
              <select
                v-model="priority"
                class="w-full mt-1 px-2 py-1.5 text-xs bg-surface border border-border rounded-md text-text-primary"
              >
                <option v-for="p in PRIORITIES" :key="p.v" :value="p.v">{{ p.label }}</option>
              </select>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="text-[11px] font-medium text-text-secondary">Start</label>
              <input
                v-model="startDate"
                type="date"
                class="w-full mt-1 px-2 py-1.5 text-xs bg-surface border border-border rounded-md text-text-primary"
              />
            </div>
            <div>
              <label class="text-[11px] font-medium text-text-secondary">Due</label>
              <input
                v-model="dueDate"
                type="date"
                class="w-full mt-1 px-2 py-1.5 text-xs bg-surface border border-border rounded-md text-text-primary"
              />
            </div>
          </div>

          <label class="flex items-center gap-2 text-xs text-text-secondary cursor-pointer">
            <input v-model="trackProgress" type="checkbox" class="accent-accent" />
            Track progress
            <input
              v-if="trackProgress"
              v-model.number="progress"
              type="range"
              min="0"
              max="100"
              step="5"
              class="flex-1 accent-accent"
            />
            <span v-if="trackProgress" class="w-9 text-right text-[11px] text-accent">
              {{ progress }}%
            </span>
          </label>

          <div>
            <label class="text-[11px] font-medium text-text-secondary">Notes</label>
            <textarea
              v-model="notes"
              class="w-full min-h-[90px] mt-1 px-2.5 py-2 text-sm bg-surface border border-border rounded-md text-text-primary resize-none focus:outline-none focus:ring-1 focus:ring-accent"
              placeholder="Details, links, findings…"
            />
          </div>
        </div>

        <div class="flex items-center justify-between px-4 py-3 border-t border-border">
          <button
            v-if="!isNew"
            class="flex items-center gap-1.5 px-3 py-1.5 text-xs text-red-500 hover:bg-red-500/10 rounded-md cursor-pointer transition-colors"
            @click="remove"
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
    </div>
  </Teleport>
</template>
