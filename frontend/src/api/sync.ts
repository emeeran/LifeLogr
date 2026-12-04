import { request } from './client'

export interface DeviceSyncStatus {
  enabled: boolean
  running: boolean
  host: string
  port: number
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
