import { request } from './client'

/** Device sync (Settings → Devices): the desktop side of the mobile pairing
 *  contract (docs/design/sync-protocol.md). The LAN listener serves only
 *  /api/v1/sync/* behind an E2E-encrypted session; this module manages the
 *  paired-device registry from the desktop UI. */

/** Listener state returned inside GET /settings (`device_sync`). */
export interface DeviceSyncStatus {
  enabled: boolean
  running: boolean
  /** Launched but not yet bound — neither up nor failed. */
  starting?: boolean
  host: string
  port: number
}

/** State returned by GET/PUT /settings/device-sync (the Devices panel). */
export interface DeviceSyncState {
  enabled: boolean
  /** False when the flag is on but the LAN listener failed to bind. */
  listener_running?: boolean
  /** Launched but not yet bound — neither up nor failed. */
  starting?: boolean
  /** PUT only: whether the settings file write succeeded. */
  persisted?: boolean
  detail: string
}

export interface SyncDevice {
  id: number
  name: string
  paired_at: string
  revoked: boolean
  last_seen_at: string | null
}

export interface PairingInfo {
  pairing_id: string
  salt: string
  /** Present only when the caller is the desktop (loopback). */
  code?: string
}

export type PairingInit = PairingInfo

export interface PendingPairing {
  pairing_id: string
  salt: string
  device_name: string
  seconds_remaining: number
}

/** Toggle the LAN sync listener. Persisted across restarts. */
export const setDeviceSync = (enabled: boolean) =>
  request<DeviceSyncStatus & { persisted: boolean }>('/settings/device-sync', {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  })

/** Open a pairing window; the returned code is shown on the desktop only. */
export const initPairing = (deviceName = 'phone') =>
  request<PairingInfo>('/sync/pair/init', {
    method: 'POST',
    body: JSON.stringify({ device_name: deviceName }),
  })

export const getPendingPairing = () =>
  request<PendingPairing>('/sync/pair/pending')

export const listSyncDevices = () => request<SyncDevice[]>('/sync/devices')

export const revokeSyncDevice = (deviceId: number) =>
  request<{ status: string }>(`/sync/devices/${deviceId}/revoke`, {
    method: 'POST',
  })

export const deviceSyncApi = {
  getState(): Promise<DeviceSyncState> {
    return request('/settings/device-sync')
  },

  setState(enabled: boolean): Promise<DeviceSyncState> {
    return request('/settings/device-sync', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    })
  },

  listDevices(): Promise<SyncDevice[]> {
    return request('/sync/devices')
  },

  /** Start a pairing window. The 6-digit code is shown to the user here and
   *  typed/scanned on the phone; the phone confirms with its PBKDF2 proof. */
  pairInit(deviceName: string): Promise<PairingInit> {
    return request('/sync/pair/init', {
      method: 'POST',
      body: JSON.stringify({ device_name: deviceName }),
    })
  },

  revoke(deviceId: number): Promise<void> {
    return request(`/sync/devices/${deviceId}/revoke`, { method: 'POST' })
  },
}
