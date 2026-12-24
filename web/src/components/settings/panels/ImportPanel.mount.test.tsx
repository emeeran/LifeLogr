import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * ImportPanel mount smoke test — entries + notes import sections render, the
 * entries menu drives the file picker into a polled import job, and the job's
 * terminal state lands as a toast.
 */

const importFileJob = vi.hoisted(() =>
  vi.fn(async (_file: File) => ({ job_id: 'job-1', kind: 'import' })),
)
const refreshAll = vi.hoisted(() => vi.fn())
vi.mock('../../../api/entries', () => ({ entriesApi: { importFileJob } }))
vi.mock('../../../api/notes', () => ({
  notesApi: {
    importFileJob: vi.fn(async () => ({ job_id: 'job-2', kind: 'import-notes' })),
  },
}))
vi.mock('../../../utils/fileDialog', () => ({
  pickFile: vi.fn(async () => new File(['x'], 'import.diary')),
}))
vi.mock('../../../api/jobs', () => ({
  jobsApi: {
    get: vi.fn(async () => ({
      id: 'job-1',
      kind: 'import',
      status: 'done',
      phase: '',
      done: 3,
      total: 3,
      percent: null,
      detail: 'Imported 3 entries',
      error: null,
      created_at: 0,
      finished_at: 1,
    })),
  },
}))
vi.mock('../../../stores/entries', () => ({
  useEntriesStore: { getState: () => ({ refreshAll }) },
}))

import { mountSettled } from '../testHelpers'
import ImportPanel from './ImportPanel'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('ImportPanel mount', () => {
  it('renders entries and notes import sections', async () => {
    const w = await mountSettled(<ImportPanel />)
    expect(w.text()).toContain('Import entries')
    expect(w.text()).toContain('Import notes')
    expect(w.text()).toContain('Duplicate entries (same date + body) are skipped')
  })

  it('runs a picked file through the import job and toasts the result', async () => {
    const onToast = vi.fn()
    const w = await mountSettled(<ImportPanel onToast={onToast} />)
    // Open the entries menu and pick the Diarium format.
    await w.click('Import…')
    await w.click(w.get('button.import-item'))

    expect(importFileJob).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('Imported 3 entries')
    expect(onToast).toHaveBeenCalledWith('success', 'Imported 3 entries')
    expect(refreshAll).toHaveBeenCalledTimes(1)
  })
})
