import { useRef, useState } from 'react'
import { Ban, Loader, Radio, RefreshCw, Smartphone } from 'lucide-react'
import { deviceSyncApi, type SyncDevice } from '../../../api/sync'
import { useConfirm } from '../../../composables/useConfirm'
import { useMounted } from '../../../composables/useMounted'
import { useStateRef } from '../../../composables/useStateRef'
import { cx } from '../../../utils/cx'
import { errorMessage } from '../../../utils/errorMessage'
import SButton from '../shared/SButton'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import type { ToastHandler } from '../shared/toast'
import ToggleSwitch from '../shared/ToggleSwitch'

/**
 * Devices (mobile sync, docs/design/sync-protocol.md): the LAN listener
 * toggle, the pairing window (6-digit code the phone confirms with its
 * PBKDF2 proof), and the paired-device list with immediate revocation.
 */

// The server expires an unconfirmed pairing window after 5 minutes
// (_pairing_state, PAIRING_WINDOW_MINUTES); the countdown mirrors that.
const PAIRING_WINDOW_MS = 5 * 60 * 1000
const POLL_INTERVAL_MS = 3000

export interface DevicesPanelProps {
  onToast?: ToastHandler
}

export default function DevicesPanel({ onToast }: DevicesPanelProps) {
  const { confirm } = useConfirm()

  const [enabled, setEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [toggling, setToggling] = useState(false)
  const [devices, setDevices, devicesRef] = useStateRef<SyncDevice[]>([])
  const [deviceName, setDeviceName] = useState('')
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null)
  const [pairingBusy, setPairingBusy] = useState(false)
  const [revoking, setRevoking] = useState<number | null>(null)
  // The countdown's clock, ticked while a pairing window is open.
  const [nowMs, setNowMs] = useState(0)

  const pollTimer = useRef<ReturnType<typeof setInterval>>(undefined)
  const tickTimer = useRef<ReturnType<typeof setInterval>>(undefined)
  // Unmount guard: a pending pairInit that resolves after the panel is gone
  // must not arm new timers.
  const disposed = useRef(false)
  // Generation counter: an in-flight listDevices from a CANCELLED pairing
  // must not close a pairing window opened afterwards.
  const pairingGeneration = useRef(0)

  const activeDevices = devices.filter((d) => !d.revoked)
  const revokedDevices = devices.filter((d) => d.revoked)
  const secondsLeft = pairing
    ? Math.max(0, Math.ceil((pairing.expiresAt - nowMs) / 1000))
    : 0

  async function load(): Promise<void> {
    setLoading(true)
    try {
      const [state, list] = await Promise.all([
        deviceSyncApi.getState(),
        deviceSyncApi.listDevices(),
      ])
      if (disposed.current) return
      setEnabled(state.enabled)
      setDevices(list)
      if (state.enabled && state.listener_running === false && !state.starting) {
        onToast?.(
          'error',
          'Device sync is enabled but the listener is not running — check the logs',
        )
      }
    } catch (e: unknown) {
      if (!disposed.current) onToast?.('error', `Could not load device sync: ${errorMessage(e)}`)
    } finally {
      if (!disposed.current) setLoading(false)
    }
  }

  async function toggle(next: boolean): Promise<void> {
    setToggling(true)
    try {
      const state = await deviceSyncApi.setState(next)
      setEnabled(state.enabled)
      if (state.enabled && state.listener_running === false && state.starting) {
        onToast?.('info', 'Device sync listener is still starting')
      } else if (state.enabled && state.listener_running === false) {
        onToast?.(
          'error',
          'Device sync is enabled but the listener failed to start — check the logs (LAN address/port bind failure)',
        )
      } else {
        onToast?.(
          'success',
          state.enabled
            ? 'Device sync listener started on the LAN'
            : 'Device sync listener stopped',
        )
      }
    } catch (e: unknown) {
      if (!disposed.current)
        onToast?.('error', `Could not toggle device sync: ${errorMessage(e)}`)
    } finally {
      if (!disposed.current) setToggling(false)
    }
  }

  function stopPolling(): void {
    clearInterval(pollTimer.current)
    clearInterval(tickTimer.current)
  }

  function stopPairing(): void {
    // Bump the generation so a poll already in flight from THIS window
    // cannot act on (or close) a pairing opened later.
    pairingGeneration.current += 1
    stopPolling()
    setPairing(null)
  }

  async function startPairing(): Promise<void> {
    setPairingBusy(true)
    const generation = ++pairingGeneration.current
    const isCurrent = () => !disposed.current && generation === pairingGeneration.current
    try {
      const known = new Set(devicesRef.current.map((d) => d.id))
      const init = await deviceSyncApi.pairInit(deviceName.trim() || 'Phone')
      if (!isCurrent()) return
      if (!init.code) {
        onToast?.('error', 'Pairing refused the desktop caller — open Settings on this machine')
        return
      }
      const expiresAt = Date.now() + PAIRING_WINDOW_MS
      setPairing({ code: init.code, expiresAt })
      setNowMs(Date.now())
      stopPolling()
      tickTimer.current = setInterval(() => setNowMs(Date.now()), 1000)
      pollTimer.current = setInterval(async () => {
        if (!isCurrent()) return
        if (Date.now() > expiresAt) {
          stopPairing()
          return
        }
        try {
          const list = await deviceSyncApi.listDevices()
          if (!isCurrent()) return
          setDevices(list)
          const fresh = list.find((d) => !known.has(d.id) && !d.revoked)
          if (fresh) {
            onToast?.('success', `Paired with “${fresh.name}”`)
            stopPairing()
          }
        } catch {
          // The listener restarts between polls — keep polling until the window closes.
        }
      }, POLL_INTERVAL_MS)
    } catch (e: unknown) {
      if (!disposed.current) onToast?.('error', `Could not start pairing: ${errorMessage(e)}`)
    } finally {
      if (!disposed.current) setPairingBusy(false)
    }
  }

  async function revoke(device: SyncDevice): Promise<void> {
    if (
      !(await confirm({
        title: 'Revoke device',
        message:
          `Revoke “${device.name}”? Its sync sessions end immediately; its local ` +
          'copy stays on the phone and your journal is untouched.',
        confirmLabel: 'Revoke',
      }))
    )
      return
    setRevoking(device.id)
    try {
      await deviceSyncApi.revoke(device.id)
      setDevices(await deviceSyncApi.listDevices())
      onToast?.('success', `Revoked “${device.name}”`)
    } catch (e: unknown) {
      onToast?.('error', `Could not revoke: ${errorMessage(e)}`)
    } finally {
      setRevoking(null)
    }
  }

  useMounted(() => {
    disposed.current = false
    void load()
    return () => {
      disposed.current = true
      stopPairing()
    }
  })

  return (
    <SettingsSection
      title="Devices"
      icon={Smartphone}
      description="Pair an Android phone over end-to-end-encrypted sync (LAN / Tailscale)"
      settingKey="Device sync"
      cardClass="divide-y divide-border"
    >
      <div className="p-3">
        <SettingRow
          label="Allow device sync"
          description="Runs a LAN listener that serves only /api/v1/sync/* to paired phones. Applies immediately; stays on until the app restarts."
        >
          <ToggleSwitch
            modelValue={enabled}
            disabled={toggling || loading}
            label="Allow device sync"
            onUpdateModelValue={toggle}
          />
        </SettingRow>
      </div>

      {/* Pairing window */}
      <div className="p-3 space-y-3">
        {!pairing ? (
          <div className="flex items-center gap-2 flex-wrap">
            <input
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              type="text"
              placeholder="Phone name (optional)"
              maxLength={100}
              className="flex-1 min-w-40 px-2.5 py-1.5 text-[13px] bg-surface border border-border rounded focus:outline-none focus:ring-1 focus:ring-accent"
              aria-label="Device name"
            />
            <SButton variant="ghost" disabled={pairingBusy || loading} onClick={startPairing}>
              {pairingBusy ? <Loader size={12} className="animate-spin" /> : <Radio size={12} />}
              Pair a device
            </SButton>
          </div>
        ) : (
          <div className="rounded border border-border bg-surface p-3 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div className="text-[13px] text-text-primary font-medium">
                Enter this code on your phone
              </div>
              <SButton variant="ghost" size="xs" onClick={stopPairing}>
                Cancel
              </SButton>
            </div>
            <div
              className="font-mono text-2xl tracking-[0.3em] text-center py-2 select-all"
              aria-label="Pairing code"
            >
              {pairing.code}
            </div>
            <div className="flex items-center justify-center gap-1.5 text-[12px] text-text-muted">
              <Loader size={12} className="animate-spin" />
              Waiting for the phone to confirm… window closes in {secondsLeft}s
            </div>
            <div className="text-[11px] text-text-muted leading-relaxed">
              The code is never stored — both devices derive the same session keys from it. Keep
              the listener toggle on while pairing.
            </div>
          </div>
        )}
      </div>

      {/* Paired devices */}
      <div className="p-3">
        <div className="flex items-center justify-between mb-2">
          <div className="text-[13px] font-medium text-text-primary">
            Paired devices{' '}
            {activeDevices.length > 0 && (
              <span className="text-text-muted">({activeDevices.length})</span>
            )}
          </div>
          <SButton variant="ghost" size="xs" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={12} className={cx({ 'animate-spin': loading })} />
            Refresh
          </SButton>
        </div>

        {!loading && devices.length === 0 ? (
          <div className="text-[12px] text-text-muted py-2">No phones paired yet.</div>
        ) : (
          <ul className="divide-y divide-border">
            {[...activeDevices, ...revokedDevices].map((device) => (
              <li key={device.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] text-text-primary truncate">{device.name}</span>
                    {device.revoked && (
                      <span className="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-destructive/10 text-destructive">
                        Revoked
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-text-muted truncate">
                    Paired {new Date(device.paired_at).toLocaleDateString()}
                    {device.last_seen_at && (
                      <> · last seen {new Date(device.last_seen_at).toLocaleString()}</>
                    )}
                  </div>
                </div>
                {!device.revoked && (
                  <SButton
                    variant="ghost"
                    size="xs"
                    disabled={revoking === device.id}
                    onClick={() => void revoke(device)}
                  >
                    {revoking === device.id ? (
                      <Loader size={12} className="animate-spin" />
                    ) : (
                      <Ban size={12} />
                    )}
                    Revoke
                  </SButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingsSection>
  )
}
