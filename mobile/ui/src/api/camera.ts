import { API_BASE_PATH, API_ORIGIN, blobRequest, formDataRequest, request } from './client'

/** Desktop-only backend webcam (see backend/app/services/camera_service.py).
 *  POSTs are FormData: a JSON POST triggers a CORS preflight that the Tauri
 *  webview (WebKitGTK) mishandles on loopback. */
export interface CameraDevice {
  id: string
  name: string
}

export interface CameraSession {
  token: string
  device: CameraDevice
  devices: CameraDevice[]
}

export const cameraApi = {
  devices(): Promise<CameraDevice[]> {
    return request('/camera/devices')
  },

  start(deviceId?: string): Promise<CameraSession> {
    const fd = new FormData()
    if (deviceId) fd.append('device', deviceId)
    return formDataRequest('/camera/start', fd)
  },

  /** MJPEG stream for an `<img src>` (multipart/x-mixed-replace). */
  streamUrl(token: string): string {
    return `${API_ORIGIN}${API_BASE_PATH}/camera/stream?token=${encodeURIComponent(token)}`
  },

  snapshot(token: string): Promise<Blob> {
    return blobRequest(`/camera/snapshot?token=${encodeURIComponent(token)}`)
  },

  stop(): Promise<{ ok: boolean }> {
    return formDataRequest('/camera/stop', new FormData())
  },
}
