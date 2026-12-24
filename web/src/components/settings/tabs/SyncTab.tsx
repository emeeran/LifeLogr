import { useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Link2,
  Radio,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react'
import { getSettings } from '../../../api/settings'
import {
  initPairing,
  listSyncDevices,
  revokeSyncDevice,
  setDeviceSync,
  type DeviceSyncStatus,
  type SyncDevice,
} from '../../../api/sync'
import { useMounted } from '../../../composables/useMounted'
import { useStateRef } from '../../../composables/useStateRef'
import { cx } from '../../../utils/cx'
import { errorMessage } from '../../../utils/errorMessage'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import SkeletonCard from '../shared/SkeletonCard'
import type { ToastHandler } from '../shared/toast'
import ToggleSwitch from '../shared/ToggleSwitch'

interface ActivePairing {
  code: string
  secondsRemaining: number
}

function formatDate(value: string | null): string {
  if (!value) return 'never'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString()
}

export interface SyncTabProps {
  onToast?: ToastHandler
}

export default function SyncTab({ onToast }: SyncTabProps) {
  const [status, setStatus] = useState<DeviceSyncStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [toggling, setToggling] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const [devices, setDevices] = useState<SyncDevice[]>([])
  const [devicesLoading, setDevicesLoading] = useState(true)

  const [pairing, setPairing, pairingRef] = useStateRef<ActivePairing | null>(null)
  const [pairingStarting, setPairingStarting] = useState(false)
  const [pairingError, setPairingError] = useState('')
  const countdown = useRef<ReturnType<typeof setInterval>>(undefined)
  const devicePoll = useRef<ReturnType<typeof setInterval>>(undefined)
  const mounted = useRef(false)
  const [copied, setCopied] = useState(false)
  const [confirmingId, setConfirmingId] = useState<number | null>(null)

  const enabled = status?.enabled ?? false
  const lanUrl = status ? `http://${status.host}:${status.port}` : ''
  const code = pairing?.code ?? ''
  const groupedCode = code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code

  async function loadStatus() {
    try {
      const settings = await getSettings()
      setStatus(settings.device_sync)
    } catch (e: unknown) {
      setErrorMsg(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  async function loadDevices() {
    try {
      setDevices(await listSyncDevices())
    } catch (e: unknown) {
      setErrorMsg(errorMessage(e))
    } finally {
      setDevicesLoading(false)
    }
  }

  async function toggleSync(next: boolean) {
    setToggling(true)
    setErrorMsg('')
    const previous = status
    if (status) setStatus({ ...status, enabled: next })
    try {
      const result = await setDeviceSync(next)
      setStatus(result)
      if (next && !result.running && result.starting) {
        onToast?.('info', 'Sync is on; the listener is still starting.')
      } else if (next && !result.running) {
        onToast?.('info', 'Sync is on, but no LAN address is available to listen on.')
      }
    } catch (e: unknown) {
      setStatus(previous)
      setErrorMsg(errorMessage(e))
    } finally {
      setToggling(false)
    }
  }

  function clearPairing() {
    clearInterval(countdown.current)
    clearInterval(devicePoll.current)
    setPairing(null)
  }

  async function startPairing() {
    if (!enabled) return
    setPairingStarting(true)
    setPairingError('')
    clearPairing()
    try {
      const info = await initPairing('phone')
      if (!mounted.current) return
      if (!info.code) throw new Error('The desktop did not receive a pairing code.')
      setPairing({ code: info.code, secondsRemaining: 300 })
      countdown.current = setInterval(() => {
        const p = pairingRef.current
        if (!p) return
        const secondsRemaining = Math.max(0, p.secondsRemaining - 1)
        if (secondsRemaining === 0) clearPairing()
        else setPairing({ ...p, secondsRemaining })
      }, 1000)
      // A paired device appears once the phone confirms — refresh while waiting.
      devicePoll.current = setInterval(loadDevices, 4000)
    } catch (e: unknown) {
      setPairingError(errorMessage(e))
    } finally {
      setPairingStarting(false)
    }
  }

  async function copyUrl() {
    if (!lanUrl) return
    try {
      await navigator.clipboard.writeText(lanUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      onToast?.('error', 'Could not copy the address to the clipboard.')
    }
  }

  async function revoke(device: SyncDevice) {
    if (confirmingId !== device.id) {
      setConfirmingId(device.id)
      return
    }
    setConfirmingId(null)
    try {
      await revokeSyncDevice(device.id)
      onToast?.('success', `Revoked ${device.name}.`)
      await loadDevices()
    } catch (e: unknown) {
      onToast?.('error', errorMessage(e))
    }
  }

  useMounted(() => {
    mounted.current = true
    void loadStatus().then(loadDevices)
    return () => {
      mounted.current = false
      clearPairing()
    }
  })

  return (
    <SettingsSection
      title="Sync with mobile"
      icon={Smartphone}
      description="Pair a phone directly over your local network. Entries and attachments travel encrypted end-to-end — nothing passes through a cloud server."
      settingKey="Sync with mobile"
    >
      {loading ? (
        <SkeletonCard lines={3} />
      ) : (
        <>
          {/* Enable / listener status */}
          <div className="mb-3 rounded-md border border-border bg-surface-hover p-2.5">
            <SettingRow
              icon={Radio}
              label="Allow device sync"
              description="Opens a dedicated listener on your LAN that serves only the encrypted sync protocol. Off by default."
            >
              <ToggleSwitch
                modelValue={enabled}
                disabled={toggling}
                label="Allow device sync"
                onUpdateModelValue={toggleSync}
              />
            </SettingRow>
            {enabled && (
              <div className="mt-2 flex items-center gap-1.5 text-[11px]">
                {status?.running ? (
                  <span className="inline-flex items-center gap-1 rounded border border-green-500/40 bg-green-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-green-700 dark:text-green-300">
                    <CheckCircle2 size={10} /> listening on
                    <code className="font-mono">{lanUrl}</code>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                    <AlertTriangle size={10} /> not listening — check that this machine is on a
                    network
                  </span>
                )}
              </div>
            )}
            {errorMsg && (
              <p className="mt-1.5 flex items-center gap-1 text-[10.5px] text-red-400">
                <AlertTriangle size={11} /> {errorMsg}
              </p>
            )}
          </div>

          {/* Pairing */}
          <div className="mb-3 rounded-md border border-border bg-surface-hover p-2.5">
            <div className="flex items-start gap-2">
              <Link2 size={13} className="mt-0.5 shrink-0 text-text-muted" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] text-text-secondary">Pair a phone</div>
                <p className="mt-0.5 text-[10.5px] leading-snug text-text-muted">
                  On your phone, open the LifeSuvadi mobile app, choose{' '}
                  <em>Pair with desktop</em>, enter the address below, then type the six-digit
                  code. The window stays open for five minutes.
                </p>
              </div>
              <button
                className="shrink-0 rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] text-text-secondary transition-colors hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
                disabled={!enabled || pairingStarting || !status?.running}
                onClick={startPairing}
              >
                {pairing ? 'New code' : 'Start pairing'}
              </button>
            </div>

            {pairing && (
              <div className="mt-2.5 rounded-md border border-accent/40 bg-surface p-3 text-center">
                <div className="text-[10.5px] uppercase tracking-wide text-text-muted">
                  Pairing code
                </div>
                <div className="mt-1 font-mono text-3xl font-semibold tracking-[0.15em] text-text-primary">
                  {groupedCode}
                </div>
                <div className="mt-2 flex items-center justify-center gap-1.5 text-[11px] text-text-secondary">
                  <span>Address</span>
                  <code className="rounded bg-surface-hover px-1.5 py-0.5 font-mono text-[11px]">
                    {lanUrl}
                  </code>
                  <button
                    className="cursor-pointer text-text-muted transition-colors hover:text-accent"
                    aria-label={copied ? 'Copied' : 'Copy address'}
                    onClick={copyUrl}
                  >
                    {copied ? (
                      <CheckCircle2 size={12} className="text-green-400" />
                    ) : (
                      <Copy size={12} />
                    )}
                  </button>
                </div>
                <div className="mt-1.5 text-[10.5px] text-text-muted">
                  Expires in {pairing.secondsRemaining}s
                </div>
              </div>
            )}
            {pairingError ? (
              <p className="mt-1.5 flex items-center gap-1 text-[10.5px] text-red-400">
                <AlertTriangle size={11} /> {pairingError}
              </p>
            ) : (
              !enabled && (
                <p className="mt-1.5 text-[10.5px] text-text-muted">
                  Turn on device sync to pair a phone.
                </p>
              )
            )}
          </div>

          {/* Paired devices */}
          <div className="mb-3 rounded-md border border-border bg-surface-hover p-2.5">
            <div className="mb-1.5 flex items-center gap-1.5">
              <Smartphone size={13} className="text-text-muted" />
              <span className="text-[12px] font-medium text-text-primary">Paired devices</span>
            </div>
            {devicesLoading ? (
              <div className="text-[11px] text-text-muted">Loading…</div>
            ) : !devices.length ? (
              <div className="text-[11px] leading-snug text-text-muted">
                No devices paired yet.
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {devices.map((device) => (
                  <li
                    key={device.id}
                    className={cx('flex items-center gap-2 py-1.5', {
                      'opacity-50': device.revoked,
                    })}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] text-text-primary">
                        {device.name}{' '}
                        {device.revoked && (
                          <span className="ml-1 rounded bg-border px-1 py-0.5 text-[9px] uppercase text-text-muted">
                            revoked
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-text-muted">
                        Paired {formatDate(device.paired_at)} · Last seen{' '}
                        {formatDate(device.last_seen_at)}
                      </div>
                    </div>
                    {!device.revoked && (
                      <button
                        className={cx(
                          'shrink-0 rounded border px-2 py-0.5 text-[10.5px] transition-colors',
                          confirmingId === device.id
                            ? 'border-red-500/60 bg-red-500/15 text-red-500'
                            : 'border-border text-text-muted hover:border-red-500/50 hover:text-red-400',
                        )}
                        onClick={() => void revoke(device)}
                      >
                        <Trash2 size={10} className="mr-0.5 inline" />{' '}
                        {confirmingId === device.id ? 'Confirm' : 'Revoke'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <p className="flex items-start gap-1.5 text-[10.5px] leading-snug text-text-muted">
            <ShieldCheck size={12} className="mt-px shrink-0" />
            Only the encrypted sync endpoints are exposed, and every request needs an
            authenticated session. The pairing code never leaves this device — scanning or typing
            it on the phone is how trust is established.
          </p>
        </>
      )}
    </SettingsSection>
  )
}
