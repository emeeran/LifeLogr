import { useState, type ChangeEvent } from 'react'
import { AlertTriangle, Download, KeyRound, Loader, ShieldCheck, Upload } from 'lucide-react'
import { exportRecoveryKit, getSettings, importRecoveryKit } from '../../../api/settings'
import { useMounted } from '../../../composables/useMounted'
import { errorMessage } from '../../../utils/errorMessage'
import { saveFile } from '../../../utils/fileDialog'
import SButton from '../shared/SButton'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import type { ToastHandler } from '../shared/toast'

export interface SecurityPanelProps {
  onToast?: ToastHandler
}

export default function SecurityPanel({ onToast }: SecurityPanelProps) {
  const [mediaEncryptionOn, setMediaEncryptionOn] = useState(false)
  const [kitExportedAt, setKitExportedAt] = useState('')

  useMounted(async () => {
    try {
      const { security } = await getSettings()
      setMediaEncryptionOn(security.media_encryption_enabled)
      setKitExportedAt(security.recovery_kit_exported_at)
    } catch {
      // flags stay at their safe defaults
    }
  })

  // ── Export ──
  const [exportBusy, setExportBusy] = useState(false)
  const [exportPassphrase, setExportPassphrase] = useState('')
  const [generatedCode, setGeneratedCode] = useState('')

  async function handleExport() {
    setExportBusy(true)
    try {
      const result = await exportRecoveryKit(exportPassphrase || undefined)
      await saveFile({
        data: new Blob([JSON.stringify(result.kit, null, 2)], { type: 'application/json' }),
        defaultName: 'lifelogr-recovery.json',
      })
      setKitExportedAt(new Date().toISOString())
      if (result.code) {
        setGeneratedCode(result.code)
        onToast?.(
          'info',
          'Kit saved. Write down the recovery code — it is the only way to open the file.',
        )
      } else {
        onToast?.('success', 'Recovery kit saved — keep it somewhere safe.')
      }
      setExportPassphrase('')
    } catch (e: unknown) {
      onToast?.('error', `Export failed: ${errorMessage(e)}`)
    } finally {
      setExportBusy(false)
    }
  }

  // ── Import ──
  const [importBusy, setImportBusy] = useState(false)
  const [importPassphrase, setImportPassphrase] = useState('')
  const [pendingKit, setPendingKit] = useState<Record<string, unknown> | null>(null)
  const [needsConfirm, setNeedsConfirm] = useState(false)

  async function onKitFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    try {
      setPendingKit(JSON.parse(await file.text()) as Record<string, unknown>)
      setNeedsConfirm(false)
      onToast?.('info', 'Kit loaded — enter its passphrase or recovery code.')
    } catch {
      setPendingKit(null)
      onToast?.('error', 'That file is not a valid recovery kit.')
    } finally {
      input.value = ''
    }
  }

  async function handleImport(confirmReplace: boolean) {
    if (!pendingKit || !importPassphrase) return
    setImportBusy(true)
    try {
      const result = await importRecoveryKit(pendingKit, importPassphrase, confirmReplace)
      if (result.status === 'confirm_replace') {
        setNeedsConfirm(true)
        onToast?.(
          'info',
          'This kit holds a different key than the active one — confirm to replace it.',
        )
        return
      }
      setNeedsConfirm(false)
      setPendingKit(null)
      setImportPassphrase('')
      onToast?.(
        'success',
        result.status === 'unchanged'
          ? 'This kit matches the key already in use.'
          : 'Key restored — credentials and attachments are readable again.',
      )
    } catch (e: unknown) {
      onToast?.('error', `Import failed: ${errorMessage(e)}`)
    } finally {
      setImportBusy(false)
    }
  }

  return (
    <SettingsSection
      title="Recovery Kit"
      icon={ShieldCheck}
      description="A backup for the encryption key itself"
      settingKey="Recovery kit"
    >
      <div className="p-3 space-y-3">
        {mediaEncryptionOn && !kitExportedAt && (
          <div className="flex gap-2 p-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-[12px]">
            <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-500" />
            <p className="text-text-secondary">
              Encryption is in use but you have no recovery kit. If the key is lost (hardware
              failure, wiped data directory), encrypted attachments and stored cloud credentials
              cannot be recovered.
            </p>
          </div>
        )}

        <SettingRow
          icon={Download}
          label="Export recovery kit"
          description="Saves lifelogr-recovery.json, wrapping the encryption key under a passphrase (or a generated recovery code). Store it somewhere safe — it is as sensitive as the key itself."
        >
          <div className="flex flex-col items-end gap-1.5">
            <input
              value={exportPassphrase}
              onChange={(e) => setExportPassphrase(e.target.value)}
              type="password"
              placeholder="Passphrase (optional)"
              className="px-2 py-1 text-[12px] bg-surface border border-border rounded w-40"
              aria-label="Recovery kit passphrase"
            />
            <SButton variant="ghost" disabled={exportBusy} onClick={handleExport}>
              {exportBusy && <Loader size={12} className="animate-spin" />}
              {exportBusy ? 'Exporting…' : 'Export'}
            </SButton>
          </div>
        </SettingRow>

        {generatedCode && (
          <div className="flex flex-col gap-1.5 p-2.5 rounded-md border border-border bg-surface/50">
            <p className="text-[11px] text-text-muted">
              Recovery code — the only way to open this kit. Print or write it down:
            </p>
            <code className="text-[13px] font-mono tracking-wider text-accent select-all">
              {generatedCode}
            </code>
          </div>
        )}

        <SettingRow
          icon={Upload}
          label="Restore from recovery kit"
          description="After losing the key (new machine, wiped data directory): load the kit file, enter its passphrase or recovery code, and the key is verified against your data before it is installed."
        >
          <div className="flex flex-col items-end gap-1.5">
            <input
              type="file"
              accept="application/json,.json"
              className="text-[11px] text-text-secondary file:mr-2 file:px-2 file:py-0.5 file:rounded file:border file:border-border file:bg-surface file:text-[11px]"
              aria-label="Recovery kit file"
              onChange={(e) => void onKitFileChosen(e)}
            />
            <input
              value={importPassphrase}
              onChange={(e) => setImportPassphrase(e.target.value)}
              type="password"
              placeholder="Passphrase or recovery code"
              className="px-2 py-1 text-[12px] bg-surface border border-border rounded w-44"
              disabled={!pendingKit}
              aria-label="Kit passphrase or recovery code"
            />
            <SButton
              variant="ghost"
              disabled={importBusy || !pendingKit || !importPassphrase}
              onClick={() => void handleImport(false)}
            >
              {importBusy && <Loader size={12} className="animate-spin" />}
              {importBusy ? 'Verifying…' : 'Restore key'}
            </SButton>
            {needsConfirm && (
              <SButton
                variant="ghost"
                disabled={importBusy}
                onClick={() => void handleImport(true)}
              >
                Replace the active key anyway
              </SButton>
            )}
          </div>
        </SettingRow>

        {kitExportedAt && (
          <p className="text-[11px] text-text-muted flex items-center gap-1.5">
            <KeyRound size={12} />
            Last exported {new Date(kitExportedAt).toLocaleString()}
          </p>
        )}
      </div>
    </SettingsSection>
  )
}
