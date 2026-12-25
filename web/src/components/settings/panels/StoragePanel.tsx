import { useState } from 'react'
import { FolderOpen, HardDrive, Loader, MapPin } from 'lucide-react'
import {
  getSettings,
  getStoragePath,
  updateStoragePath,
  type AppSettings,
  type StoragePathInfo,
} from '../../../api/settings'
import { formatBytes } from '../../../composables/useFormat'
import { useMounted } from '../../../composables/useMounted'
import { errorMessage } from '../../../utils/errorMessage'
import ConfirmDialog from '../../common/ConfirmDialog'
import SButton from '../shared/SButton'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import SkeletonCard from '../shared/SkeletonCard'
import type { ToastHandler } from '../shared/toast'

export interface StoragePanelProps {
  onToast?: ToastHandler
}

export default function StoragePanel({ onToast }: StoragePanelProps) {
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null)
  const [storagePath, setStoragePath] = useState<StoragePathInfo | null>(null)
  const [relocating, setRelocating] = useState(false)
  const [editingPath, setEditingPath] = useState(false)
  const [pathInput, setPathInput] = useState('')
  const [relocateConfirm, setRelocateConfirm] = useState(false)
  const storage = appSettings?.storage

  async function load() {
    try {
      setAppSettings(await getSettings())
      const path = await getStoragePath()
      setStoragePath(path)
      setPathInput(path.data_dir)
    } catch {
      /* ignore */
    }
  }

  function submitManual() {
    setEditingPath(false)
    if (pathInput && pathInput !== storagePath?.data_dir) setRelocateConfirm(true)
  }

  async function confirmRelocate() {
    setRelocating(true)
    try {
      const r = await updateStoragePath(pathInput)
      onToast?.('success', `Data moved to ${r.new_path}`)
      await load()
    } catch (e: unknown) {
      onToast?.('error', `Move failed: ${errorMessage(e)}`)
    } finally {
      setRelocating(false)
      setRelocateConfirm(false)
    }
  }

  useMounted(load)

  return (
    <>
      {/* Storage usage */}
      <SettingsSection
        title="Storage"
        icon={HardDrive}
        description="Disk usage and entry statistics"
        settingKey="Storage"
      >
        {storage ? (
          <div className="grid grid-cols-2 gap-x-6 gap-y-2">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-text-secondary">Database</span>
              <span className="text-text-primary font-medium">
                {formatBytes(storage.db_size_bytes)}
              </span>
            </div>
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-text-secondary">Entries</span>
              <span className="text-text-primary font-medium">{storage.entry_count}</span>
            </div>
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-text-secondary">Media files</span>
              <span className="text-text-primary font-medium">
                {storage.media_count} ({formatBytes(storage.media_size_bytes)})
              </span>
            </div>
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-text-secondary">Total</span>
              <span className="text-text-primary font-semibold">
                {formatBytes(storage.db_size_bytes + storage.media_size_bytes)}
              </span>
            </div>
          </div>
        ) : (
          <SkeletonCard lines={4} />
        )}
      </SettingsSection>

      {/* Storage location */}
      <SettingsSection
        title="Storage Location"
        icon={MapPin}
        description="Where your database and media live"
        settingKey="Storage location"
        cardClass="p-3 space-y-2"
      >
        <SettingRow label="Folder" description={storagePath?.db_path}>
          <span
            className="text-[12px] text-text-secondary truncate max-w-[36ch]"
            title={storagePath?.data_dir}
          >
            {storagePath?.data_dir ?? '—'}
          </span>
        </SettingRow>
        <SettingRow
          label="Move data"
          description="Hot-move database, media, and keys to a new folder."
        >
          {editingPath ? (
            <>
              <input
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                className="settings-input flex-1"
                placeholder="/path/to/folder"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitManual()
                }}
              />
              <SButton variant="primary" disabled={relocating} onClick={submitManual}>
                {relocating && <Loader size={12} className="animate-spin" />} Apply
              </SButton>
            </>
          ) : (
            <SButton variant="ghost" icon={FolderOpen} onClick={() => setEditingPath(true)}>
              Change…
            </SButton>
          )}
        </SettingRow>
        <p className="text-[11px] text-text-muted pl-1">
          The current folder is kept intact; restart the app so logs follow the new location.
        </p>
      </SettingsSection>

      {relocateConfirm && (
        <ConfirmDialog
          title="Move data folder?"
          message={`Copy database + media to ${pathInput} and switch to it? The current folder is kept intact.`}
          onConfirm={() => void confirmRelocate()}
          onCancel={() => setRelocateConfirm(false)}
        />
      )}
    </>
  )
}
