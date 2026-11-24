<script setup lang="ts">
/**
 * TasksView — EPIM Tasks clone (docs/epim/tasks-ui.md): tree/table with
 * checkbox completion, priority glyphs, due dates, Smart-List counts, a
 * Tree/Kanban view switch, indent/outdent operators, and a bottom detail
 * pane. Reminder UI stays out (plan D2: tasks replace the reminders tab).
 */
import { computed, onMounted, ref } from 'vue'
import { useTasksStore } from '../../stores/tasks'
import { useTaskTree } from '../../composables/useTaskTree'
import { useToastStore } from '../../stores/toast'
import { errorMessage } from '../../utils/errorMessage'
import type { TaskResponse, TaskStatus } from '../../types'
import TaskEditor from './TaskEditor.vue'
import {
  Plus,
  Pencil,
  Trash2,
  ArrowRight,
  ArrowLeft,
  ListTree,
  Columns3,
  ChevronDown,
  ChevronRight,
  AlertCircle,
  ArrowDown,
  Minus,
  CalendarClock,
  Check,
} from 'lucide-vue-next'
import ConfirmDialog from '../common/ConfirmDialog.vue'

const tasks = useTasksStore()
const toast = useToastStore()
const { rows, expanded, toggleExpand, childCount, indent, outdent } =
  useTaskTree(() => tasks.tasks)

// ── View state ──
const viewMode = ref<'tree' | 'kanban'>('tree')
const statusFilter = ref<TaskStatus | 'all'>('all')
const selectedId = ref<number | null>(null)
const editor = ref<{
  task?: TaskResponse
  parent?: TaskResponse
  stage?: TaskStatus
} | null>(null)
const confirmDelete = ref(false)

onMounted(() => tasks.fetchAll())

const filteredRows = computed(() =>
  statusFilter.value === 'all'
    ? rows.value
    : rows.value.filter(
        ({ node }) =>
          node.task.status === statusFilter.value ||
          node.children.some((c) => c.task.status === statusFilter.value),
      ),
)

const selectedTask = computed(
  () => tasks.tasks.find((t) => t.id === selectedId.value) ?? null,
)

const kanbanStages: { status: TaskStatus; label: string }[] = [
  { status: 'todo', label: 'To Do' },
  { status: 'in_progress', label: 'In Progress' },
  { status: 'done', label: 'Completed' },
]

function stageTasks(status: TaskStatus) {
  return tasks.tasks
    .filter((t) => t.status === status && t.parent_id == null && !t.is_deleted)
    .sort((a, b) => a.position - b.position)
}

function stageCount(status: TaskStatus): number {
  return tasks.tasks.filter((t) => t.status === status && !t.is_deleted).length
}

// ── Actions ──
async function quickAdd() {
  const title = quickTitle.value.trim()
  if (!title) return
  try {
    await tasks.create({ title })
    quickTitle.value = ''
  } catch (e) {
    toast.error('Could not create task: ' + errorMessage(e))
  }
}
const quickTitle = ref('')

function toggleStatus(task: TaskResponse) {
  void tasks.toggleDone(task).catch((e) =>
    toast.error('Could not update task: ' + errorMessage(e)),
  )
}

function move(task: TaskResponse, dir: 'indent' | 'outdent') {
  const row = rows.value.find((r) => r.node.task.id === task.id)
  if (!row) return
  const batch = dir === 'indent' ? indent(row) : outdent(row)
  if (!batch) return
  void tasks.reorder(batch).catch((e) =>
    toast.error('Could not move task: ' + errorMessage(e)),
  )
}

async function removeTask() {
  if (!selectedTask.value) return
  try {
    await tasks.remove(selectedTask.value.id)
    toast.success('Task moved to trash')
    selectedId.value = null
  } catch (e) {
    toast.error('Could not delete task: ' + errorMessage(e))
  }
}

// ── Kanban drag & drop ──
const dragTaskId = ref<number | null>(null)
const dropStage = ref<TaskStatus | null>(null)

function onDragStart(e: DragEvent, id: number) {
  dragTaskId.value = id
  e.dataTransfer?.setData('text/plain', String(id))
}

function onDrop(stage: TaskStatus) {
  const id = dragTaskId.value
  dragTaskId.value = null
  dropStage.value = null
  if (id == null) return
  const t = tasks.tasks.find((x) => x.id === id)
  if (!t || t.status === stage) return
  void tasks.update(id, { status: stage }).catch((e) =>
    toast.error('Could not move card: ' + errorMessage(e)),
  )
}

// ── Presentation helpers ──
function priorityGlyph(p: string): { icon: typeof AlertCircle; class: string } | null {
  if (p === 'highest') return { icon: AlertCircle, class: 'text-red-500' }
  if (p === 'high') return { icon: AlertCircle, class: 'text-orange-400' }
  if (p === 'low') return { icon: ArrowDown, class: 'text-green-500' }
  return null
}

function dueClass(task: TaskResponse): string {
  if (!task.due_date || task.status === 'done') return 'text-text-muted'
  const due = new Date(task.due_date)
  const now = new Date()
  if (due < now) return 'text-red-500 font-medium'
  if (due.getTime() - now.getTime() < 86400000) return 'text-orange-400'
  return 'text-text-secondary'
}

