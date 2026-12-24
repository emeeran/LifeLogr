import { useImperativeHandle, useState, type Ref } from 'react'
import { Loader, Lock, Unlock } from 'lucide-react'
import { useMounted } from '../../composables/useMounted'
import { useToastStore } from '../../stores/toast'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'

export interface EncryptionBadgeHandle {
  /** Open the passphrase prompt for whichever direction applies now. */
  open: () => void
}

/**
 * Lock toggle + inline passphrase prompt shared by entries and notes.
 * The caller owns the API surface (check/encrypt/decrypt) and the wording
 * (entity label + what encryption covers); this owns the UI and error flow.
 */
export interface EncryptionBadgeProps {
  ref?: Ref<EncryptionBadgeHandle>
  isEncrypted: boolean
  /** Noun for tooltips: "entry" or "note". */
  entityLabel: string
  /** Help sentence under the encrypt prompt (what stays unencrypted). */
  scopeNote: string
  checkStatus: () => Promise<{ is_encrypted: boolean }>
  /** Return values are ignored — callers pass the API's typed responses. */
  encrypt: (passphrase: string) => Promise<unknown>
  decrypt: (passphrase: string) => Promise<unknown>
  /** No lock button: a host menu opens the prompt via the `open()` handle, and
   *  the prompt shows as a centred dialog. */
  hideButton?: boolean
  onChange?: (encrypted: boolean) => void
}

export default function EncryptionBadge({
  ref,
  isEncrypted,
  entityLabel,
  scopeNote,
  checkStatus,
  encrypt,
  decrypt,
  hideButton = false,
  onChange,
}: EncryptionBadgeProps) {
  const [loading, setLoading] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)
  const [passphrase, setPassphrase] = useState('')
  const [mode, setMode] = useState<'encrypt' | 'decrypt'>('encrypt')

  // Sync encryption state from server on mount
  useMounted(async () => {
    try {
      const status = await checkStatus()
      if (status.is_encrypted !== isEncrypted) onChange?.(status.is_encrypted)
    } catch {
      /* ignore if endpoint unavailable */
    }
  })

  function open() {
    setMode(isEncrypted ? 'decrypt' : 'encrypt')
    setPassphrase('')
    setShowPrompt(true)
  }
  useImperativeHandle(ref, () => ({ open }))

  async function submit() {
    if (!passphrase) return
    setLoading(true)
    try {
      if (mode === 'encrypt') {
        await encrypt(passphrase)
        onChange?.(true)
      } else {
        await decrypt(passphrase)
        onChange?.(false)
      }
      setShowPrompt(false)
    } catch (e: unknown) {
      // Passphrase failures are the common case; the inline prompt stays open so
      // the user can retry, and the reason lands in the toast host.
      useToastStore
        .getState()
        .error(`${mode === 'decrypt' ? 'Decryption' : 'Encryption'} failed: ${errorMessage(e)}`)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="relative">
      {!hideButton && (
        <button
          onClick={open}
          className={cx(
            'p-1.5 rounded hover:bg-surface-hover transition-colors',
            isEncrypted ? 'text-accent' : 'text-text-secondary',
          )}
          title={isEncrypted ? `Decrypt ${entityLabel}` : `Encrypt ${entityLabel}`}
        >
          {isEncrypted ? <Lock size={16} /> : <Unlock size={16} />}
        </button>
      )}

      {/* Passphrase modal */}
      {showPrompt && hideButton && (
        <div
          className="fixed inset-0 z-[200] bg-black/40"
          onClick={() => setShowPrompt(false)}
        />
      )}
      {showPrompt && (
        <div
          className={cx(
            'bg-surface border border-border rounded-lg p-4 shadow-xl z-50 space-y-3',
            hideButton
              ? 'fixed left-1/2 top-[22%] z-[201] w-[min(320px,88vw)] -translate-x-1/2'
              : 'absolute right-0 top-8 w-64',
          )}
        >
          <div className="text-sm font-medium text-text-primary">
            {mode === 'encrypt' ? 'Set encryption passphrase' : 'Enter passphrase to decrypt'}
          </div>
          {mode === 'encrypt' && (
            <p className="text-[10px] leading-snug text-text-muted">{scopeNote}</p>
          )}
          <input
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            type="password"
            placeholder="Passphrase"
            className="w-full px-3 py-2 bg-surface-hover border border-border rounded text-sm text-text-primary"
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit()
            }}
          />
          <div className="flex gap-2 justify-end">
            <button
              onClick={() => setShowPrompt(false)}
              className="px-3 py-1 text-sm bg-surface-hover text-text-secondary rounded hover:bg-border"
            >
              Cancel
            </button>
            <button
              onClick={submit}
              disabled={loading || !passphrase}
              className="px-3 py-1 text-sm bg-accent text-white rounded hover:bg-accent/90 disabled:opacity-50 flex items-center gap-1"
            >
              {loading && <Loader size={12} className="animate-spin" />}
              {mode === 'encrypt' ? 'Encrypt' : 'Decrypt'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
