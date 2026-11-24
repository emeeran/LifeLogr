import { computed, ref } from 'vue'
import type { TaskResponse } from '../types'

export interface TaskNode {
  task: TaskResponse
  depth: number
  children: TaskNode[]
}

/**
 * Flat task list → ordered tree → flattened render rows.
 *
 * The server returns a flat list; this assembles parent→child nesting,
 * collapses expanded/collapsed branches, and exposes indent/outdent/reorder
 * math the view needs. Cycles can't exist (server-side acyclic guard), but
 * orphans (parent missing or trashed) render as roots so trash restores and
 * filtered listings never lose rows.
 */
export function useTaskTree(tasks: () => TaskResponse[]) {
  const expanded = ref<Set<number>>(new Set())

  function toggleExpand(id: number) {
    const next = new Set(expanded.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    expanded.value = next
  }

  const tree = computed<TaskNode[]>(() => {
    const list = tasks()
    const byId = new Map(list.map((t) => [t.id, t]))
    const nodes = new Map<number, TaskNode>(
      list.map((t) => [t.id, { task: t, depth: 0, children: [] }]),
    )
    const roots: TaskNode[] = []
    for (const t of list) {
      const node = nodes.get(t.id)!
      const parent = t.parent_id != null ? byId.get(t.parent_id) : undefined
      if (parent) {
        const pNode = nodes.get(parent.id)!
        pNode.children.push(node)
        pNode.children.sort((a, b) => a.task.position - b.task.position || a.task.id - b.task.id)
      } else {
        roots.push(node)
      }
    }
    roots.sort((a, b) => a.task.position - b.task.position || a.task.id - b.task.id)
    return roots
  })

  /** Depth-ordered rows with collapsed branches pruned. */
  const rows = computed(() => {
    const out: { node: TaskNode; depth: number }[] = []
    function walk(node: TaskNode, depth: number) {
      out.push({ node, depth })
      if (expanded.value.has(node.task.id)) {
        for (const child of node.children) walk(child, depth + 1)
      }
    }
    for (const root of tree.value) walk(root, 0)
    return out
  })

  function childCount(id: number): number {
    return tree.value.find((r) => r.task.id === id)?.children.length ?? 0
  }

  function descendantIds(id: number): number[] {
    const ids: number[] = []
    function walk(node: TaskNode) {
      ids.push(node.task.id)
      for (const c of node.children) walk(c)
    }
    const node = nodes_.value.get(id)
    if (node) walk(node)
    return ids
  }

  // Node lookup for descendant math — keep the same assembly as `tree`.
  const nodes_ = computed(() => {
    const map = new Map<number, TaskNode>()
    function walk(node: TaskNode) {
      map.set(node.task.id, node)
      for (const c of node.children) walk(c)
    }
    for (const r of tree.value) walk(r)
    return map
  })

  /**
   * Indent under the task above / outdent to a sibling — the EPIM toolbar
   * operators. Returns the reorder batch, or null when the move is a no-op
   * or would close a cycle (indenting under own descendant).
   */
  function indent(row: { node: TaskNode; depth: number }) {
    const siblings = siblingsOf(row.node.task)
    const idx = siblings.findIndex((s) => s.id === row.node.task.id)
    if (idx <= 0) return null // first sibling (or root start) can't indent
    const newParent = siblings[idx - 1]
    if (descendantIds(row.node.task.id).includes(newParent.id)) return null
    return batchFor(row.node.task, newParent.id)
  }

  function outdent(row: { node: TaskNode; depth: number }) {
    const t = row.node.task
    if (t.parent_id == null) return null
    return batchFor(t, null)
  }

  function siblingsOf(task: TaskResponse): TaskResponse[] {
    return tasks()
      .filter((t) => t.parent_id === task.parent_id && !t.is_deleted)
      .sort((a, b) => a.position - b.position || a.id - b.id)
  }

  /** Reorder batch that moves `task` under `newParent` after `afterId`. */
  function batchFor(task: TaskResponse, newParent: number | null, afterId?: number) {
    const siblings = tasks()
      .filter((t) => t.parent_id === newParent && t.id !== task.id && !t.is_deleted)
      .sort((a, b) => a.position - b.position || a.id - b.id)
    let pos: number
    if (afterId != null) {
      const after = siblings.find((s) => s.id === afterId)
      const next = siblings[(siblings.indexOf(after!) ?? -1) + 1]
      pos = next ? (after!.position + next.position) / 2 : after!.position + 1
    } else {
      pos = siblings.length ? siblings[siblings.length - 1].position + 1 : 1
    }
    return [{ id: task.id, parent_id: newParent, position: pos }]
  }

  return {
    expanded,
    toggleExpand,
    tree,
    rows,
    childCount,
    descendantIds,
    indent,
    outdent,
    batchFor,
    siblingsOf,
  }
}
