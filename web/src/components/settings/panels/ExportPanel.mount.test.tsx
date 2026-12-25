import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * ExportPanel mount smoke test — every format row renders with a carries
 * label, the portable-vs-full-instance explainer is present, and the archive
 * row drives a polled export job into a download of its result.
 */

const startExport = vi.hoisted(() =>
  vi.fn(async (_url: string) => ({ job_id: 'job-9', kind: 'export-archive' })),
)
const saveUrlAs = vi.hoisted(() =>
  vi.fn(async (_url: string, _opts: { defaultName: string }) => true),
)
vi.mock('../../../api/jobs', () => ({
  jobsApi: {
    startExport,
    get: vi.fn(async () => ({
      id: 'job-9',
      kind: 'export-archive',
      status: 'done',
      phase: '',
      done: 1,
      total: 1,
      percent: null,
      detail: null,
      error: null,
      created_at: 0,
      finished_at: 1,
    })),
  },
}))
vi.mock('../../../api/entries', () => ({
  entriesApi: { exportArchiveUrl: vi.fn(() => '/entries/export/archive') },
}))
vi.mock('../../../api/data', () => ({
  exportHtml: vi.fn(),
  getExportPdfUrl: vi.fn(),
  exportDiarium: vi.fn(),
  getExportDiariumDbUrl: vi.fn(),
}))
vi.mock('../../../api/notes', () => ({ notesApi: {} }))
vi.mock('../../../utils/fileDialog', () => ({ saveFile: vi.fn(), saveUrlAs }))

import { mountSettled } from '../testHelpers'
import ExportPanel from './ExportPanel'

beforeEach(() => {
  startExport.mockClear()
  saveUrlAs.mockClear()
})

describe('ExportPanel mount', () => {
  it('renders every format row with carries labels and the explainer', async () => {
    const w = await mountSettled(<ExportPanel />)
    for (const text of [
      // Entries formats
      'Archive ZIP',
      'Diarium .diary',
      'Day One ZIP (Diarium push)',
      'Migrate from other app',
      'Markdown ZIP',
      'HTML archive',
      'Diarium CSV (Daylio)',
      // Notes formats live in the same panel
      'Notes',
      // Carry labels + explainer
      'entries · media · tags',
      'Portable export',
      'full-instance backup',
    ]) {
      expect(w.text()).toContain(text)
    }
  })

  it('exports the archive via a polled job and streams the result to disk', async () => {
    const w = await mountSettled(<ExportPanel />)
    await w.click('Export')

    // as_job=true is appended by startExport; the URL comes from the builder.
    expect(startExport).toHaveBeenCalledWith('/entries/export/archive')
    // The browser downloads the job's result URL; it never becomes a blob here.
    expect(saveUrlAs.mock.calls).toEqual([
      ['/api/v1/jobs/job-9/result', { defaultName: 'lifelogr-archive.zip' }],
    ])
  })
})
