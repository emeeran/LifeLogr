import { create } from 'zustand'
import {
  getIntegrity,
  rebuildSearchIndex,
  refreshIntegrity,
  type IntegrityReport,
} from '../api/system'
import { withDerived } from './lib'

interface SystemHealthState {
  report: IntegrityReport | null
  loaded: boolean
  refreshing: boolean
  /** Derived from `report`. */
  summary: { ok: number; warn: number; error: number }
  issueCount: number
  hasIssues: boolean
  load: () => Promise<void>
  refresh: () => Promise<void>
  rebuildIndex: () => Promise<void>
}

const NO_ISSUES = { ok: 0, warn: 0, error: 0 }

/** The startup integrity report (Settings → Data → Maintenance lists it). The
 *  Vue app's floating banner was desktop-shell only and is not ported. */
export const useSystemHealthStore = create<SystemHealthState>()(
  withDerived(
    (set) => ({
      report: null,
      loaded: false,
      refreshing: false,
      summary: NO_ISSUES,
      issueCount: 0,
      hasIssues: false,

      async load() {
        try {
          set({ report: await getIntegrity(), loaded: true })
        } catch {
          /* backend not ready or endpoint missing — the panel offers a re-check */
        }
      },

      async refresh() {
        set({ refreshing: true })
        try {
          set({ report: await refreshIntegrity(), loaded: true })
        } finally {
          set({ refreshing: false })
        }
      },

      async rebuildIndex() {
        set({ refreshing: true })
        try {
          set({ report: await rebuildSearchIndex(), loaded: true })
        } finally {
          set({ refreshing: false })
        }
      },
    }),
    (s) => {
      const summary = s.report?.summary ?? NO_ISSUES
      const issueCount = summary.warn + summary.error
      return { summary, issueCount, hasIssues: issueCount > 0 }
    },
  ),
)
