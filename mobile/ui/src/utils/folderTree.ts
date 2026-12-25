// Notebook (NoteFolder) hierarchy helpers over the store's flat folder list.
//
// Folders carry `parent_id`; the API returns them in display order, so these
// helpers keep that order within each parent (same as the desktop tree rail).

export interface FolderNode {
  id: number
  parent_id: number | null
}

/** Depth-first flatten: each folder immediately followed by its sub-folders.
 *  A folder whose parent is missing (trashed / not yet synced) is promoted to
 *  a root rather than dropped. Cycles are cut by the visited set. */
export function flattenFolderTree<T extends FolderNode>(
  folders: readonly T[],
): { folder: T; depth: number }[] {
  const ids = new Set(folders.map((f) => f.id))
  const byParent = new Map<number | null, T[]>()
  for (const f of folders) {
    const key = f.parent_id != null && ids.has(f.parent_id) ? f.parent_id : null
    const arr = byParent.get(key) ?? []
    arr.push(f)
    byParent.set(key, arr)
  }
  const out: { folder: T; depth: number }[] = []
  const seen = new Set<number>()
  const walk = (parent: number | null, depth: number) => {
    for (const f of byParent.get(parent) ?? []) {
      if (seen.has(f.id)) continue
      seen.add(f.id)
      out.push({ folder: f, depth })
      walk(f.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

/** The ids of `rootId` and every folder nested beneath it. */
export function folderSubtreeIds(
  folders: readonly FolderNode[],
  rootId: number,
): Set<number> {
  const result = new Set<number>([rootId])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders) {
      if (f.parent_id != null && result.has(f.parent_id) && !result.has(f.id)) {
        result.add(f.id)
        grew = true
      }
    }
  }
  return result
}
