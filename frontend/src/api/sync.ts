import { request } from './client'

/** Device sync (Settings → Devices): the desktop side of the mobile pairing
 *  contract (docs/plans/sync-protocol.md). The LAN listener serves only
 *  /api/v1/sync/* behind an E2E-encrypted session; this module manages the
 *  paired-device registry from the desktop UI. */

export interface SyncDevice {
  id: number
  name: string
  paired_at: string
  revoked: boolean
  last_seen_at: string | null
}

export interface DeviceSyncState {
  enabled: boolean
  /** False when the flag is on but the LAN listener failed to bind. */
  listener_running?: boolean
  persisted: boolean
  detail: string
}

export interface PairingInit {
  pairing_id: string
  salt: string
  /** Only present for loopback callers (this desktop UI). */
  code?: string
}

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
