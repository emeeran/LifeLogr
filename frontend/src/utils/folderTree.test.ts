import { describe, expect, it } from 'vitest'
import { flattenFolderTree, folderSubtreeIds } from './folderTree'

const f = (id: number, parent_id: number | null) => ({ id, parent_id })

describe('flattenFolderTree', () => {
  it('orders parents before children and tracks depth', () => {
    const out = flattenFolderTree([f(1, null), f(2, null), f(3, 1), f(4, 3)])
    expect(out.map((r) => [r.folder.id, r.depth])).toEqual([
      [1, 0],
      [3, 1],
      [4, 2],
      [2, 0],
    ])
  })

  it('promotes an orphan (missing parent) to a root', () => {
    const out = flattenFolderTree([f(5, 99)])
    expect(out).toEqual([{ folder: f(5, 99), depth: 0 }])
  })

  it('never loops on a cycle', () => {
    expect(flattenFolderTree([f(1, 2), f(2, 1)])).toEqual([])
  })
})

describe('folderSubtreeIds', () => {
  it('collects a folder and all its descendants', () => {
    const folders = [f(1, null), f(2, 1), f(3, 2), f(4, null)]
    expect([...folderSubtreeIds(folders, 1)].sort()).toEqual([1, 2, 3])
    expect([...folderSubtreeIds(folders, 4)]).toEqual([4])
  })
})
