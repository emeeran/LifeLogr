import { create } from 'zustand'
import type { BackupConfigResponse, BackupSnapshotResponse } from '../types'
import { backupApi } from '../api/backup'
import { failStoreError } from './storeError'

interface BackupState {
  configs: BackupConfigResponse[]
  snapshots: BackupSnapshotResponse[]
  loading: boolean
  error: string | null
  lastBackupResult: BackupSnapshotResponse | null
  lastRestoreResult: Record<string, unknown> | null
  fetchConfigs: () => Promise<void>
  fetchSnapshots: (configId?: number) => Promise<void>
  runBackup: (configId: number) => Promise<BackupSnapshotResponse>
  restore: (configId: number) => ReturnType<typeof backupApi.restore>
  deleteConfig: (configId: number) => Promise<void>
}

export const useBackupStore = create<BackupState>()((set, get) => {
  const fail = (fallback: string, e: unknown) =>
    failStoreError((error) => set({ error }), fallback, e)

  return {
    configs: [],
    snapshots: [],
    loading: false,
    error: null,
    lastBackupResult: null,
    lastRestoreResult: null,

    async fetchConfigs() {
      set({ loading: true })
      try {
        set({ configs: await backupApi.getConfigs(), error: null })
      } catch (e: unknown) {
        fail('Failed to load backup configs', e)
      } finally {
        set({ loading: false })
      }
    },

    async fetchSnapshots(configId) {
      try {
        const res = await backupApi.listSnapshots(configId)
        set({ snapshots: res.items, error: null })
      } catch (e: unknown) {
        fail('Failed to load backups', e)
      }
    },

    async runBackup(configId) {
      set({ lastBackupResult: null })
      const snapshot = await backupApi.runBackup(configId)
      set({ lastBackupResult: snapshot })
      // Refresh data
      await Promise.all([get().fetchConfigs(), get().fetchSnapshots()])
      return snapshot
    },

    async restore(configId) {
      set({ lastRestoreResult: null })
      const result = await backupApi.restore(configId)
      set({ lastRestoreResult: result })
      return result
    },

    async deleteConfig(configId) {
      try {
        await backupApi.deleteConfig(configId)
      } catch (e: unknown) {
        fail('Failed to delete backup config', e)
        throw e
      }
      await get().fetchConfigs()
    },
  }
})