function fmtDate(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
</script>

<template>
  <div class="flex flex-col h-full">
    <!-- Toolbar (EPIM row: New / Edit / Delete / operators / view switch) -->
    <div class="flex items-center gap-1.5 px-3 py-2 border-b border-border">
      <button
        class="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-accent hover:bg-accent/90 rounded-md cursor-pointer transition-colors"
        @click="editor = {}"
      >
        <Plus :size="13" />
        New Task
      </button>
      <button
        class="flex items-center gap-1 px-2 py-1 text-xs text-text-secondary hover:text-text-primary hover:bg-surface-hover rounded-md cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-default"
        :disabled="!selectedTask"
        @click="editor = { task: selectedTask! }"
      >
        <Pencil :size="13" />
        Edit
      </button>
      <button
        class="flex items-center gap-1 px-2 py-1 text-xs text-text-secondary hover:text-red-500 hover:bg-red-500/10 rounded-md cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-default"
        :disabled="!selectedTask"
        @click="confirmDelete = true"
      >
        <Trash2 :size="13" />
        Delete
      </button>
      <span class="w-px h-5 bg-border mx-0.5" />
      <button
        class="flex items-center gap-1 px-2 py-1 text-xs text-text-secondary hover:text-text-primary hover:bg-surface-hover rounded-md cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-default"
        title="Indent (nest under task above)"
        :disabled="!selectedTask"
        @click="move(selectedTask!, 'indent')"
      >
        <ArrowRight :size="13" />
      </button>
      <button
        class="flex items-center gap-1 px-2 py-1 text-xs text-text-secondary hover:text-text-primary hover:bg-surface-hover rounded-md cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-default"
        title="Outdent (promote to sibling)"
        :disabled="!selectedTask"
        @click="move(selectedTask!, 'outdent')"
      >
        <ArrowLeft :size="13" />
      </button>
      <span class="w-px h-5 bg-border mx-0.5" />
      <!-- View switch: Tree / Kanban -->
      <div class="flex rounded-md border border-border overflow-hidden">
        <button
          v-for="m in [
            { v: 'tree', icon: ListTree, label: 'Tree' },
            { v: 'kanban', icon: Columns3, label: 'Kanban' },
          ]"
          :key="m.v"
          class="flex items-center gap-1 px-2 py-1 text-[11px] cursor-pointer transition-colors"
          :class="
            viewMode === m.v
              ? 'bg-accent text-white'
              : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
          "
          @click="viewMode = m.v as 'tree' | 'kanban'"
        >
          <component :is="m.icon" :size="12" />
          {{ m.label }}
        </button>
      </div>
      <!-- Status filter -->
      <select
        v-model="statusFilter"
        class="px-2 py-1 text-[11px] bg-sidebar border border-border rounded-md text-text-secondary"
      >
        <option value="all">All statuses</option>
        <option value="todo">To Do</option>
        <option value="in_progress">In Progress</option>
        <option value="done">Completed</option>
      </select>
      <span class="ml-auto text-[11px] text-text-muted">{{ tasks.allCount }} tasks</span>
    </div>

    <!-- Tree view -->
    <div v-if="viewMode === 'tree'" class="flex-1 overflow-auto p-3">
      <!-- Quick add row (EPIM's inline "Add a task") -->
      <input
        v-model="quickTitle"
        class="w-full mb-2 px-2.5 py-1.5 text-xs bg-sidebar border border-border rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
        placeholder="Add a task and press Enter…"
        @keydown.enter="quickAdd"
      />

      <!-- Header row -->
      <div class="flex items-center gap-2 px-2 py-1 text-[10px] font-semibold text-text-muted uppercase tracking-wide border-b border-border/50">
        <span class="w-4" />
        <span class="flex-1">Subject</span>
        <span class="w-16">Due</span>
        <span class="w-5 text-center">!</span>
        <span class="w-10 text-center">%</span>
      </div>

      <p
        v-if="filteredRows.length === 0"
        class="text-xs text-text-muted text-center py-10"
      >
        No tasks here yet — add one above.
      </p>

      <!-- Rows -->
      <div
        v-for="{ node, depth } in filteredRows"
        :key="node.task.id"
        class="group flex items-center gap-2 px-2 py-1 rounded-md cursor-pointer transition-colors border-b border-border/30"
        :class="selectedId === node.task.id ? 'bg-accent/10' : 'hover:bg-surface-hover'"
        @click="selectedId = node.task.id"
        @dblclick="editor = { task: node.task }"
      >
        <button
          class="w-4 shrink-0 text-text-muted cursor-pointer flex items-center justify-center"
          :class="childCount(node.task.id) ? '' : 'invisible'"
          @click.stop="toggleExpand(node.task.id)"
        >
          <component
            :is="expanded.has(node.task.id) ? ChevronDown : ChevronRight"
            :size="12"
          />
        </button>
        <input
          type="checkbox"
          class="w-3.5 h-3.5 accent-accent shrink-0 cursor-pointer"
          :checked="node.task.status === 'done'"
          @click.stop="toggleStatus(node.task)"
        />
        <span
          class="flex-1 min-w-0 truncate text-xs"
          :class="[
            node.task.status === 'done'
              ? 'line-through text-text-muted'
              : 'text-text-primary',
          ]"
          :style="{ paddingLeft: `${depth * 18}px` }"
        >
          {{ node.task.title }}
        </span>
        <span
          v-if="node.task.progress != null"
          class="w-10 text-center text-[10px] text-text-muted"
        >
          {{ node.task.progress }}%
        </span>
        <span v-else class="w-10" />
        <span
          v-if="node.task.due_date"
          class="w-16 flex items-center gap-1 text-[10px] shrink-0"
          :class="dueClass(node.task)"
        >
          <CalendarClock :size="10" />
          {{ fmtDate(node.task.due_date) }}
        </span>
        <span v-else class="w-16" />
        <span class="w-5 text-center shrink-0">
          <component
            :is="priorityGlyph(node.task.priority)!.icon"
            v-if="priorityGlyph(node.task.priority)"
            :size="11"
            :class="priorityGlyph(node.task.priority)!.class"
          />
          <Minus v-else :size="11" class="text-text-muted/30" />
        </span>
      </div>
    </div>

    <!-- Kanban view -->
    <div v-else class="flex-1 flex gap-2 overflow-auto p-3">
      <div
        v-for="stage in kanbanStages"
        :key="stage.status"
        class="flex-1 min-w-[200px] flex flex-col rounded-lg border border-border bg-sidebar/40"
        :class="dropStage === stage.status ? 'ring-2 ring-accent/50' : ''"
        @dragover.prevent="dropStage = stage.status"
        @dragleave="dropStage = null"
        @drop="onDrop(stage.status)"
      >
        <div class="flex items-center justify-between px-2.5 py-1.5 border-b border-border">
          <span class="text-[11px] font-semibold text-text-secondary">
            {{ stage.label }} ({{ stageCount(stage.status) }})
          </span>
          <button
            class="text-text-muted hover:text-text-primary cursor-pointer"
            title="Add task to this stage"
            @click="editor = { task: undefined, stage: stage.status }"
          >
            <Plus :size="12" />
          </button>
        </div>
        <div class="flex-1 p-1.5 space-y-1.5 overflow-y-auto">
          <div
            v-for="t in stageTasks(stage.status)"
            :key="t.id"
            class="rounded-md border border-border bg-surface p-2 cursor-grab transition-colors hover:bg-surface-hover"
            :class="selectedId === t.id ? 'ring-1 ring-accent' : ''"
            draggable="true"
            @dragstart="onDragStart($event, t.id)"
            @click="selectedId = t.id"
            @dblclick="editor = { task: t }"
          >
            <div class="flex items-start gap-1.5">
              <input
                type="checkbox"
                class="w-3.5 h-3.5 mt-px accent-accent cursor-pointer shrink-0"
                :checked="t.status === 'done'"
                @click.stop="toggleStatus(t)"
              />
              <span
                class="flex-1 text-[11px] leading-snug"
                :class="t.status === 'done' ? 'line-through text-text-muted' : 'text-text-primary'"
              >
                {{ t.title }}
              </span>
              <component
                :is="priorityGlyph(t.priority)!.icon"
                v-if="priorityGlyph(t.priority)"
                :size="11"
                :class="priorityGlyph(t.priority)!.class"
                class="shrink-0"
              />
            </div>
            <div v-if="t.progress != null || t.due_date" class="mt-1 flex items-center gap-2">
              <span v-if="t.progress != null" class="text-[9px] text-accent">
                {{ t.progress }}%
              </span>
              <span v-if="t.due_date" class="text-[9px]" :class="dueClass(t)">
                {{ fmtDate(t.due_date) }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Bottom detail pane (EPIM Notes / Related Items) -->
    <div
      v-if="selectedTask"
      class="border-t border-border px-4 py-2.5 max-h-40 overflow-y-auto"
    >
      <div class="flex items-center gap-3 mb-1.5">
        <span class="text-[10px] font-semibold text-text-muted uppercase">Notes</span>
        <span v-if="selectedTask.status === 'done'" class="flex items-center gap-1 text-[10px] text-green-500">
          <Check :size="11" />
          Completed
        </span>
        <button
          class="ml-auto text-[10px] text-text-secondary hover:text-text-primary cursor-pointer"
          @click="editor = { task: selectedTask }"
        >
          Edit details
        </button>
      </div>
      <p class="text-[11px] text-text-secondary whitespace-pre-wrap">
        {{ selectedTask.notes || 'No notes for this task.' }}
      </p>
    </div>

    <TaskEditor
      v-if="editor"
      :task="editor.task ?? null"
      @close="editor = null"
    />

    <ConfirmDialog
      v-if="confirmDelete"
      title="Delete task?"
      message="The task and its subtasks move to the trash and are purged after the retention window."
      confirm-label="Delete"
      @confirm="confirmDelete = false; removeTask()"
      @cancel="confirmDelete = false"
    />
  </div>
</template>
